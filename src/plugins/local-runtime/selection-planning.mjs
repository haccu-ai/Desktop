import { onPreviousUnload } from "./selection-activity.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { serializeSelection } from "./selection-state.mjs";
import { previousFromSnapshot } from "./selection-journal.mjs";
import { serializeCandidatePreset, assertRouterIdentityOwnership, assertCandidateCatalogue, observeOwnedModels, ensureOwnedUnloaded, ensureOwnedLoaded } from "./selection-router.mjs";

const fail = code => { throw new Error(code); };
// A temporary physical release inside the selection owner's existing token.
// No durable state, memory credit or allocation policy lives in this helper.
export function createSelectionPlanning({ dataRoot, router, aliases, capacity, readState, getReady, exactPi, qualify, check, ownerSignal, isRetiring, fence, restored, block, makeOperation, track, finishOperation, refreshPi, beginCleanup, recover, endCleanup }) {
  const current = operation => { operation.controller.signal.throwIfAborted(); check(operation); };
  const verify = async (previous, operation, loaded, allowJournal = false) => {
    current(operation);
    const state = await readState();
    if (state.selectionSnapshot.kind !== "valid" || !state.selectionSnapshot.raw.equals(serializeSelection(previous.candidate)) ||
      (state.journalSnapshot.kind !== "absent" && !(allowJournal && state.journalSnapshot.journal?.transactionId === operation.transactionId))) fail("PHASE3_CYCLE_C_PREFLIGHT_CHANGED");
    if (!Buffer.from(await readFile(join(dataRoot,"local-runtime/models.ini"))).equals(serializeCandidatePreset({candidate:previous.candidate,aliasHandle:previous.handle}))) fail("PHASE3_CYCLE_C_PRESET_CHANGED");
    await aliases.validate(previous.handle,previous.facts);
    const observed = await observeOwnedModels({router,owned:[{candidate:previous.candidate,aliasHandle:previous.handle}],signal:operation.controller.signal});
    assertRouterIdentityOwnership({candidate:previous.candidate,rows:observed.rows,selection:state.selectionSnapshot.selection});
    const row = assertCandidateCatalogue({rows:observed.rows,candidate:previous.candidate,aliasHandle:previous.handle,requireLoaded:loaded === true});
    if (loaded === false && row.status.value !== "unloaded") fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
    if (loaded === true) exactPi(previous.candidate);
    current(operation);
  };
  async function suspend(operation) {
    capacity.assertPlanningIdle(operation.token,operation.controller.signal);
    const previous = getReady();
    if (!previous) return null;
    await verify(previous,operation,true);
    if (getReady() !== previous) fail("PHASE3_CYCLE_C_PREFLIGHT_CHANGED");
    // This happens synchronously before the first physical mutation.
    fence(previous,operation);
    let transferred = false, restorePromise;
    const release = {
      previous, unloaded:false,
      transfer() { transferred = true; },
      restore: () => restorePromise ??= (async () => {
        if (transferred || isRetiring()) return;
        const cleanup = {...operation,controller:new AbortController()};
        const abort = () => cleanup.controller.abort(ownerSignal.reason);
        if (ownerSignal.aborted) abort(); else ownerSignal.addEventListener("abort",abort,{once:true});
        try {
          await verify(previous,cleanup,null,true);
          if (operation.consumed || operation.journal) {
            cleanup.previousReady ??= previous;
            beginCleanup(cleanup);
            try { await recover(cleanup,operation.planningError); operation.planningRecovered = true; }
            finally { endCleanup(cleanup); }
            return;
          }
          await ensureOwnedLoaded({router,candidate:previous.candidate,aliasHandle:previous.handle,signal:cleanup.controller.signal});
          await refreshPi();
          await verify(previous,cleanup,true,true);
          if (!isRetiring()) await restored(previous,operation,cleanup);
        } catch (error) {
          if (isRetiring()) return;
          error.cleanupDebt = true;
          capacity.markCleanupDebt({token:operation.token,auxiliaryLease:null},error);
          block(error);
          throw error;
        } finally { ownerSignal.removeEventListener("abort",abort); }
      })(),
    };
    operation.planningRelease = release;
    try {
      await ensureOwnedUnloaded({
        router, candidate: previous.candidate, aliasHandle: previous.handle, signal: operation.controller.signal,
        onUnload: onPreviousUnload(operation),
      });
      release.unloaded = true;
      current(operation);
      return release;
    } catch (error) {
      try { await release.restore(); } catch (cleanupError) { error.cleanupErrors = [...(error.cleanupErrors??[]),cleanupError]; error.cleanupDebt = true; }
      throw error;
    }
  }
  async function capturePrevious(snapshot,evidence,operation) {
    let restorable = false;
    const previous = getReady();
    if (previous && snapshot.kind === "valid" && previous.candidate.qualifiedSelectionDigest === snapshot.selection.qualifiedSelectionDigest) {
      const released = operation.planningRelease?.previous === previous && operation.planningRelease.unloaded;
      await verify(previous,operation,!released);
      try { await qualify(snapshot.selection,snapshot.raw,operation); restorable = true; }
      catch (error) { if (!error?.nonrestorable) throw error; }
    }
    return previousFromSnapshot(snapshot,restorable);
  }
  function planProfiles(input) {
    const operation = makeOperation(input);
    const abort = () => operation.controller.abort(input.signal?.reason);
    if (input.signal?.aborted) abort(); else input.signal?.addEventListener("abort",abort,{once:true});
    return track((async () => {
      let result, error;
      try { await suspend(operation); result = await capacity.planProfiles({...input,signal:operation.controller.signal}); }
      catch (cause) { error = cause; }
      try {
        if (error) await restoreAfterFailure(operation,error);
        else await operation.planningRelease?.restore();
      } finally { input.signal?.removeEventListener("abort",abort); finishOperation(operation); }
      if (error) throw error;
      return result;
    })());
  }
  async function restoreAfterFailure(operation,error) {
    operation.planningError = error;
    try { await operation.planningRelease?.restore(); return true; }
    catch (cleanupError) { error.cleanupErrors = [...(error.cleanupErrors??[]),cleanupError]; error.cleanupDebt = true; return false; }
  }
  return Object.freeze({suspend,capturePrevious,restoreAfterFailure,planProfiles});
}
