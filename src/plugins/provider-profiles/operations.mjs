import { randomUUID } from "node:crypto";
import { profileError } from "./profile-schema.mjs";

export function createProviderOperations({ generation, assertIncarnation, invalidateIdle }) {
  if (!Number.isSafeInteger(generation) || typeof assertIncarnation !== "function" || typeof invalidateIdle !== "function") throw new TypeError("PROVIDER_OPERATION_DEPENDENCY_INVALID");
  const controller = new AbortController(), uses = new Map(), pending = new Set();
  let mutation = null, retiring = false, cleanupDebt = null, reportDebt, readVersion = randomUUID();
  const debtReported = new Promise(resolve => { reportDebt = resolve; });
  function current() {
    if (retiring || controller.signal.aborted) throw profileError("PROVIDER_NOT_ACTIVE", 503);
    assertIncarnation(generation);
  }
  function track(promise) {
    pending.add(promise);
    promise.then(() => pending.delete(promise), () => pending.delete(promise));
    return promise;
  }
  return Object.freeze({
    generation, signal: controller.signal,
    assertCurrent: current,
    captureRead() {
      current(); if (mutation) throw profileError("PROVIDER_OPERATION_BUSY", 409);
      const captured = readVersion;
      return Object.freeze({ version:captured, assertCurrent() {
        current(); if (mutation || captured !== readVersion) throw profileError("PROVIDER_OPERATION_BUSY", 409);
      } });
    },
    reserveMutation(providerId, { signal } = {}) {
      current(); signal?.throwIfAborted();
      if (mutation || (providerId === null ? uses.size : uses.get(providerId))) throw profileError("PROVIDER_OPERATION_BUSY", 409);
      const token = {}; mutation = token; readVersion = randomUUID(); let released = false;
      return Object.freeze({
        signal: AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]),
        assertCurrent() { current(); if (released || mutation !== token) throw profileError("PROVIDER_OPERATION_BUSY", 409); },
        release() { if (!released) { released = true; if (mutation === token) { mutation = null; readVersion = randomUUID(); } } },
      });
    },
    acquireUse(providerId, expectedRevision, readRevision) {
      current();
      if (mutation || typeof readRevision !== "function" || readRevision(providerId) !== expectedRevision) throw profileError("PROVIDER_OPERATION_BUSY", 409);
      uses.set(providerId, (uses.get(providerId) ?? 0) + 1); let released = false, settle;
      track(new Promise((resolve) => { settle = resolve; }));
      return Object.freeze({ generation, providerId, revision: expectedRevision, signal: controller.signal,
        assertCurrent() { current(); if (released || readRevision(providerId) !== expectedRevision) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409); },
        markCleanupDebt(error) {
          if (released) throw profileError("PROVIDER_PROFILE_UNAVAILABLE", 409);
          cleanupDebt ??= error instanceof Error ? error : profileError("PROVIDER_PROFILE_CLEANUP_REQUIRED", 503);
          reportDebt(); controller.abort(profileError("PROVIDER_PROFILE_CLEANUP_REQUIRED", 503));
        },
        release() { if (!released) { released = true; const count = uses.get(providerId) - 1; if (count) uses.set(providerId, count); else uses.delete(providerId); settle(); } },
      });
    },
    invalidate(providerId, reason, signal) { current(); signal?.throwIfAborted(); return invalidateIdle(providerId, reason, signal); },
    track,
    retire() { retiring = true; controller.abort(profileError("PROVIDER_NOT_ACTIVE", 503)); },
    async quiesce() {
      while (pending.size) {
        if (cleanupDebt) throw cleanupDebt;
        await Promise.race([Promise.allSettled([...pending]), debtReported]);
      }
      if (cleanupDebt) throw cleanupDebt;
    },
  });
}
