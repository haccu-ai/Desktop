import { auxiliaryMemory, availableAuxiliaryBytes } from "./auxiliary-memory.mjs";
import { projectorPlanner } from "./projector-fit.mjs";
import { assertNativeConfigAbsent, hostReserveBytes as reserveFor, readCapacityResources } from "./context-environment.mjs";
import { createCapacityFit } from "./context-capacity-fit.mjs";
import { assertCycleAModelFactsCurrent, inspectCycleAModel } from "./model-facts.mjs";
import { createHash } from "node:crypto";
import { freemem, totalmem } from "node:os";

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join(",") === [...keys].sort().join(",");
const fail = (code) => { throw new Error(code); };
const abortError = (signal) => { if (signal?.aborted) throw signal.reason || new Error("PHASE3_CYCLE_C_RETIRED"); };
const deferred = () => { let resolve; const promise = new Promise(value => { resolve = value; }); return { promise, resolve }; };

function fitOperation(signal, controller) {
  const local = new AbortController();
  const abort = source => local.abort(source?.reason);
  const listeners = [signal, controller.signal].filter(Boolean).map(source => {
    const listener = () => abort(source);
    if (source.aborted) abort(source);
    else source.addEventListener("abort", listener, { once: true });
    return [source, listener];
  });
  return Object.freeze({ signal: local.signal, dispose() { for (const [source, listener] of listeners) source.removeEventListener("abort", listener); } });
}

