import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { readStoredCredential } from "@earendil-works/pi-coding-agent";
import { atomicReplaceFile, durableUnlink } from "../../lib/atomic-file.mjs";
import { boundedFetch } from "./account-models.mjs";
import { profileError } from "./profile-schema.mjs";

import { createDirectRevocation } from "./direct-revocation.mjs";

const invalid = () => profileError("PROVIDER_ACCOUNT_RESPONSE_INVALID", 502);
// Pi's own ordered level list: with xhigh and max mapped, getSupportedThinkingLevels returns every level.
const piLevels = getSupportedThinkingLevels({ reasoning: true, thinkingLevelMap: { xhigh: "xhigh", max: "max" } });

// Optional account metadata. Absent, malformed or unrepresentable lists return undefined so Pi's own levels apply.
// Only the Pi-native thinkingLevelMap reaches the model copy; entries are kept for the catalogue cache alone.
function reasoningMetadata(list) {
  if (!Array.isArray(list) || !list.length || list.length > 64) return;
  const entries = [];
  for (const item of list) {
    const { effort } = item ?? {};
    if (typeof effort !== "string" || !effort.trim() || effort.length > 64) return;
    entries.push(Object.freeze({ effort }));
  }
  const offered = new Set(entries.map(item => item.effort));
  if (offered.size !== entries.length) return;
  const thinkingLevelMap = Object.fromEntries(piLevels.map(level =>
    [level, (level === "off" ? ["off", "none"].find(name => offered.has(name)) : offered.has(level) ? level : undefined) ?? null]));
  if (Object.values(thinkingLevelMap).every(name => name === null)) return;
  return { thinkingLevelMap: Object.freeze(thinkingLevelMap), entries: Object.freeze(entries) };
}

