import { apiMedia, fixedMediaNames } from "./media-catalogue.mjs";
import { settledValues } from "./projection.mjs";
import { piProviderId } from "./openai-bindings.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile, durableUnlink } from "../../lib/atomic-file.mjs";
import { observeAccountModels } from "./account-models.mjs";
import { profileError } from "./profile-schema.mjs";



const safeModel = (model) => Object.freeze({ id: model.id, name: model.name, contextWindow: model.contextWindow,
  maxTokens: model.maxTokens, reasoning: model.reasoning, input: Object.freeze([...model.input]) });

function sameCatalogue(previous, next) {
  if (!previous || previous.size !== next.size) return false;
  const models = previous.values();
  for (const model of next.values()) {
    const old = models.next().value;
    if (old.id !== model.id || old.name !== model.name ||
        JSON.stringify(old.thinkingLevelMap) !== JSON.stringify(model.thinkingLevelMap)) return false;
  }
  return true;
}

export function createFixedProviderService({ operations, invalidateRoleBindings, fetchFn, direct, dataRoot } = {}) {
  const ids = [...(direct ? ["openai-chatgpt"] : []), "openai-codex", "openai", "anthropic"];
  const keyProviders = ["openai", "anthropic"];
  const disabled = new Set();
  const marker = id => join(dataRoot, "pi", id + "-disconnected");
  async function forgetMarker(id) {
    if (!disabled.has(id)) return;
    await durableUnlink(marker(id));
    disabled.delete(id);
  }
  let current, catalogueNotice, startupPublication;
  const observed = new Map(), blocked = new Set(), revisions = new Map(ids.map((id) => [id, 0]));
  const assert = () => { operations.assertCurrent(); if (!current) throw profileError("PROVIDER_RUNTIME_RETIRED", 503); return current; };
  const allowed = (id) => { if (!ids.includes(id)) throw profileError("PROVIDER_UNKNOWN", 404); };
  async function snapshot({ signal = operations.signal, readyProvider, mediaOnly = false } = {}) {
    const runtime = assert(); signal.throwIfAborted();
    const captured = ids.map((id) => [id, revisions.get(id), blocked.has(id)]);
    let credentials;
    try { credentials = await runtime.listCredentials({ signal }); }
    catch { assert(); throw profileError("PROVIDER_CREDENTIAL_STATE_UNREADABLE", 503); }
    signal.throwIfAborted(); assert();
    const checks = new Map(await settledValues(ids.map(async id =>
      [id, id === "openai-chatgpt" ? (await direct.configured(signal) || undefined) : await runtime.checkAuth(piProviderId(id), {signal})]
    ), mediaOnly, signal));
    signal.throwIfAborted(); assert();
    if (captured.some(([id, revision, unavailable]) => revision !== revisions.get(id) || unavailable !== blocked.has(id))) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
    const revocationNotice = await direct?.revocationStatus();
    const stored = new Set(credentials.map((item) => item.providerId));
    return Object.freeze(ids.map((id) => {
      const auth = id === "openai-chatgpt" ? { source: "stored" } : runtime.getProviderAuthStatus(piProviderId(id)), selected = observed.get(id);
      const configured = !disabled.has(id) && checks.get(id) !== undefined;
      const models = id === "openai-chatgpt" ? [...(selected?.values() ?? [])] : id === "openai-codex" ? runtime.getModels(piProviderId(id)) : selected ? runtime.getModels(piProviderId(id)).filter((model) => selected.has(model.id)) : [];
      const notice = id === "openai-chatgpt" ? revocationNotice || catalogueNotice ||
        (configured && !models.length ? "catalogueUnavailable" : undefined) : undefined;
      return Object.freeze({ id, ...(mediaOnly?{name:fixedMediaNames[id]}:{}), available: readyProvider?.id === id || !blocked.has(id), revision: readyProvider?.id === id ? readyProvider.revision : revisions.get(id),
        ...(notice ? {notice} : {}),
        ...(disabled.has(id) && !stored.has(piProviderId(id)) && checks.get(id) && auth.source === "environment" ? {environmentAvailable:true} : {}),
        auth: Object.freeze({ configured, ...(configured ? { source: id === "openai-chatgpt" || stored.has(piProviderId(id)) ? "stored" : auth.source === "runtime" ? "runtime" : "environment" } : {}) }),
        models: Object.freeze(mediaOnly && id==="openai" && selected ? [...models.map(safeModel),...apiMedia(selected)] : models.map(safeModel)) });
    }));
  }
  function mutate(id, signal, work, oauth = false) {
    allowed(id); assert(); signal?.throwIfAborted();
    const reservation = operations.reserveMutation(id, { signal });
    const combined = oauth ? reservation.signal : AbortSignal.any([reservation.signal, AbortSignal.timeout(15_000)]);
    const revision = revisions.get(id);
    if (revision === Number.MAX_SAFE_INTEGER) { reservation.release(); throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409); }
    const task = Promise.resolve().then(async () => {
      try {
        reservation.assertCurrent(); combined.throwIfAborted();
        blocked.add(id); await operations.invalidate(id, "fixed-provider-change", combined);
        combined.throwIfAborted(); assert();
        await invalidateRoleBindings(id, "fixed-provider-change", combined);
        combined.throwIfAborted(); assert(); await work(current, combined);
        combined.throwIfAborted(); assert();
        const projected = await snapshot({ signal: combined, readyProvider: { id, revision: revision + 1 } });
        combined.throwIfAborted(); assert(); revisions.set(id, revision + 1); blocked.delete(id);
        return projected;
      } catch (failure) {
        observed.delete(id);
        if (failure?.name === "CredentialSynchronizationError") throw profileError("PROVIDER_CREDENTIAL_SYNC_FAILED", 503);
        if (combined.aborted) throw profileError("PROVIDER_OPERATION_CANCELLED", 409);
        if (failure?.code?.startsWith("PROVIDER_")) throw failure;
        throw profileError("PROVIDER_OPERATION_FAILED", 502);
      } finally { reservation.release(); }
    });
    return operations.track(task);
  }
  async function refreshAtStartup() {
    const id = "openai-chatgpt";
    const read = operations.captureRead();
    const signal = AbortSignal.any([operations.signal, AbortSignal.timeout(15_000)]);
    if (!await direct.configured(signal)) return;
    read.assertCurrent();
    let result, denial;
    try { result = await direct.discover(signal); }
    catch (error) {
      read.assertCurrent();
      // Pi reports both temporary token-service failures and denials as
      // oauth. No authoritative catalogue response: keep metadata only.
      if (signal.aborted || error.code === "PROVIDER_CATALOGUE_TEMPORARY" || error.code === "oauth") {
        catalogueNotice = "catalogueUnavailable";
        return;
      }
      denial = error;
    }
    read.assertCurrent();
    signal.throwIfAborted();
    if (result && sameCatalogue(observed.get(id), result.visible)) {
      catalogueNotice = undefined;
      return;
    }
    startupPublication = mutate(id, operations.signal, async (_, combined) => {
      if (result) {
        observed.set(id, await direct.publish(result, combined));
        catalogueNotice = undefined;
      } else {
        await direct.clearCatalogue(combined);
        observed.delete(id);
        catalogueNotice = "catalogueUnavailable";
      }
    }).then(snapshot => {
      if (denial) throw typeof denial.code === "string" && denial.code.startsWith("PROVIDER_") ? denial : profileError("PROVIDER_OPERATION_FAILED", 502);
      return snapshot;
    });
    try { await startupPublication; }
    finally { startupPublication = undefined; }
  }
  return Object.freeze({
    refreshAtStartup() {
      return operations.track(refreshAtStartup().catch(() => {
        // A concurrent mutation, active use or retirement takes precedence.
      }));
    },
    async activate(runtime, signal = operations.signal) {
      operations.assertCurrent(); signal.throwIfAborted();
      if (current) throw profileError("PROVIDER_ACTIVATION_DUPLICATE", 503);
      await runtime.listCredentials({ signal });
      signal.throwIfAborted(); operations.assertCurrent();
      if (current) throw profileError("PROVIDER_ACTIVATION_DUPLICATE", 503);
      for (const id of keyProviders) {
        try { await readFile(marker(id)); disabled.add(id); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      direct?.activate(runtime);
      const restored = await direct?.restore(signal);
      signal.throwIfAborted(); operations.assertCurrent();
      if (restored) observed.set("openai-chatgpt", restored);
      current = runtime;
    },
    snapshot,
    reconnectEnvironment(id, {signal} = {}) {
      if (!keyProviders.includes(id) || !disabled.has(id)) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
      return mutate(id, signal, async (runtime, combined) => {
        const credential = await runtime.getAuth(piProviderId(id), {signal:combined});
        if (!credential || (await runtime.listCredentials({signal:combined})).some(row => row.providerId === piProviderId(id)) ||
            runtime.getProviderAuthStatus(piProviderId(id)).source !== "environment") throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
        const models = await observeAccountModels(runtime, id, {signal:combined, fetchFn});
        await forgetMarker(id);
        observed.set(id, new Set(models));
      });
    },
    connect(id, key, { signal } = {}) {
      allowed(id); if (id === "openai-codex" || id === "openai-chatgpt") throw profileError("PROVIDER_METHOD_NOT_ALLOWED", 405);
      if (typeof key !== "string" || !key.trim() || /[\x00-\x1f\x7f]/u.test(key) || Buffer.byteLength(key) > 16384) throw profileError("PROVIDER_INPUT_INVALID", 400);
      const value = key.trim();
      return mutate(id, signal, async (runtime, combined) => {
        const models = await observeAccountModels(runtime, id, { apiKey: value, signal: combined, fetchFn });
        combined.throwIfAborted();
        await runtime.login(piProviderId(id), "api_key", { signal: combined, notify() {}, prompt: async (prompt) => {
          combined.throwIfAborted(); if (prompt.type !== "secret") throw profileError("PROVIDER_AUTH_PROMPT_UNSUPPORTED", 503); return value;
        } });
        combined.throwIfAborted(); await forgetMarker(id); observed.set(id, new Set(models));
      });
    },
    disconnect(id, { signal } = {}) { return mutate(id, signal, async (runtime, combined) => {
      if (keyProviders.includes(id)) {
        await atomicReplaceFile(marker(id), "disconnected\n", { signal: combined });
        disabled.add(id);
      }
      if (id === "openai-chatgpt") { await direct.logout(combined); catalogueNotice = undefined; }
      else await runtime.logout(piProviderId(id), { signal: combined });
      observed.delete(id); }); },
    refresh(id, { signal } = {}) {
      // Manual discovery still supersedes startup reads. Only share the
      // short, exclusive publication of this account's catalogue.
      if (id === "openai-chatgpt" && startupPublication) {
        assert();
        if (!signal) return startupPublication;
        const publication = startupPublication;
        return new Promise((resolve, reject) => {
          const cancel = () => reject(profileError("PROVIDER_OPERATION_CANCELLED", 409));
          if (signal.aborted) return cancel();
          signal.addEventListener("abort", cancel, {once:true});
          publication.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
        });
      }
      return mutate(id, signal, async (runtime, combined) => {
        if (disabled.has(id)) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
        if (id === "openai-chatgpt") {
          try { observed.set(id, await direct.listModels(combined)); catalogueNotice = undefined; }
          catch (error) {
            catalogueNotice = "catalogueUnavailable";
            if (error.code !== "PROVIDER_CATALOGUE_TEMPORARY") throw error;
            const cached = await direct.restore(combined);
            if (cached) observed.set(id, cached); else observed.delete(id);
          }
        } else if (id === "openai-codex") {
          const result = await runtime.refresh({ providers: [id], allowNetwork: false, signal: combined });
          combined.throwIfAborted(); assert();
          if (result.aborted || result.errors.size) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
          await runtime.getAvailable(id, { signal: combined });
        } else {
          const models = await observeAccountModels(runtime, id, { signal: combined, fetchFn });
          combined.throwIfAborted(); observed.set(id, new Set(models));
        }
      });
    },
    loginDirect(signal, interaction) { return mutate("openai-chatgpt", signal, async (_runtime, combined) => {
      await direct.login(combined, interaction);
      observed.delete("openai-chatgpt");
      if (!await direct.configured(combined)) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
      try { observed.set("openai-chatgpt", await direct.listModels(combined)); catalogueNotice = undefined; }
      catch { combined.throwIfAborted(); catalogueNotice = "catalogueUnavailable"; }
    }, true); },
    withOAuthLogin(signal, runPublicLogin) { return mutate("openai-codex", signal, runPublicLogin, true); },
    acquireUse(id, revision) {
      allowed(id); assert(); if (blocked.has(id) || disabled.has(id)) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
      return operations.acquireUse(id, revision, (key) => revisions.get(key));
    },
    directModel(modelId) { return observed.get("openai-chatgpt")?.get(modelId); },
    readRevision(id) { allowed(id); assert(); return revisions.get(id); },
    retireRuntime() { direct?.retire(); current = undefined; observed.clear(); },
  });
}