export function createContextCapacity({ resolveProjector, runFacts, runFit, ram, payloadPid, helperCwd, readResources = readCapacityResources, checkConfig = assertNativeConfigAbsent } = {}) {
  if (typeof runFacts !== "function" || typeof runFit !== "function" || typeof helperCwd !== "string" || !helperCwd) fail("PHASE3_CYCLE_B_CAPACITY_INVALID");
  const companion = resolveProjector && projectorPlanner(resolveProjector, runFacts);
  let held, heldSettlement;
  let retired = false;
  let cleanupDebt;
  let resourceEpoch = 0;
  let reservationSequence = 0;
  let accelerationReservation;
  let primaryResourceBasis = null;
  let idleCallback;
  let idleQueued = false;
  const controller = new AbortController();
  const pending = new Set();
  const bindings = new WeakMap();
  const tracked = new WeakMap();
  const releasePromises = new WeakMap();
  const primaryUses = new Map();
  const reservations = new Map();
  // Cleanup debt is global to this capacity owner.  Every already-issued
  // primary capability must observe it immediately: its physical tail stays
  // retained in `pending`, but reporting must not wait for an unrelated tail
  // once another valid cleanup capability has made the owner unavailable.
  const latchCleanupDebt = (error) => {
    const debt = error instanceof Error ? error : new Error("MIRA_LOCAL_CLEANUP_PENDING");
    if (!cleanupDebt) cleanupDebt = debt;
    heldSettlement?.resolve(); // Wake admission to report debt, never to claim settlement.
    for (const use of primaryUses.values()) {
      use.debt ||= cleanupDebt;
      use.debtReported.resolve();
    }
    return cleanupDebt;
  };
  const idle = () => !retired && !held && primaryUses.size === 0;
  const notifyIdle = () => {
    if (!idleCallback || idleQueued) return;
    idleQueued = true;
    queueMicrotask(() => { idleQueued = false; if (idle() && idleCallback) idleCallback(); });
  };
  const track = (token, promise) => {
    const set = tracked.get(token); if (!set) fail("PHASE3_CYCLE_C_RETIRED");
    set.add(promise); pending.add(promise);
    promise.finally(() => { set.delete(promise); pending.delete(promise); }).catch(() => {});
    return promise;
  };
  const valid = (token, signal) => { if (retired || cleanupDebt || token !== held || !tracked.has(token)) fail(cleanupDebt ? "MIRA_LOCAL_CLEANUP_PENDING" : "PHASE3_CYCLE_C_RETIRED"); abortError(signal); };
  const acquire = (kind) => {
    if (retired) fail("PHASE3_CYCLE_C_RETIRED");
    if (!["browse", "selection", "recovery", "reconfigure", "auxiliary_transition"].includes(kind)) fail("MIRA_CAPACITY_KIND_INVALID");
    if (cleanupDebt) fail("MIRA_LOCAL_CLEANUP_PENDING");
    if (primaryUses.size && ["selection", "recovery", "reconfigure"].includes(kind)) fail("LOCAL_MODEL_TRANSACTION_BUSY");
    if (held) fail("LOCAL_MODEL_TRANSACTION_BUSY");
    const token = Object.freeze({ kind, nonce: Symbol(kind) }); held = token; heldSettlement = deferred(); tracked.set(token, new Set()); return token;
  };
  const release = (token) => {
    if (token !== held) fail("PHASE3_CYCLE_C_RETIRED");
    return releasePromises.get(token) || (() => {
      const reporting = (async () => {
        while (tracked.get(token)?.size) await Promise.allSettled([...tracked.get(token)]);
        if (cleanupDebt) throw cleanupDebt;
        if (token === held) { bindings.delete(token); tracked.delete(token); held = undefined; const settled = heldSettlement; heldSettlement = undefined; settled.resolve(); notifyIdle(); }
      })();
      releasePromises.set(token, reporting);
      return reporting;
    })();
  };
  const assertConfig = async ({ token, signal } = {}) => {
    valid(token, signal);
    const result = await track(token, Promise.resolve().then(() => checkConfig({ cwd: helperCwd })));
    valid(token, signal);
    const prior = bindings.get(token);
    if (prior && !same(prior, result)) fail("PHASE3_CYCLE_B_EXTERNAL_CONFIG_DRIFT");
    if (!prior) bindings.set(token, result);
    return prior || result;
  };
  const resourceState = () => {
    const records = [...reservations.values()].map(value => ({ owner: value.owner, class: value.class, upperHostBytes: value.upperHostBytes, executionClassDigest: value.executionClassDigest, sequence: value.sequence })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const reservedUpperHostBytes = records.reduce((sum, value) => sum + value.upperHostBytes, 0);
    const pendingAccelerationUpperBytes = accelerationReservation?.upperHostBytes ?? 0;
    // The capacity snapshot is the input to the CP resource calculation.
    // Pending execution memory is therefore both identified separately for
    // diagnostics and included in its total host exclusion before pre-load
    // recheck/native admission; otherwise the reservation would be visible
    // yet inert at the only point it is meant to protect.
    const upperHostBytes = reservedUpperHostBytes + pendingAccelerationUpperBytes;
    const digestInput = {
      reservations: records,
      pendingAcceleration: accelerationReservation ? {
        upperHostBytes: accelerationReservation.upperHostBytes,
        executionClassDigest: accelerationReservation.executionClassDigest,
        sequence: accelerationReservation.sequence,
      } : null,
    };
    return Object.freeze({ epoch: resourceEpoch, reservationDigest: createHash("sha256").update(JSON.stringify(digestInput)).digest("hex"), upperHostBytes, pendingAccelerationUpperBytes });
  };
  const snapshot = async ({ facts, devices, selectedDeviceIds, token, signal, primaryBasis = false }) => {
    valid(token, signal); const config = await assertConfig({ token, signal });
    const resource = resourceState(); const result = await track(token, readResources({ ram, planning: !primaryBasis, facts, devices, selectedDeviceIds, runFacts, payloadPid, signal, config, auxiliaryReservations: resource }));
    // The auxiliary admission basis is the current primary's topology
    // allowance: it is kept/updated only from the coherent
    // current-primary publication/recheck path.  Unrelated browsing
    // snapshots must never overwrite it, or auxiliary admission would be
    // fenced against a candidate that is not the loaded primary.
    if (primaryBasis) primaryResourceBasis = Object.freeze({
      topologyAllowanceBytes: result.budgets?.ram?.topologyAllowance,
    });
    const projector = companion && result.admission.admitted ? await track(token, companion(result, signal)) : null;
    valid(token, signal); return Object.freeze({ ...result, resource, projector });
  };
  const fit = createCapacityFit({ runFit, valid, track, assertConfig, snapshot });
  const withFitOperation = async (method, input = {}) => {
    valid(input.token, input.signal);
    const operation = fitOperation(input.signal, controller);
    try { return await method({ ...input, signal: operation.signal }); }
    finally { operation.dispose(); }
  };
  const qualify = input => withFitOperation(fit.qualifyExact, input);
  const planProfiles = input => withFitOperation(fit.planProfiles, input);
  const recheck = input => fit.recheck(input);
  const acquirePrimaryUse = (signal) => {
    if (retired || cleanupDebt) fail(cleanupDebt ? "MIRA_LOCAL_CLEANUP_PENDING" : "PHASE3_CYCLE_C_RETIRED"); abortError(signal);
    if (held) fail("LOCAL_MODEL_TRANSACTION_BUSY");
    if ([...primaryUses.values()].some((use) => use.debt)) fail("MIRA_LOCAL_CLEANUP_PENDING");
    const local = new AbortController(); const joined = AbortSignal.any([controller.signal, signal, local.signal].filter(Boolean));
    const key = {}, debtReported = deferred(); const use = { key, controller: local, signal: joined, pending: new Set(), draining: false, released: false, debt: null, debtReported, releasePromise: null };
    primaryUses.set(key, use);
    const assertCurrent = () => { if (retired || cleanupDebt || use.debt || primaryUses.get(key) !== use || use.released) fail(cleanupDebt || use.debt ? "MIRA_LOCAL_CLEANUP_PENDING" : "PHASE3_CYCLE_C_RETIRED"); joined.throwIfAborted(); };
    const useTrack = (promise) => {
      // This capability is also the retained parent's cleanup-registration
      // seam.  A caller abort cannot erase that ownership before its physical
      // descendants have joined; ordinary currentness remains strict at every
      // other use site.
      if (retired || cleanupDebt || use.debt || primaryUses.get(key) !== use || use.released || use.draining && use.pending.size === 0) fail(cleanupDebt || use.debt ? "MIRA_LOCAL_CLEANUP_PENDING" : "PHASE3_CYCLE_C_RETIRED");
      const trackedPromise = Promise.resolve(promise); use.pending.add(trackedPromise); pending.add(trackedPromise);
      trackedPromise.finally(() => { use.pending.delete(trackedPromise); pending.delete(trackedPromise); }).catch(() => {});
      return trackedPromise;
    };
    const drain = async () => {
      use.draining = true;
      while (use.pending.size) await Promise.allSettled([...use.pending]);
      if (use.debt) throw use.debt;
    };
    const report = async () => {
      if (cleanupDebt || use.debt) throw cleanupDebt || use.debt;
      const physical = drain();
      physical.catch(() => {});
      await Promise.race([physical, use.debtReported.promise]);
      if (cleanupDebt || use.debt) throw cleanupDebt || use.debt;
      await physical;
      // A debt notification may be delivered by a cleanup continuation in
      // the microtask immediately following the physical drain.
      await Promise.resolve();
      if (cleanupDebt || use.debt) throw cleanupDebt || use.debt;
      if (primaryUses.get(key) === use) {
        primaryUses.delete(key);
        use.released = true;
        notifyIdle();
      }
    };
    use.releaseAfterSettlement = () => use.releasePromise ||= report();
    return Object.freeze({ signal: joined, assertCurrent, track: useTrack, markCleanupDebt(error) {
      const debt = latchCleanupDebt(error);
      use.debt ||= debt;
      use.debtReported.resolve();
      return debt;
    }, releaseAfterSettlement: use.releaseAfterSettlement });
  };
  // Auxiliary startup briefly holds the same capacity boundary as primary use.
  // Wait for its actual release, not a timer/retry or an early lease. Selection
  // and reconfiguration still fail closed; capture the target afterwards.
  const waitForPrimaryUse = (signal) => {
    const joined = AbortSignal.any([controller.signal, signal].filter(Boolean));
    const work = (async () => {
      while (held?.kind === "auxiliary_transition") {
        if (retired || cleanupDebt) fail(cleanupDebt ? "MIRA_LOCAL_CLEANUP_PENDING" : "PHASE3_CYCLE_C_RETIRED");
        joined.throwIfAborted();
        const settled = heldSettlement.promise;
        await new Promise((resolve, reject) => {
          const abort = () => { joined.removeEventListener("abort", abort); reject(joined.reason); };
          joined.addEventListener("abort", abort, { once: true });
          settled.then(() => { joined.removeEventListener("abort", abort); resolve(); });
          if (joined.aborted) abort();
        });
      }
      return acquirePrimaryUse(joined);
    })();
    pending.add(work);
    work.finally(() => pending.delete(work)).catch(() => {});
    return work;
  };
  const reserveAuxiliary = ({ transition, owner, class: kind, upperHostBytes, executionClassDigest } = {}) => {
    if (retired || cleanupDebt || !transition || transition !== held || transition.kind !== "auxiliary_transition" || typeof owner !== "string" || !owner || !["embedding", "image", "asr", "audio-conversion"].includes(kind) || !Number.isSafeInteger(upperHostBytes) || upperHostBytes < 0 || !/^[a-f0-9]{64}$/.test(executionClassDigest)) fail("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
    if (resourceEpoch === Number.MAX_SAFE_INTEGER) fail("MIRA_AUXILIARY_RESOURCE_EXHAUSTED");
    if (reservationSequence === Number.MAX_SAFE_INTEGER) fail("MIRA_AUXILIARY_RESOURCE_EXHAUSTED");
    const key = {}; const lease = Object.freeze({ key, owner, class: kind, upperHostBytes, executionClassDigest, sequence: ++reservationSequence, epoch: ++resourceEpoch }); reservations.set(key, lease); return lease;
  };
  const reserveAcceleration = ({ token, upperHostBytes, executionClassDigest } = {}) => {
    if (retired || cleanupDebt || token !== held || !tracked.has(token) || !["selection", "reconfigure"].includes(token.kind) || accelerationReservation || !Number.isSafeInteger(upperHostBytes) || upperHostBytes < 1 || !/^[a-f0-9]{64}$/.test(executionClassDigest)) fail("MIRA_ACCELERATION_RESOURCE_UNAVAILABLE");
    if (resourceEpoch === Number.MAX_SAFE_INTEGER || reservationSequence === Number.MAX_SAFE_INTEGER) fail("MIRA_AUXILIARY_RESOURCE_EXHAUSTED");
    const lease = Object.freeze({ token, upperHostBytes, executionClassDigest, sequence: ++reservationSequence, epoch: ++resourceEpoch });
    accelerationReservation = lease;
    return lease;
  };
  const releaseAcceleration = (lease) => {
    if (accelerationReservation !== lease) fail("MIRA_ACCELERATION_RESOURCE_UNAVAILABLE");
    if (resourceEpoch === Number.MAX_SAFE_INTEGER) fail("MIRA_AUXILIARY_RESOURCE_EXHAUSTED");
    accelerationReservation = undefined;
    resourceEpoch += 1;
  };
  const observeAuxiliary = (lease, measurement = {}) => ram
    ? ram(controller.signal).then(host => checkAuxiliary(lease, measurement, host))
    : checkAuxiliary(lease, measurement);
  const checkAuxiliary = (lease, { ownedRssBytes, ownedPeakBytes, freeRamBytes }, host) => {
    const state = resourceState();

    const topologyAllowanceBytes = primaryResourceBasis?.topologyAllowanceBytes ?? 0;
    const otherReservations = state.upperHostBytes - (lease?.upperHostBytes ?? 0);
    // The owned high-water mark is fenced against the same admitted envelope
    // as the current RSS: a child that peaked above its bound and fell back
    // below it before the sample is checked is still a violating
    // observation.  An observer that reports only the current sample floors
    // the peak at that sample — the HWM is never below the current RSS.
    const peak = ownedPeakBytes ?? ownedRssBytes;
    const memory = auxiliaryMemory(freeRamBytes, totalmem(), host);
    const budget = availableAuxiliaryBytes({...memory, topologyAllowanceBytes, outstandingUpperBytes:otherReservations});
    if (retired || reservations.get(lease?.key) !== lease || !Number.isSafeInteger(ownedRssBytes) || ownedRssBytes < 0 ||
        !Number.isSafeInteger(peak) || peak < 0 || !Number.isSafeInteger(topologyAllowanceBytes) || topologyAllowanceBytes < 0 ||
        ownedRssBytes > lease.upperHostBytes || peak > lease.upperHostBytes || !Number.isSafeInteger(budget))
      fail("MIRA_AUXILIARY_RESOURCE_PRESSURE");
    if (budget < 0) throw Object.assign(new Error("MIRA_AUXILIARY_RESOURCE_PRESSURE"), { lowHeadroom: true });
    return Object.freeze({ epoch: lease.epoch, ownedRssBytes, ownedPeakBytes, freeRamBytes });
  };
  const releaseAuxiliary = async (lease, settlement) => {
    if (reservations.get(lease?.key) !== lease) fail("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
    if (!(settlement instanceof Promise)) fail("MIRA_AUXILIARY_RESOURCE_SETTLEMENT_REQUIRED");
    await settlement;
    // Debt may arrive after the facade starts this awaited release.  The
    // single reservation owner must fence the final removal itself.
    if (cleanupDebt) throw cleanupDebt;
    if (reservations.get(lease.key) === lease) { if (resourceEpoch === Number.MAX_SAFE_INTEGER) fail("MIRA_AUXILIARY_RESOURCE_EXHAUSTED"); reservations.delete(lease.key); resourceEpoch += 1; }
  };
  const readAuxiliaryAdmission = ({ transition, signal } = {}) => {
    valid(transition, signal);
    if (transition.kind !== "auxiliary_transition") fail("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
    return ram ? track(transition, ram(signal)).then(host => admissionSnapshot(transition,signal,host))
      : admissionSnapshot(transition,signal);
  };
  function admissionSnapshot(transition,signal,host) {
    valid(transition, signal);
    const state = resourceState(), memory = auxiliaryMemory(freemem(),totalmem(),host);
    const topologyAllowanceBytes = primaryResourceBasis?.topologyAllowanceBytes ?? 0;
    if (!Number.isSafeInteger(topologyAllowanceBytes) || topologyAllowanceBytes < 0) fail("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
    return Object.freeze({ epoch: state.epoch, reservationDigest: state.reservationDigest, ...memory, topologyAllowanceBytes, outstandingUpperBytes: state.upperHostBytes, pendingAccelerationUpperBytes: state.pendingAccelerationUpperBytes });
  };
  // CAPACITY_BINDING C2: the auxiliary specialist decoder fit on this same
  // captured capacity instance.  It owns only the current-facts check, the
  // captured budget arithmetic and the delegated helper call; it neither
  // consumes/releases the caller's transition, reserves memory, starts a
  // child, publishes a qualification, nor mutates the primary selection.
  const prepareAuxiliaryDecoder = ({ transition, modelArtifact, minimumContext, maximumContext, signal } = {}) => {
    valid(transition, signal);
    if (transition.kind !== "auxiliary_transition" || !modelArtifact || typeof modelArtifact.path !== "string" || !modelArtifact.path || !Number.isSafeInteger(modelArtifact.bytes) || modelArtifact.bytes < 1 || !Number.isSafeInteger(minimumContext) || minimumContext < 1 || !Number.isSafeInteger(maximumContext) || maximumContext < minimumContext) fail("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
    const operation = fitOperation(signal, controller);
    return (async () => {
      try {
        const facts = await track(transition, inspectCycleAModel(modelArtifact.path, { runFacts, signal: operation.signal }));
        valid(transition, operation.signal);
        if (facts.fileBytes !== modelArtifact.bytes) fail("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
        const admission = await readAuxiliaryAdmission({ transition, signal: operation.signal });
        valid(transition, operation.signal);
        // A excludes the host reserve, the captured topology allowance and
        // the complete outstanding host exclusion (pending acceleration is
        // already inside it).  Safe nonnegative arithmetic only.
        const available = availableAuxiliaryBytes(admission);
        if (!Number.isSafeInteger(available) || available < 0) fail("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
        const provisionalCap = Math.floor(available / (2 * 1048576)) * 1048576;
        const coreBudget = Math.floor(provisionalCap / 2);
        if (provisionalCap < 1 || coreBudget < 1) fail("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
        const result = await fit.prepareDecoder({ facts, totalRamBytes: admission.totalRamBytes, hostBudget: coreBudget, minimumContext, maximumContext, token: transition, signal: operation.signal });
        valid(transition, operation.signal);
        // The admitted model must still be the same physical file after the
        // helper tail has joined.
        await track(transition, assertCycleAModelFactsCurrent(facts));
        valid(transition, operation.signal);
        return Object.freeze({ context: result.context, coreEstimateBytes: result.coreEstimateBytes });
      } finally { operation.dispose(); }
    })();
  };
  const markCleanupDebt = (request, error) => {
    if (!exact(request, ["auxiliaryLease", "token"])) fail("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
    const { token, auxiliaryLease } = request;
    if ((!token && !auxiliaryLease) || (token && (token !== held || !tracked.has(token))) || (auxiliaryLease && reservations.get(auxiliaryLease.key) !== auxiliaryLease)) fail("MIRA_AUXILIARY_RESOURCE_UNAVAILABLE");
    return latchCleanupDebt(error);
  };
  const assertPlanningIdle = (token, signal) => { valid(token, signal); if (primaryUses.size) fail("LOCAL_MODEL_TRANSACTION_BUSY"); };
  // Restore compares installed RAM where the primary model runs, not
  // the supervisor's potentially smaller VM. Auxiliary processes stay local.
  const primaryTotalRam = async () => {
    if (!ram) return totalmem();
    const {totalBytes} = await ram(controller.signal);
    if (!Number.isSafeInteger(totalBytes) || totalBytes < 1) throw new Error("PHASE3_CYCLE_B_CAPACITY_INVALID");
    return totalBytes;
  };
  // The optional accelerated reload must not displace a working baseline
  // when a shared pool cannot absorb another native warm-up. The normal
  // qualification and live reserve checks still apply after admission.
  const checkReload = async (token, extra, signal) => {
    valid(token, signal);
    if (!ram || !extra) return;
    const live = await track(token, ram(signal));
    valid(token, signal);
    if (!live.sharedStartupBytes) return;
    const required = reserveFor(live.totalBytes) + resourceState().upperHostBytes + live.sharedStartupBytes + extra;
    if (!(live.freeBytes > required)) fail("MIRA_ACCELERATION_RESOURCE_UNAVAILABLE");
  };
  return Object.freeze({ checkReload, primaryTotalRam, assertPlanningIdle, acquire, release, acquirePrimaryUse, waitForPrimaryUse, assertConfig, planProfiles, qualifyExact: qualify, recheck, prepareAuxiliaryDecoder, reserveAuxiliary, observeAuxiliary, releaseAuxiliary, reserveAcceleration, releaseAcceleration, resourceState, readAuxiliaryAdmission, markCleanupDebt, isIdle: idle, isReconfiguring: () => held?.kind === "reconfigure",
    clearPrimaryResourceBasis(token) { valid(token); primaryResourceBasis = null; },
    bindIdle(callback) { if (typeof callback !== "function" || idleCallback) fail("MIRA_ACCELERATION_IDLE_BINDING_INVALID"); idleCallback = callback; notifyIdle(); let live = true; return () => { if (live && idleCallback === callback) idleCallback = undefined; live = false; }; },
    beginRetire() { retired = true; controller.abort(); for (const use of primaryUses.values()) use.controller.abort(); }, async quiesce() {
      // Retirement owns the reporting joins: an unrequested primary release
      // is not evidence that its physical readers were ever drained.
      retired = true;
      controller.abort();
      const releases = [...primaryUses.values()].map((use) => {
        use.controller.abort();
        return use.releaseAfterSettlement();
      });
      if (held) releases.push(release(held));
      const settled = await Promise.allSettled([...pending, ...releases]);
      // A retained fit aborted by this owner's retirement has been physically
      // joined above; it is cancellation, not cleanup debt.  Other failures
      // still make quiescence fail so an operation error is never hidden.
      const rejected = settled.find(result => result.status === "rejected" &&
        result.reason !== controller.signal.reason && result.reason?.name !== "AbortError");
      if (rejected) throw rejected.reason;
      if (cleanupDebt) throw cleanupDebt;
      if (reservations.size || accelerationReservation) throw new Error("MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT");
    } });
}