export function createDirectChatGptSession(dataRoot, fetchFn = globalThis.fetch, operations) {
  const directory = join(dataRoot, "pi");
  const authPath = join(directory, "auth.json");
  const cataloguePath = join(directory, "chatgpt-catalogue.json");
  // Keep one private failure receipt. Never persist auth, payloads or exception text.
  async function recordFailure(stage, status) {
    const report = { at:new Date().toISOString(), stage };
    if (Number.isInteger(status) && status >= 400 && status <= 599) report.httpStatus = status;
    await atomicReplaceFile(join(dataRoot, "last-chatgpt-catalogue-failure.json"), JSON.stringify(report) + "\n").catch(() => {});
  }
  const revocation = createDirectRevocation(directory, fetchFn, operations);
  let models;
  function storedGrant() {
    const credential = readStoredCredential("openai", authPath);
    return credential?.type === "oauth" && credential.scopes?.includes("chatgpt.tokens.use.direct") ? credential : undefined;
  }
  const clearCatalogue = signal => durableUnlink(cataloguePath, { signal }).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  // An earlier development build stored the prepaid key at this ID.
  // Never mistake it for a subscription or silently overwrite/delete it.
  function requireOAuthSlot() {
    const slot = readStoredCredential("openai", authPath);
    if (slot && slot.type !== "oauth") throw profileError("PROVIDER_CREDENTIAL_STATE_UNREADABLE", 503);
  }
  async function installationId(signal) {
    const path = join(directory, "chatgpt-installation-id");
    try {
      const value = await readFile(path, "utf8");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value))
        throw profileError("PROVIDER_CREDENTIAL_STATE_UNREADABLE", 503);
      return value;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const value = randomUUID();
      await atomicReplaceFile(path, value, { signal });
      return value;
    }
  }
  function project(rows, models) {
    if (!Array.isArray(rows) || rows.length > 4096) throw invalid();
    const visible = new Map(), cache = [];
    for (const row of rows) {
      if (typeof row?.visibility !== "string") throw invalid();
      if (row.visibility !== "list") continue;
      if (typeof row.slug !== "string" || typeof row.display_name !== "string" ||
          !row.display_name.trim() || row.display_name.length > 512 || visible.has(row.slug)) throw invalid();
      const model = models.getModel("openai", row.slug);
      if (model?.api !== "openai-responses") continue;
      const reasoning = reasoningMetadata(row.supported_reasoning_levels);
      visible.set(row.slug, { ...model, name: row.display_name, ...(reasoning && { thinkingLevelMap: reasoning.thinkingLevelMap }) });
      cache.push({ slug: row.slug, display_name: row.display_name, visibility: "list", ...(reasoning && { supported_reasoning_levels: reasoning.entries }) });
    }
    if (!visible.size) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
    return { visible, cache };
  }
  return Object.freeze({
    activate(runtime) { models = runtime; },
    retire() { models = undefined; },
    async revocationStatus() {
      const record = await revocation.pending();
      if (record) return record.unconfirmed || record.damaged ? "signOutUnconfirmed" : "signOutPending";
    },
    async restore(signal) {
      if (await revocation.pending()) {
        requireOAuthSlot();
        await clearCatalogue(signal);
        await models.logout("openai", { signal });
        void revocation.retry();
        return;
      }
      let cache;
      try { cache = JSON.parse(await readFile(cataloguePath, { encoding:"utf8", signal })); }
      catch (error) { if (error.code === "ENOENT" || error instanceof SyntaxError) return; throw error; }
      const credential = storedGrant();
      if (!credential?.clientId || credential.clientId !== cache?.clientId) return;
      try { return project(cache.models, models).visible; }
      catch (error) { if (!error.code?.startsWith("PROVIDER_")) throw error; }
    },
    async configured(signal) {
      if (await revocation.pending()) return false;
      const credentials = await models.listCredentials({ signal });
      return credentials.some(item => item.providerId === "openai" && item.type === "oauth") && Boolean(storedGrant());
    },
    async login(signal, interaction) {
      requireOAuthSlot();
      if (await revocation.pending()) {
        await clearCatalogue(signal);
        await models.logout("openai", { signal });
        await revocation.prepareLogin();
      }
      const deviceId = await installationId(signal);
      signal.throwIfAborted();
      await clearCatalogue(signal);
      await models.login("openai", "oauth", interaction(signal), { agentName: "HACCU Desktop", getDeviceId: () => deviceId });
    },
    // Discovery does not publish or delete anything. Startup can wait for the
    // network without reserving the provider writer or invalidating sessions.
    async discover(signal) {
      let stage = "authorization", status, request;
      const fetchCatalogue = boundedFetch(async (...args) => {
        let response;
        try { response = await fetchFn(...args); }
        catch { throw profileError("PROVIDER_CATALOGUE_TEMPORARY", 503); }
        status = response.status;
        if (status >= 500 || status === 429) {
          await response.body?.cancel();
          throw profileError("PROVIDER_CATALOGUE_TEMPORARY", 503);
        }
        if (response.ok) stage = "response";
        return response;
      }, "openai-chatgpt");
      try {
        const clientId = storedGrant()?.clientId;
        const grant = await models.getAuth("openai", { signal });
        if (!grant?.auth.apiKey || grant.source !== "OAuth") throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
        stage = "request";
        request = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
        const response = await fetchCatalogue("https://api.openai.com/v1/models", {
          headers: { Authorization: "Bearer " + grant.auth.apiKey }, signal: request, redirect: "error",
        });
        if (!response.ok) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
        const body = await response.json();
        if (Array.isArray(body?.models) && !body.models.length) stage = "empty";
        const { visible, cache } = project(body?.models, models);
        stage = "account-check";
        const credential = storedGrant();
        if (!clientId || credential?.clientId !== clientId) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
        return { clientId, visible, cache };
      } catch (error) {
        const timeout = (request ?? signal).reason?.name === "TimeoutError" || error?.name === "TimeoutError";
        if (!signal.aborted || timeout) await recordFailure(timeout ? "timeout" : stage, status);
        throw error;
      }
    },
    async publish({ clientId, visible, cache }, signal) {
      if (storedGrant()?.clientId !== clientId) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
      try { await atomicReplaceFile(cataloguePath, JSON.stringify({clientId, models:cache}), {signal}); }
      catch (error) {
        if (!signal.aborted) await recordFailure("save");
        throw error;
      }
      return visible;
    },
    clearCatalogue,
    async listModels(signal) {
      if (!(await this.configured(signal))) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
      try {
        return await this.publish(await this.discover(signal), signal);
      } catch (error) {
        if (error.code !== "PROVIDER_CATALOGUE_TEMPORARY") await clearCatalogue(signal);
        throw error;
      }
    },
    async logout(signal) {
      requireOAuthSlot();
      const credential = storedGrant();
      if (credential) await revocation.stage(credential, signal);
      await clearCatalogue(signal);
      await models.logout("openai", { signal });
      await revocation.retry();
    },
  });
}
