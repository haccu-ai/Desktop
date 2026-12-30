import { assertIsolatedOpenAIHeaders, piProviderId } from "./openai-bindings.mjs";
import { catalogueDetails } from "./compatible-details.mjs";
import { profileError } from "./profile-schema.mjs";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";

const bad = () => new Error("PROVIDER_ACCOUNT_RESPONSE_INVALID");
const silentLogger = Object.freeze({ error() {}, warn() {}, info() {}, debug() {} });
// Public SDK fetch injection bounds the response; the SDK still owns URLs,
// auth headers, parsing into pages, pagination and HTTP error semantics.
export function boundedFetch(fetchFn, providerId, catalogue = true) {
  return async (...args) => {
    const response = await fetchFn(...args);
    const reader = response.body?.getReader();
    if (!reader) throw bad();
    const chunks = []; let size = 0; let complete = false;
    try {
      while (true) {
        const next = await reader.read().catch(error => {
          if (providerId === "openai-chatgpt" && response.ok) throw profileError("PROVIDER_CATALOGUE_TEMPORARY", 503);
          throw error;
        });
        if (next.done) { complete = true; break; }
        size += next.value.byteLength;
        if (size > 4 * 1024 * 1024) throw bad();
        chunks.push(next.value);
      }
    } finally {
      if (!complete) await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    const bytes = Buffer.concat(chunks);
    if (catalogue && response.ok) {
      let body; try { body = JSON.parse(bytes.toString("utf8")); } catch { throw bad(); }
      if (!body || !Array.isArray(providerId === "openai-chatgpt" ? body.models : body.data)) throw bad();
      if (providerId === "anthropic" && (typeof body.has_more !== "boolean" || (body.has_more && (typeof body.last_id !== "string" || !body.last_id)))) throw bad();
    }
    return new Response(bytes, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}

export async function observeAccountModels(runtime, providerId, { apiKey, signal, fetchFn = globalThis.fetch, compatible, defaultsFor } = {}) {
  if (compatible) {
    if (compatible.profileId !== providerId || typeof compatible.baseURL !== "string" || !["none", "api-key"].includes(compatible.authMode) || apiKey !== undefined) throw bad();
  } else if (!["openai", "anthropic"].includes(providerId)) throw bad();
  const openai = compatible || providerId === "openai";
  if (openai) assertIsolatedOpenAIHeaders();
  const auth = await runtime.getAuth(piProviderId(providerId), { ...(apiKey === undefined ? {} : { apiKey }), signal });
  signal?.throwIfAborted();
  if (!auth) throw new Error("PROVIDER_AUTH_UNCONFIGURED");
  const common = { maxRetries: 0, timeout: 15_000, logLevel: "off", logger: silentLogger, fetchOptions: { redirect: "error" }, fetch: boundedFetch(fetchFn, providerId) };
  const client = openai
    ? openAIClient(common, compatible, auth)
    : new Anthropic({ ...common, baseURL: "https://api.anthropic.com", apiKey: auth.auth.apiKey ?? null, authToken: null, defaultHeaders: auth.auth.headers ?? {} });
  let page = await (openai ? client.models.list({ signal }) : client.models.list({ limit: 100 }, { signal }));
  const ids = new Map(), cursors = new Set(); let observations = 0;
  while (true) {
    signal?.throwIfAborted();
    if (!Array.isArray(page.data)) throw bad();
    for (const model of page.data) {
      if (compatible && ++observations > 512) throw bad();
      if (typeof model?.id !== "string" || !model.id.trim() || [...model.id].length > 512 || /[\u0000-\u001f\u007f-\u009f]/u.test(model.id)) throw bad();
      if (compatible && defaultsFor === model.id) {
        if (model.owned_by !== "llamacpp") return model.default_parameters;
        // Never forward a provider credential outside its configured API base.
        // Unauthenticated direct llama servers expose props beside /v1.
        const path = compatible.authMode === "none" && compatible.baseURL.endsWith("/v1")
          ? new URL("props", compatible.baseURL).href : "/props";
        const propsClient = openAIClient({...common,fetch:boundedFetch(fetchFn,providerId,false)},compatible,auth);
        const props = await propsClient.get(path,{query:{model:model.id,autoload:false},signal});
        return props?.model_alias === model.id ? props.default_generation_settings?.params : undefined;
      }
      ids.set(model.id, compatible ? catalogueDetails(model) : model.id);
      if (ids.size > 512) throw bad();
    }
    if (!page.hasNextPage()) return defaultsFor === undefined ? [...ids.values()] : undefined;
    const cursor = page.last_id;
    if (typeof cursor !== "string" || !cursor || cursors.has(cursor)) throw bad();
    cursors.add(cursor);
    if (cursors.size > 512) throw bad();
    page = await page.getNextPage();
  }
}

export function observeCompatibleModels({ runtime, profile, signal, fetchFn, defaultsFor }) {
  return observeAccountModels(runtime, profile.id, { signal, fetchFn, defaultsFor,
    compatible: { profileId: profile.id, baseURL: profile.baseUrl, authMode: profile.authMode } });
}

export function openAIClient(common, compatible, auth) {
  assertIsolatedOpenAIHeaders();
  // A list request can outlive the profile snapshot captured before getAuth.
  if (compatible && auth.auth.baseUrl !== compatible.baseURL) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
  return new OpenAI({ ...common, baseURL: compatible?.baseURL ?? "https://api.openai.com/v1", apiKey: auth.auth.apiKey, defaultHeaders: compatible ? { ...auth.auth.headers, "OpenAI-Organization": null, "OpenAI-Project": null, ...(compatible.authMode === "none" ? { Authorization: null } : {}) } : undefined, adminAPIKey: null, workloadIdentity: null, organization: null, project: null, webhookSecret: null });
}

export async function transcribeConnected(runtime, profile, model, form, signal, read, fetchFn) {
  const paid=profile.id==="openai";
  if (!paid && !profile.id.startsWith("mira-compatible-")) throw bad();
  assertIsolatedOpenAIHeaders();
  const auth = await runtime.getAuth(piProviderId(profile.id), {signal});
  if (paid && auth?.source==="OAuth") throw bad();
  if (!auth) throw bad();
  const client = openAIClient({maxRetries:0, fetch:fetchFn, fetchOptions:{redirect:"error"}, logLevel:"off"},
    paid ? undefined : {baseURL:profile.baseUrl, authMode:profile.authMode}, auth);
  const response = await client.audio.transcriptions.create({model, file:form.get("file"), response_format:"json"}, {signal}).asResponse();
  const body = await read(response);
  if (typeof body?.text !== "string" || !body.text.trim()) throw bad();
  return body.text.trim();
}
