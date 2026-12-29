import { executionTarget } from "../../shims/execution-target.mjs";
import { createHash } from "node:crypto";
import { freemem } from "node:os";
import { holdEmbeddingModel } from "./embedding-input.mjs";
import { startEmbeddingResourceGuard } from "./embedding-resource-guard.mjs";
import { addAbortListener } from "node:events";
import { inspectCycleAModel } from "./model-facts.mjs";
import { createEmbeddingUseSettlement } from "./embedding-use-settlement.mjs";

const fail = code => Object.assign(new Error(code), { code });
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join(",") === [...keys].sort().join(",");
const artifact = value => Object.isFrozen(value) && exact(value, ["bytes", "id", "path", "sha256"]) && typeof value.id === "string" && value.path.startsWith("/") && !value.path.includes("\0") && Number.isSafeInteger(value.bytes) && value.bytes >= 0 && /^[a-f0-9]{64}$/.test(value.sha256);
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((ok, failPromise) => { resolve = ok; reject = failPromise; });
  promise.catch(() => {});
  return Object.freeze({ promise, resolve, reject });
};
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : value && typeof value === "object" ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}` : JSON.stringify(value);
const freeze = value => { if (value && typeof value === "object" && !Object.isFrozen(value)) { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };
function qualificationFor(value) { if (!value || typeof value !== "object" || !Number.isSafeInteger(value.upperHostBytes) || value.upperHostBytes < 0 || !/^[a-f0-9]{64}$/.test(value.executionClassDigest)) throw fail("MIRA_EMBEDDING_QUALIFICATION_INVALID"); return value; }

// One resident child. A caller signal gates admission/startup; after health,
// child, descriptor and reservation live with the incarnation/resource owner.
export function createEmbeddingUse({ auxiliary, runFacts, startAuxiliary, llamaArtifact, llamaArtifactId, assertIncarnation, retirementSignal } = {}) {
  if (!auxiliary || !["acquireTransition", "reserve", "releaseAfterSettlement", "readEpoch", "observe"].every(key => typeof auxiliary[key] === "function") || typeof runFacts !== "function" || typeof startAuxiliary !== "function" || !llamaArtifact || typeof assertIncarnation !== "function") throw fail("MIRA_EMBEDDING_DEPENDENCY_INVALID");
  const lifecycle = new AbortController(), lifetime = AbortSignal.any([lifecycle.signal, retirementSignal].filter(Boolean));
  let retired = false, retainedFailure = null, idleRelease = null;
  const uses = new Map(), owned = new Set();
  // R07 same-owner extraction: the attempt/resident owner-state bundle is
  // mutated only through this object by the settlement helpers.
  const state = { attempt: null, resident: null };
  const track = promise => { owned.add(promise); promise.finally(() => owned.delete(promise)).catch(() => {}); return promise; };
  const assertLive = () => { if (retired || lifecycle.signal.aborted) throw fail("MIRA_EMBEDDING_RETIRED"); assertIncarnation(); };
  const recordFailure = error => retainedFailure ||= error;
  const settlement = createEmbeddingUseSettlement({ auxiliary, track, recordFailure, retainedFailure: () => retainedFailure, state });
  async function releaseRetainedTransition(value) {
    if (!value.transition) return;
    if (value.transitionFailure) throw value.transitionFailure;
    try {
      await auxiliary.releaseTransition(value.transition);
      value.transition = null;
    } catch (error) {
      // This is not an ordinary startup failure: capacity still owns the
      // transition and reservation.  Latch it at the shared cleanup seam so
      // successor admission and quiescence cannot falsely report clean.
      // A transition-release failure can occur after the reservation's clean
      // physical release removed its facade lease.  The still-retained
      // transition is the authoritative cleanup capability in that branch.
      let debt = error;
      try { auxiliary.markCleanupDebt({ transition: value.transition, reservation: null }, error); }
      catch (notification) { debt = new AggregateError([error, notification], error.message); }
      value.transitionFailure = debt;
      recordFailure(debt);
      throw debt;
    }
  }
  const drainUses = async () => {
    const active = [...uses.values()];
    for (const use of active) use.controller.abort(fail("MIRA_EMBEDDING_RETIRED"));
    // A use must start its own retained release path before quiescence can
    // report clean; a fabricated resolved promise would skip its readers.
    try {
      await settlement.settle(active.map(use => use.release()), "MIRA_EMBEDDING_CLEANUP_DEBT");
    } catch (error) {
      if (!(error instanceof AggregateError) || !error.errors.every(settlement.retirementReason)) throw error;
    }
  };

  async function releasePreAdmissionAttempt(value) {
    // A start rejection without a producer tail is the one branch in which C
    // still owns the input.  Its actual close is the reservation settlement;
    // do not manufacture a resolved substitute for that physical work.
    const close = value.input?.release() ?? Promise.resolve();
    // A carried U13 cleanup debt must be latched before this facade is asked
    // to release the reservation.  The exact physical close remains joined,
    // but capacity must not make U available in the gap before the carried
    // debt is observed.
    if (settlement.cleanupDebt(value.error)) auxiliary.markCleanupDebt({ transition: value.transition, reservation: value.reservation }, value.error);
    value.cleanup = track(auxiliary.releaseAfterSettlement(value.reservation, close));
    try {
      await value.cleanup;
      if (settlement.cleanupDebt(value.error)) throw value.error;
      await releaseRetainedTransition(value);
      if (state.attempt === value) state.attempt = null;
    } catch (error) {
      recordFailure(error);
      throw retainedFailure;
    }
  }

  async function releaseAdmittedAttempt(value, physical) {
    // Once U13 accepted the owned input, only its settled/physical tail owns
    // descriptor release.  C joins that exact tail and releases capacity only
    // through the same witness; it must never close the transferred input.
    // See pre-admission cleanup above: retain the exact U13 tail while
    // fencing the shared capacity owner before its release continuation can
    // remove this reservation.
    if (settlement.cleanupDebt(value.error)) auxiliary.markCleanupDebt({ transition: value.transition, reservation: value.reservation }, value.error);
    const release = auxiliary.releaseAfterSettlement(value.reservation, physical);
    value.cleanup = track((async () => {
      const outcomes = await Promise.allSettled([physical, release]);
      const rejected = outcomes.find(({ status }) => status === "rejected");
      if (rejected) throw rejected.reason;
      if (settlement.cleanupDebt(value.error)) throw value.error;
      await releaseRetainedTransition(value);
      if (state.attempt === value) state.attempt = null;
    })());
    try {
      await value.cleanup;
    } catch (error) {
      // Do not lose a real physical cleanup failure behind the interrupted observation.
      recordFailure(value.error?.code === "MIRA_AUXILIARY_MEMORY_ENDED" && error !== value.error
        ? new AggregateError([value.error, error], value.error.message)
        : value.error ?? error);
      throw retainedFailure;
    }
  }
  async function failStart(value, error, returned = false) {
    value.error = error;
    // A failed loading child has no resident owner yet.  Stop its admitted
    // sampler before beginning the exact input/reservation cleanup path; the
    // sampler itself is joined later by the same attempt/quiesce owner.
    value.guard?.beginRetire();
    const physical = error?.physicalSettlement;
    if (physical !== undefined && !(physical instanceof Promise)) throw fail("MIRA_EMBEDDING_PRODUCER_CONTRACT_INVALID");
    // No tail on a thrown start rejection is B preadmission: the caller still
    // owns the descriptor and clean unwind permits a later explicit retry.
    if (!returned && physical === undefined) return releasePreAdmissionAttempt(value);
    if (physical === undefined) { const debt = fail("MIRA_EMBEDDING_PRODUCER_CONTRACT_INVALID"); recordFailure(debt); await auxiliary.releaseAfterSettlement(value.reservation, Promise.reject(debt)).catch(() => {}); return; }
    return releaseAdmittedAttempt(value, physical);
  }
  async function createResident(request, requestSignal) {
    if (!exact(request, ["modelArtifact", "qualification"]) || !artifact(request.modelArtifact) || request.modelArtifact.id !== "embedding-model" || !/^[a-f0-9]{64}$/.test(llamaArtifactId || "")) throw fail("MIRA_EMBEDDING_QUALIFICATION_INVALID");
    const qualification = request.qualification, startup = new AbortController(), startupDone = deferred();
    const forwardAbort = () => startup.abort(requestSignal?.reason), detach = () => requestSignal?.removeEventListener("abort", forwardAbort);
    if (requestSignal?.aborted) forwardAbort(); else requestSignal?.addEventListener("abort", forwardAbort, { once: true });
    const value = { reservation: null, input: null, child: null, guard: null, startupController: startup, startup: startupDone.promise, error: null, cleanup: null, retiring: null, transition: null, transitionFailure: null };
    let transition; state.attempt = value;
    try {
      assertLive(); transition = auxiliary.acquireTransition({ class: "embedding", expectedEpoch: auxiliary.readEpoch() }, requestSignal); value.transition = transition;
      const facts = await inspectCycleAModel(request.modelArtifact.path, { runFacts, signal: startup.signal }); assertLive(); startup.signal.throwIfAborted();
      if (!Number.isSafeInteger(facts?.nativeContext) || facts.nativeContext < 1) throw fail("MIRA_EMBEDDING_CONTEXT_INVALID");
      const argvBasis = Object.freeze(["--host", "127.0.0.1", "--no-agent", "--no-ui-mcp-proxy", "--jinja", "--offline", "--device", "none", "--n-gpu-layers", "0", "--model", `sha256:${request.modelArtifact.sha256}`, "--ctx-size", String(facts.nativeContext), "--embedding", "--pooling", "mean", "--parallel", "1"]);
      const executionClass = freeze({ ...executionTarget, backend: "llama-cpu", argvTemplateDigest: createHash("sha256").update(canonical(argvBasis)).digest("hex"), minimumContext: facts.nativeContext, maximumContext: facts.nativeContext, capacityRule: "qualified-whole-child-v1" });
      const expected = freeze({ class: "embedding", artifactIds: { llama: llamaArtifactId }, modelDigests: { "embedding-model": request.modelArtifact.sha256 }, projectorDigest: null, argvBasis, executionClass, inputEnvelope: { maxBatchItems: 16, dimension: 384, nativeContext: facts.nativeContext } });
      value.reservation = qualification === null
        ? await auxiliary.reserveRuntime({ transition, owner: "embedding", class: "embedding", executionClassDigest: createHash("sha256").update(canonical(executionClass)).digest("hex") }, requestSignal)
        : await auxiliary.reserve({ transition, owner: "embedding", class: "embedding", qualification, expected }, requestSignal);
      value.input = await holdEmbeddingModel(request.modelArtifact, { signal: startup.signal, assertCurrent() { assertLive(); value.reservation.assertCurrent(); }, beforeClose: drainUses });
      const tokens = Object.freeze(["--ctx-size", String(facts.nativeContext)]);
      const launchArgvBasis = Object.freeze({ class: "embedding", tokens, digest: createHash("sha256").update(JSON.stringify(tokens)).digest("hex") });
      let child;
      try { child = await startAuxiliary(Object.freeze({ class: "embedding", verifiedArtifact: llamaArtifact, argvBasis: launchArgvBasis, ownedFiles: Object.freeze([value.input]) }), AbortSignal.any([lifetime, startup.signal])); }
      catch (error) { await failStart(value, error); throw error; }
      value.child = child;
      if (!child || typeof child.retire !== "function" || !(child.settled instanceof Promise) || !(child.health instanceof Promise)) { const error = fail("MIRA_EMBEDDING_PRODUCER_CONTRACT_INVALID"); await failStart(value, error, true); throw error; }
      // The U13 loading handle is already admitted.  Its resource guard must
      // start before health is awaited so a loading process cannot consume
      // memory outside the reservation envelope.
      value.guard = await startEmbeddingResourceGuard({
        child,
        reservation: value.reservation,
        observe: auxiliary.observe,
        readFreeRam: () => freemem(),
        signal: AbortSignal.any([lifetime, startup.signal]),
        onFailure: async error => {
          // Low headroom can evict an idle reader. Never excuse an overrun,
          // an active failure or a failed physical release.
          if (error.lowHeadroom && !retired && !uses.size && state.resident?.child === child) {
            value.guard.beginRetire();
            idleRelease = settlement.retireResident(null, true);
            try { await idleRelease; } finally { idleRelease = null; }
            return "idle-released";
          }
          recordFailure(error);
          try { child.retire(); } catch (retireError) { recordFailure(retireError); }
          const carried = Object.assign(error, { physicalSettlement: child.settled });
          await failStart(value, carried, true).catch(recordFailure);
        },
      });
      let health;
      try { health = await child.health; }
      catch (error) { const carried = error?.physicalSettlement ? error : Object.assign(error, { physicalSettlement: child.settled }); await failStart(value, carried, true); throw error; }
      assertLive(); value.reservation.assertCurrent(); value.input.assertCurrent();
      if (!exact(health, ["assertCurrent", "bearer", "context", "model", "origin", "signal"]) || typeof health.assertCurrent !== "function" || typeof health.origin !== "string" || typeof health.bearer !== "string" || typeof health.model !== "string" || !Number.isSafeInteger(health.context) || health.context !== facts.nativeContext) throw fail("MIRA_EMBEDDING_HEALTH_INVALID");
      await value.guard.sample();
      assertLive(); value.reservation.assertCurrent(); value.input.assertCurrent(); health.assertCurrent();
      await releaseRetainedTransition(value);
      detach();
      const complete = { ...value, artifact: request.modelArtifact, qualification, health, epoch: value.reservation.epoch };
      state.resident = complete;
      Object.freeze(complete);
      state.attempt = null;
      Promise.resolve(child.settled).then(() => settlement.retireResident(), error => settlement.retireResident(error)).catch(() => {});
      startupDone.resolve();
      return complete;
    } catch (error) {
      detach();
      // A stop may win the race with the loading child's first RSS sample.
      // Capture provenance before any await: a later stop cannot excuse a fault.
      const endedAtStop = retired && startup.signal.aborted && value.child &&
        error?.code === "MIRA_AUXILIARY_MEMORY_ENDED" && error.physicalSettlement === value.child.settled;
      // Every post-admission failure must leave through the ownership path
      // selected by whether U13 has accepted a child.  In particular, an
      // invalid health projection is not a preadmission failure merely
      // because no endpoint was returned to this caller.
      if (!transition) {
        // A busy capacity owner rejected admission before transferring any
        // resource. No later cleanup callback exists to free our attempt.
        if (state.attempt === value) state.attempt = null;
      } else if (state.resident?.child === value.child) {
        await settlement.retireResident(error).catch(() => {});
      } else if (value.child && !value.cleanup) {
        const carried = error?.code === "MIRA_AUXILIARY_MEMORY_ENDED"
          ? Object.assign(new Error(error.message, {cause:error}), {code:error.code,physicalSettlement:
              endedAtStop && typeof error.joinStop === "function" ? error.joinStop() : value.child.settled})
          : error?.physicalSettlement
          ? error
          : Object.assign(error, { physicalSettlement: value.child.settled });
        await failStart(value, carried, true).catch(() => {});
      } else if (value.reservation && !value.cleanup) {
        // Reservation/input admission succeeded but U13 was never called.
        // This remains caller-owned preadmission cleanup, not an admitted
        // child failure, and must not leave the attempt resident forever.
        await releasePreAdmissionAttempt(value).catch(() => {});
      } else if (!value.reservation && transition) {
        try {
          await releaseRetainedTransition(value);
        } catch (cleanup) {
          // A failed pre-reservation transition unwind is still shared
          // capacity cleanup.  Keep the admission facts as well as the
          // cleanup cause for the embedding caller and quiescence.
          error = new AggregateError([error, cleanup], error.message);
          retainedFailure = error;
        }
        if (state.attempt === value) state.attempt = null;
      }
      // The facts helper reports a bare abort before spawn or after joining
      // its child. Only the retirement join may succeed after clean unwind.
      // Return the caller’s own retirement reason only after this clean join.
      const cancelled = retired && startup.signal.aborted && transition && !value.transition &&
        !value.reservation && !value.transitionFailure && error?.constructor === Error &&
        error.message === "PHASE3_CYCLE_A_HELPER_ABORTED" &&
        Reflect.ownKeys(error).every(key => key === "message" || key === "stack");
      // The caller still fails admission. Only the shutdown join may succeed,
      // after physical settlement and both capacity releases have succeeded.
      const stoppedCleanly = endedAtStop && value.cleanup &&
        await value.cleanup.then(() => true, () => false) && !value.transition && !retainedFailure;
      if (cancelled || stoppedCleanly) {
        startupDone.resolve();
        requestSignal?.throwIfAborted();
      }
      else startupDone.reject(error);
      throw error;
    }
  }

  async function acquire(request, signal) {
    if (idleRelease) {
      const waiting = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
      waiting.throwIfAborted();
      const cancelled = Promise.withResolvers();
      const listener = addAbortListener(waiting, () => cancelled.reject(waiting.reason));
      try { await Promise.race([idleRelease, cancelled.promise]); }
      finally { listener[Symbol.dispose](); }
    }
    assertLive(); signal?.throwIfAborted(); if (retainedFailure) throw retainedFailure;
    if (state.attempt || uses.size) throw fail("MIRA_AUXILIARY_RESOURCE_BUSY"); // C6-F01: the R07 extraction retained the bundle on state
    const value = state.resident ?? await createResident(request, signal);
    if (value.artifact !== request.modelArtifact || value.qualification !== request.qualification) throw fail("MIRA_EMBEDDING_RESIDENT_MISMATCH");
    const controller = new AbortController(), useSignal = AbortSignal.any([lifetime, signal, controller.signal].filter(Boolean));
    const use = { controller, pending: new Set(), releasing: false, releasePromise: null, release: null }; uses.set(use, use);
    const assertCurrent = () => { if (uses.get(use) !== use || use.releasing || state.resident !== value) throw fail("MIRA_EMBEDDING_STALE_USE"); assertLive(); value.reservation.assertCurrent(); value.input.assertCurrent(); value.health.assertCurrent(); useSignal.throwIfAborted(); };
    const useTrack = promise => { assertCurrent(); const tracked = Promise.resolve(promise); use.pending.add(tracked); tracked.finally(() => use.pending.delete(tracked)).catch(() => {}); return tracked; };
    const release = () => use.releasePromise ||= (async () => { use.releasing = true; controller.abort(fail("MIRA_EMBEDDING_STALE_USE")); while (use.pending.size) await settlement.settle([...use.pending], "MIRA_EMBEDDING_CLEANUP_DEBT"); if (uses.get(use) === use) uses.delete(use); })();
    use.release = release;
    return Object.freeze({ origin: value.health.origin, bearer: value.health.bearer, model: value.health.model, context: value.health.context, signal: useSignal, assertCurrent, modelArtifact: value.artifact, epoch: value.epoch, track: useTrack, release });
  }
  return Object.freeze({
    acquire,
    beginRetire() { if (retired) return; retired = true; lifecycle.abort(fail("MIRA_EMBEDDING_RETIRED")); for (const use of uses.values()) use.controller.abort(fail("MIRA_EMBEDDING_RETIRED")); settlement.retireResident(null, true).catch(recordFailure); try { state.attempt?.startupController.abort(fail("MIRA_EMBEDDING_RETIRED")); state.attempt?.guard?.beginRetire(); state.attempt?.child?.retire(); } catch (error) { recordFailure(error); } },
    async quiesce() {
      try {
        await settlement.settle([drainUses(), state.attempt?.startup, state.attempt?.guard?.quiesce(), state.attempt?.cleanup, state.resident?.guard?.quiesce(), settlement.retireResident(), ...owned], "MIRA_EMBEDDING_CLEANUP_DEBT");
      } catch (error) {
        // A cleanup aggregate is evidence of the joins, but the first
        // latched lifecycle failure remains the owner-visible reason.
        if (retainedFailure) throw retainedFailure;
        throw error;
      }
      if (retainedFailure) throw retainedFailure;
    },
  });
}
