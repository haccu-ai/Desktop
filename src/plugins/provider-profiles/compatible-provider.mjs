import { assertIsolatedOpenAIHeaders } from "./openai-bindings.mjs";
import { createProvider, envApiKeyAuth } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { profileError } from "./profile-schema.mjs";

export function createCompatibleProvider({ profileId, readCommitted }) {
  const keyAuth = envApiKeyAuth("Profile API key", []);
  const current = (captured) => {
    const profile = readCommitted();
    if (profile.id !== profileId || (captured && profile !== captured)) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
    return profile;
  };
  // Pi persists the login result atomically with the key. Endpoint backups
  // can roll a profile ID and revision back independently of that credential.
  const destination = profile => JSON.stringify([profile.id, profile.authMode, profile.baseUrl]);
  const auth = { apiKey: {
    name: keyAuth.name,
    async login(interaction) {
      const profile = current();
      const credential = await keyAuth.login(interaction);
      current(profile);
      return { ...credential, miraDestination: destination(profile) };
    },
    async resolve(input) {
      const profile = current(); input.signal.throwIfAborted();
      if (profile.disconnected) return undefined;
      assertIsolatedOpenAIHeaders();
      if (profile.authMode === "none") return { auth: { apiKey: "mira-no-auth-sentinel", baseUrl: profile.baseUrl,
        headers: { Authorization: null, "OpenAI-Organization": null, "OpenAI-Project": null } } };
      // Legacy keys have no verifiable destination: reconnect rather than guess.
      if (input.credential?.miraDestination !== destination(profile)) return undefined;
      const resolved = await keyAuth.resolve(input);
      input.signal.throwIfAborted(); current(profile);
      if (!resolved) return undefined;
      return { ...resolved, auth: { ...resolved.auth, baseUrl: profile.baseUrl,
        headers: { ...resolved.auth.headers, "OpenAI-Organization": null, "OpenAI-Project": null } } };
    },
  } };
  const vendor = createProvider({ id: profileId, auth, models: [], api: openAICompletionsApi() });
  // Instance-stable catalog per committed profile revision: the vendor
  // runtime and the product target resolution both resolve through
  // getModel -> getModels, and the canonical request-model identity check
  // (requireCanonicalRequestModel) compares those instances by field
  // identity. Re-instantiating on every call makes two consecutive
  // resolutions of the same target unequal (fresh input/cost containers),
  // which breaks every turn after the first in a reused session binding.
  let cachedModels = null, cachedRevision = null;
  return { ...vendor,
    get name() { return current().name; },
    get baseUrl() { return current().baseUrl; },
    getModels() {
      const profile = current();
      if (profile.disconnected) return [];
      if (cachedModels && cachedRevision === profile.revision) return cachedModels;
      // R01-D — the Pi catalog is keyed by the provider's real configured
      // remote model ID; the canonical mt1 product target identity stays in
      // the target codec and never reaches the provider wire.
      cachedModels = profile.models.filter((row) => row.contextWindow > 0 && row.maxTokens > 0).map((row) => ({
        id: row.id, name: row.id, provider: profileId, api: "openai-completions", baseUrl: profile.baseUrl,
        reasoning: row.reasoning, input: [...row.input], contextWindow: row.contextWindow, maxTokens: row.maxTokens,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      }));
      cachedRevision = profile.revision;
      return cachedModels;
    },
  };
}
