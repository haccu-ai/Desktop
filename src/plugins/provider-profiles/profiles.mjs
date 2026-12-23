import { selectedDetails } from "./compatible-details.mjs";
import { randomUUID } from "node:crypto";
import { normalizeProfileFields, nextProfileRevision, validateProfileStore, profileError } from "./profile-schema.mjs";
import { replaceModelRecords, mergeDiscoveredIds } from "./model-records.mjs";
import { confirmProfileStoreCleanup } from "./profile-store.mjs";

function autoContext(details, previous) {
  return details.contextWindow || previous?.contextWindow || 16384;
}

async function settledValues(promises) {
  const results = await Promise.allSettled(promises);
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
  return results.map((result) => result.value);
}

// Owns credential-blind committed intent; executable registrations remain Pi-owned.
export function createCompatibleProfiles({ operations, readStore, writeStore, createProvider,
  observeModels, fetchFn = globalThis.fetch, invalidateRoleBindings, projectProfile, confirmCleanupSettled = confirmProfileStoreCleanup, uuid = randomUUID }) {
  for (const fn of [readStore, writeStore, createProvider, observeModels, invalidateRoleBindings, projectProfile, uuid]) if (typeof fn !== "function") throw new TypeError("PROVIDER_PROFILE_DEPENDENCY_INVALID");
  let committed = validateProfileStore({ schemaVersion: 1, profiles: [] }), runtime;
  let active = false, unavailable = false, cleanupDebt = null, retirementCheck;
  const registrations = new Set(), blocked = new Set();
  const find = (id) => committed.profiles.find((profile) => profile.id === id);
  function ready() {
    operations.assertCurrent();
    if (!active || unavailable) throw profileError(cleanupDebt ? "PROVIDER_PROFILE_CLEANUP_REQUIRED" : "PROVIDER_PROFILE_STATE_UNAVAILABLE", 503);
  }
  function requireProfile(id) { const profile = find(id); if (!profile) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409); return profile; }
  function assertRevision(id, revision) {
    operations.assertCurrent();
    if (find(id)?.revision !== revision) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
  }
  async function invalidate(id, reason, signal) {
    blocked.add(id);
    signal.throwIfAborted(); operations.assertCurrent();
    await operations.invalidate(id, reason, signal);
    signal.throwIfAborted(); operations.assertCurrent();
    await invalidateRoleBindings(id, reason, signal);
    signal.throwIfAborted(); operations.assertCurrent();
  }
  async function refreshRuntime(id, signal, revision) {
    const result = await runtime.refresh({ providers: [id], allowNetwork: false, signal });
    signal.throwIfAborted(); assertRevision(id, revision);
    if (result.aborted || result.errors.size) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
  }
  async function loadStore(signal) {
    try { return validateProfileStore(await readStore({ signal })); }
    catch (error) {
      if (error.cleanupRequired) { cleanupDebt = error.cleanupDebt; unavailable = true; }
      throw error;
    }
  }
  async function commit(next, signal) {
    const validated = validateProfileStore(next);
    try {
      const result = await writeStore({ value: validated, signal });
      if (result.committed !== true || result.readbackVerified !== true) throw profileError("PROVIDER_PROFILE_DURABILITY_UNCERTAIN", 503);
      committed = validated;
    } catch (error) {
      if (error.cleanupRequired) { cleanupDebt = error.cleanupDebt; unavailable = true; }
      if (error.code === "PROVIDER_PROFILE_DURABILITY_UNCERTAIN") unavailable = true;
      throw error;
    }
  }
  function replace(id, profile) {
    return { schemaVersion: 1, profiles: committed.profiles.flatMap((old) => old.id === id ? (profile ? [profile] : []) : [old]) };
  }
  function sanitize(error, signal) {
    if (error?.cleanupRequired) return error;
    if (error?.name === "CredentialSynchronizationError") return profileError("PROVIDER_CREDENTIAL_SYNC_FAILED", 503);
    if (signal.aborted) return profileError("PROVIDER_OPERATION_CANCELLED", 409);
    if (error?.code?.startsWith("PROVIDER_")) return error;
    return profileError("PROVIDER_OPERATION_FAILED", 502);
  }
  function mutate(id, signal, work) {
    ready();
    const reservation = operations.reserveMutation(id, { signal });
    const task = Promise.resolve().then(async () => {
      try { reservation.assertCurrent(); return await work(reservation.signal, reservation); }
      catch (error) { throw sanitize(error, reservation.signal); }
      finally { reservation.release(); }
    });
    return operations.track(task);
  }
  function register(id) {
    if (registrations.has(id)) return;
    runtime.registerNativeProvider(createProvider({ profileId: id, readCommitted: () => requireProfile(id) }));
    registrations.add(id);
  }
  async function safe(id, signal = operations.signal, publishReady = false) {
    const profile = requireProfile(id), wasBlocked = blocked.has(id), wasUnavailable = unavailable;
    const available = publishReady || (!wasBlocked && !wasUnavailable);
    const projected = await projectProfile(profile, { runtime, available, signal });
    signal.throwIfAborted(); assertRevision(id, profile.revision);
    if (wasBlocked !== blocked.has(id) || wasUnavailable !== unavailable) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
    return projected;
  }
  async function publishReady(id, signal) {
    const projected = await safe(id, signal, true);
    blocked.delete(id);
    return projected;
  }
  async function change(id, signal, update, reason) {
    return mutate(id, signal, async (combined) => {
      const old = requireProfile(id), revision = nextProfileRevision(old);
      const fields = { ...old, ...update(old), revision };
      const destinationChanged = old.baseUrl !== fields.baseUrl || old.authMode !== fields.authMode;
      // Admission, exclusions and inferred model capabilities belong to one endpoint.
      const next = destinationChanged ? { ...fields, models: [], excludedDiscoveredIds: [] } : fields;
      validateProfileStore(replace(id, next));
      await invalidate(id, reason, combined); combined.throwIfAborted(); assertRevision(id, old.revision);
      if (destinationChanged) await runtime.logout(id, { signal: combined });
      combined.throwIfAborted(); assertRevision(id, old.revision);
      await commit(replace(id, next), combined);
      await refreshRuntime(id, combined, revision);
      return publishReady(id, combined);
    });
  }
  async function credential(id, key, signal, remove) {
    return mutate(id, signal, async (combined) => {
      const profile = requireProfile(id);
      if (profile.authMode !== "api-key") throw profileError("PROVIDER_METHOD_NOT_ALLOWED", 405);
      let value;
      if (!remove) {
        if (typeof key !== "string" || !key.trim() || /[\x00-\x1f\x7f]/u.test(key) || Buffer.byteLength(key) > 16384) throw profileError("PROVIDER_INPUT_INVALID", 400);
        value = key.trim();
      }
      await invalidate(id, remove ? "credential-disconnect" : "credential-connect", combined);
      combined.throwIfAborted(); assertRevision(id, profile.revision);
      if (remove) await runtime.logout(id, { signal: combined });
      else await runtime.login(id, "api_key", { signal: combined, notify() {}, prompt: async (prompt) => {
        combined.throwIfAborted(); if (prompt.type !== "secret") throw profileError("PROVIDER_AUTH_PROMPT_UNSUPPORTED", 503); return value;
      } });
      // Public login/logout already perform offline availability synchronization.
      combined.throwIfAborted(); assertRevision(id, profile.revision);
      return publishReady(id, combined);
    });
  }
  // Hints must not reserve a provider or block Save. Reject stale reads on mutation.
  function readMetadata(id, signal, load) {
    ready();
    const read = operations.captureRead(), profile = requireProfile(id);
    if (profile.disconnected || blocked.has(id)) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
    const combined = AbortSignal.any([operations.signal, ...(signal ? [signal] : [])]);
    return operations.track((async () => {
      combined.throwIfAborted();
      // A list response may arrive after logout. Guard every subsequent SDK
      // request, including pagination and native metadata, before dispatch.
      const currentFetch = (...args) => {
        combined.throwIfAborted(); read.assertCurrent();
        return fetchFn(...args);
      };
      const result = await load(profile, combined, currentFetch);
      combined.throwIfAborted(); read.assertCurrent();
      return result;
    })());
  }
  return Object.freeze({
    activate(nextRuntime, signal) {
      operations.assertCurrent(); signal?.throwIfAborted();
      if (active || runtime) throw profileError("PROVIDER_ACTIVATION_DUPLICATE", 503);
      const reservation = operations.reserveMutation(null, { signal });
      runtime = nextRuntime;
      const task = Promise.resolve().then(async () => {
        const combined = reservation.signal;
        try {
          combined.throwIfAborted(); committed = await loadStore(combined);
          await runtime.listCredentials({ signal: combined });
          for (const profile of committed.profiles) { blocked.add(profile.id); register(profile.id); await refreshRuntime(profile.id, combined, profile.revision); blocked.delete(profile.id); }
          operations.assertCurrent(); combined.throwIfAborted(); active = true;
        } catch (error) { unavailable = true; throw sanitize(error, combined); }
        finally { reservation.release(); }
      });
      return operations.track(task);
    },
    snapshot() { return operations.track(Promise.resolve().then(async () => {
      ready(); const profiles = committed.profiles;
      const projected = await settledValues(profiles.map((profile) => safe(profile.id)));
      ready(); if (profiles !== committed.profiles) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
      return Object.freeze(projected);
    })); },
    create(body, { signal } = {}) {
      const fields = normalizeProfileFields(body);
      return mutate("@compatible-create", signal, async (combined) => {
        if (committed.profiles.length >= 64) throw profileError("PROVIDER_PROFILE_LIMIT", 400);
        const id = `mira-compatible-${uuid()}`;
        const profile = { id, ...fields, revision: 0, models: [], excludedDiscoveredIds: [] };
        blocked.add(id); await commit({ schemaVersion: 1, profiles: [...committed.profiles, profile] }, combined);
        combined.throwIfAborted(); operations.assertCurrent(); register(id);
        await refreshRuntime(id, combined, 0); return publishReady(id, combined);
      });
    },
    edit(id, body, { signal } = {}) { const fields = normalizeProfileFields(body); return change(id, signal, () => fields, "profile-edit"); },
    setConnected(id, connected, { signal } = {}) {
      if (typeof connected !== "boolean") throw profileError("PROVIDER_INPUT_INVALID");
      return change(id, signal, () => ({ disconnected: !connected }), "profile-connection");
    },
    replaceModels(id, body, { signal } = {}) { return change(id, signal, (old) => replaceModelRecords(old, body), "models-edit"); },
    remove(id, { signal } = {}) {
      return mutate(id, signal, async (combined) => {
        const old = requireProfile(id); nextProfileRevision(old);
        await invalidate(id, "profile-delete", combined); combined.throwIfAborted(); assertRevision(id, old.revision);
        await runtime.logout(id, { signal: combined }); combined.throwIfAborted(); assertRevision(id, old.revision);
        await commit(replace(id, null), combined); combined.throwIfAborted(); operations.assertCurrent();
        if (registrations.has(id)) { runtime.unregisterProvider(id); registrations.delete(id); }
        await refreshRuntime(id, combined, undefined); blocked.delete(id);
        return Object.freeze({ deleted: true });
      });
    },
    connect(id, key, { signal } = {}) { return credential(id, key, signal, false); },
    disconnect(id, { signal } = {}) { return credential(id, undefined, signal, true); },
    refresh(id, { signal } = {}) {
      return mutate(id, signal, async (combined) => {
        const old = requireProfile(id), revision = nextProfileRevision(old);
        if (old.disconnected) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
        const ids = await observeModels({ runtime, profile: old, signal: combined });
        combined.throwIfAborted(); assertRevision(id, old.revision);
        const fields = mergeDiscoveredIds(old, ids);
        await invalidate(id, "models-refresh", combined); combined.throwIfAborted();
        await commit(replace(id, { ...old, ...fields, revision }), combined);
        register(id); await refreshRuntime(id, combined, revision); return publishReady(id, combined);
      });
    },
    samplingDefaults(id, model, {signal} = {}) {
      return readMetadata(id, signal, (profile, combined, currentFetch) => {
        if (!profile.models.some(row => row.id === model)) throw profileError("PROVIDER_MODEL_INPUT_INVALID");
        return observeModels({runtime, profile, fetchFn:currentFetch, defaultsFor:model,
          signal:AbortSignal.any([combined, AbortSignal.timeout(5000)])});
      });
    },
    listChoices(id, { signal, model } = {}) {
      return readMetadata(id, signal, async (profile, combined, currentFetch) => {
        const rows = await observeModels({runtime, profile, fetchFn:currentFetch, signal:combined});
        combined.throwIfAborted();
        const previous = new Map(profile.models.map(row => [row.id, row]));
        if (model !== undefined) {
          const match = rows.find(row => row.id === model);
          if (!match) throw profileError("PROVIDER_MODEL_NO_LONGER_LISTED",409);
          const details = await selectedDetails(profile, match, combined, currentFetch);
          return [{id:model, contextWindow:details.contextWindow, autoContext:autoContext(details, previous.get(model))}];
        }
        return rows.map(row => ({
          id:row.id, contextWindow:row.contextWindow,
          autoContext:row.nativeDetails && !row.contextWindow && profile.baseUrl.endsWith("/v1")
            ? undefined : autoContext(row, previous.get(row.id))
        }));
      });
    },
    chooseModel(id, body, { signal } = {}) {
      if (typeof body.model !== "string" || (body.context !== "auto" && (!Number.isSafeInteger(body.context) || body.context <= 0)))
        throw profileError("PROVIDER_INPUT_INVALID");
      return mutate(id, signal, async combined => {
        const old = requireProfile(id);
        if (old.disconnected) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
        const listed = await observeModels({ runtime, profile: old, signal: combined });
        const match = listed.find(model => model.id === body.model);
        if (!match) throw profileError("PROVIDER_MODEL_NO_LONGER_LISTED", 409);
        const details = await selectedDetails(old, match, combined, fetchFn);
        const previous = old.models.find(model => model.id === body.model);
        const contextWindow = body.context === "auto"
          ? autoContext(details, previous)
          : Math.min(body.context, details.contextWindow || body.context);
        const maxTokens = Math.min(details.maxTokens || previous?.maxTokens || 4096, contextWindow);
        const selected = { id: body.model, contextWindow, maxTokens, transcription: details.transcription === true, reasoning: details.reasoning ?? previous?.reasoning ?? false, input: details.input || previous?.input || ["text"] };
        if (previous?.contextWindow === contextWindow && previous.maxTokens === maxTokens && previous.reasoning === selected.reasoning && Boolean(previous.transcription) === selected.transcription &&
            JSON.stringify(previous.input) === JSON.stringify(selected.input)) return safe(id, combined);
        const fields = replaceModelRecords(old, { models: [...old.models.filter(m => m.id !== body.model), selected] }, selected);
        const revision = nextProfileRevision(old);
        await invalidate(id, "models-edit", combined);
        combined.throwIfAborted(); assertRevision(id, old.revision);
        await commit(replace(id, { ...old, ...fields, revision }), combined);
        await refreshRuntime(id, combined, revision);
        return publishReady(id, combined);
      });
    },
    acquireUse(id, revision) {
      ready(); if (blocked.has(id)) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
      if (requireProfile(id).disconnected) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
      return operations.acquireUse(id, revision, (key) => find(key)?.revision);
    },
    async resolveImageCredentialBinding({ profileId, expectedRevision, signal }) {
      ready(); signal?.throwIfAborted();
      if (blocked.has(profileId)) throw profileError("PROVIDER_IMAGE_BINDING_UNAVAILABLE", 409);
      const profile = requireProfile(profileId);
      if (profile.disconnected || profile.authMode !== "api-key" || profile.baseUrl !== "https://openrouter.ai/api/v1")
        throw profileError("PROVIDER_IMAGE_BINDING_UNAVAILABLE", 409);
      const use = operations.acquireUse(profileId, expectedRevision, (id) => find(id)?.revision);
      try {
        const combined = AbortSignal.any([use.signal, ...(signal ? [signal] : [])]);
        combined.throwIfAborted(); use.assertCurrent();
        const resolved = await runtime.getAuth(profileId, { signal: combined });
        combined.throwIfAborted(); ready(); use.assertCurrent();
        if (typeof resolved?.auth?.apiKey !== "string" || !resolved.auth.apiKey.trim() ||
            resolved.auth.baseUrl !== "https://openrouter.ai/api/v1")
          throw profileError("PROVIDER_IMAGE_BINDING_UNAVAILABLE", 409);
        return Object.freeze({ profileId, revision: use.revision, generation: use.generation,
          auth: resolved.auth, env: resolved.env, signal: combined,
          assertCurrent() { combined.throwIfAborted(); ready(); use.assertCurrent(); },
          markCleanupDebt: (error) => use.markCleanupDebt(error),
          release: () => use.release() });
      } catch (error) { use.release(); throw error; }
    },
    readProfile(id) { ready(); return requireProfile(id); },
    readCleanupDebt() { return cleanupDebt; },
    reconcile({ signal } = {}) {
      operations.assertCurrent();
      if (!runtime) throw profileError("PROVIDER_NOT_ACTIVE", 503);
      const reservation = operations.reserveMutation(null, { signal });
      const task = Promise.resolve().then(async () => {
        const combined = reservation.signal;
        try {
          if (cleanupDebt) {
            if (typeof confirmCleanupSettled !== "function" || await confirmCleanupSettled(cleanupDebt, combined) !== true) throw profileError("PROVIDER_PROFILE_CLEANUP_REQUIRED", 503);
            combined.throwIfAborted(); operations.assertCurrent();
          }
          const loaded = await loadStore(combined);
          combined.throwIfAborted(); operations.assertCurrent();
          const ids = new Set([...registrations, ...loaded.profiles.map((profile) => profile.id), ...committed.profiles.map((profile) => profile.id)]);
          for (const id of ids) { await invalidate(id, "profile-reconcile", combined); combined.throwIfAborted(); }
          committed = loaded;
          for (const id of ids) {
            if (!find(id) && registrations.has(id)) { runtime.unregisterProvider(id); registrations.delete(id); }
            if (find(id)) register(id);
            await refreshRuntime(id, combined, find(id)?.revision);
          }
          await runtime.listCredentials({ signal: combined });
          const projected = await settledValues(committed.profiles.map((profile) => safe(profile.id, combined, true)));
          combined.throwIfAborted(); operations.assertCurrent();
          for (const id of ids) blocked.delete(id);
          cleanupDebt = null; unavailable = false; active = true;
          return Object.freeze(projected);
        } catch (error) { unavailable = true; throw sanitize(error, combined); }
        finally { reservation.release(); }
      });
      return operations.track(task);
    },
    retire() { active = false; operations.retire(); },
    async quiesce() {
      // Drain first: the last aborted write can itself record debt. The Pi
      // owner must retain the incarnation until physical cleanup is proven.
      await operations.quiesce();
      if (!cleanupDebt) return;
      // Composition and Pi can join the same retirement concurrently.
      retirementCheck ??= Promise.resolve().then(() => confirmCleanupSettled?.(cleanupDebt))
        .finally(() => { retirementCheck = undefined; });
      if (await retirementCheck !== true) {
        throw profileError("PROVIDER_PROFILE_CLEANUP_REQUIRED", 503);
      }
    },
  });
}
