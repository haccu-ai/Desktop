import { availableAuxiliaryBytes, encoderAllowance } from "./auxiliary-memory.mjs";
import { matchesExecutionTarget, executionClassKeys } from "../../shims/execution-target.mjs";
import { createHash } from "node:crypto";

const fail = (code = "MIRA_AUXILIARY_RESOURCE_UNAVAILABLE") => { throw Object.assign(new Error(code), { code }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join(",") === [...keys].sort().join(",");
const integer = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const deeplyFrozen = (value, seen = new Set()) => {
  if (!value || typeof value !== "object") return true;
  if (seen.has(value)) return true;
  if (!Object.isFrozen(value)) return false;
  seen.add(value);
  return Reflect.ownKeys(value).every(key => deeplyFrozen(value[key], seen));
};
const embeddingExpected = value => deeplyFrozen(value) && exact(value, ["artifactIds", "argvBasis", "class", "executionClass", "inputEnvelope", "modelDigests", "projectorDigest"]) &&
  value.class === "embedding" && value.projectorDigest === null &&
  exact(value.artifactIds, ["llama"]) && digest(value.artifactIds.llama) &&
  exact(value.modelDigests, ["embedding-model"]) && digest(value.modelDigests["embedding-model"]) &&
  Array.isArray(value.argvBasis) && value.argvBasis.every(item => typeof item === "string") &&
  exact(value.executionClass, executionClassKeys) &&
  matchesExecutionTarget(value.executionClass) && value.executionClass.backend === "llama-cpu" &&
  digest(value.executionClass.argvTemplateDigest) && value.executionClass.capacityRule === "qualified-whole-child-v1" &&
  Number.isSafeInteger(value.executionClass.minimumContext) && value.executionClass.minimumContext > 0 &&
  value.executionClass.maximumContext === value.executionClass.minimumContext &&
  exact(value.inputEnvelope, ["dimension", "maxBatchItems", "nativeContext"]) && value.inputEnvelope.maxBatchItems === 16 &&
  value.inputEnvelope.dimension === 384 && value.inputEnvelope.nativeContext === value.executionClass.minimumContext;
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : value && typeof value === "object" ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}` : JSON.stringify(value);
const deferred = () => {
  let resolve;
  const promise = new Promise(value => { resolve = value; });
  // The retained owner may report debt before quiesce obtains this request;
  // retain the rejection for that join without turning it into an ambient
  // unhandled rejection.
  promise.catch(() => {});
  return Object.freeze({ promise, resolve });
};

// A typed facade for the existing capacity owner. It owns lease identity and
// reader joins, but never a child/PID/cache/parser registry of its own.
export function createAuxiliaryResourceBinding({ capacity, assertIncarnation = () => {}, readImagePlacement, llamaArtifactId = null } = {}) {
  // CAPACITY_BINDING C2: the new optional constructor capture does not
  // change old methods or old-caller validation — prepareDecoder alone
  // rejects a missing delegate or capture, so the shared-capacity
  // compatibility witnesses keep their existing controlled lower seams.
  const methods = ["acquire", "release", "reserveAuxiliary", "observeAuxiliary", "releaseAuxiliary", "resourceState", "readAuxiliaryAdmission", "markCleanupDebt"];
  if (llamaArtifactId !== null && (typeof llamaArtifactId !== "string" || !/^[a-f0-9]{64}$/.test(llamaArtifactId))) {
    // the captured actual llama artifact ID is optional for old callers.
    throw fail("MIRA_AUXILIARY_DECODER_CAPTURE_INVALID");
  }
  if (!capacity || methods.some(key => typeof capacity[key] !== "function") || typeof assertIncarnation !== "function") {
    throw fail("MIRA_AUXILIARY_RESOURCE_INVALID");
  }
  let retiring = false;
  let retainedDebt = null;
  const debtNotice = deferred();
  let parser = null;
  const qualifications = new WeakSet();
  const runtimeBudgets = new WeakSet();
  const leases = new Map();
  const transitions = new WeakMap();

  function admitted(lease, signal) {
    if (retiring || retainedDebt || lease?.debt || !lease || leases.get(lease.token) !== lease) throw fail();
    signal?.throwIfAborted();
    assertIncarnation();
  }
  function cleanupCurrent(lease) {
    if (!lease || leases.get(lease.token) !== lease) throw fail();
  }
  function retainCleanupFailure(lease, error) {
    try {
      return api.markCleanupDebt({ transition: null, reservation: lease.publicLease }, error);
    } catch (notification) {
      // Neither a lower cleanup failure nor its notification failure may be
      // lost.  This fallback retains evidence locally; it does not fabricate
      // a successful lower notification or release the physical reservation.
      const combined = new AggregateError([error, notification], error.message);
      retainedDebt ||= combined;
      lease.debt ||= retainedDebt;
      debtNotice.resolve();
      return retainedDebt;
    }
  }
  function drain(lease, settlement) {
    if (lease.releasePromise) return lease.releasePromise;
    if (!(settlement instanceof Promise)) throw fail("MIRA_AUXILIARY_RESOURCE_SETTLEMENT_REQUIRED");
    lease.releasing = true;
    // The physical continuation always joins the actual lower tail AND all
    // retained readers.  A rejected tail cannot skip still-running readers.
    // Reporting below may fail earlier, but never owns or replaces this join.
    lease.physical = (async () => {
      try { await settlement; }
      catch (error) { retainCleanupFailure(lease, error); }
      while (lease.readers.size) await Promise.allSettled([...lease.readers]);
      if (retainedDebt || lease.debt) throw retainedDebt || lease.debt;
    })();
    const release = (async () => {
      try {
        await lease.physical;
        cleanupCurrent(lease);
        if (retainedDebt || lease.debt) throw retainedDebt || lease.debt;
        await capacity.releaseAuxiliary(lease.capacityLease, lease.physical);
        leases.delete(lease.token);
      } catch (error) {
        throw retainCleanupFailure(lease, error);
      }
    })();
    // Keep the completion continuation reachable even if debt wins reporting.
    lease.completion = release;
    release.catch(() => {});
    lease.releasePromise = (async () => {
      await Promise.race([release, debtNotice.promise]);
      if (retainedDebt || lease.debt) throw retainedDebt || lease.debt;
      await release;
    })();
    lease.releasePromise.catch(() => {});
    return lease.releasePromise;
  }
  async function releaseTransition(transition) {
    if (!transition || transitions.get(transition) !== transition) throw fail();
    await capacity.release(transition.token);
    transitions.delete(transition);
  }
  const api = {
    acquireTransition({ class: kind, expectedEpoch } = {}, signal) {
      if (retiring || retainedDebt || !["embedding", "image", "asr", "audio-conversion"].includes(kind) || expectedEpoch !== capacity.resourceState().epoch) throw fail();
      signal?.throwIfAborted();
      assertIncarnation();
      const transition = Object.freeze({ owner: api, class: kind, epoch: capacity.resourceState().epoch, token: capacity.acquire("auxiliary_transition") });
      transitions.set(transition, transition);
      return transition;
    },
    releaseTransition,
    // A live resource allowance, never an offline qualification or predicted
    // footprint. Reuse the capacity owner's existing host-headroom quantum;
    // admission still leaves that separate headroom free. The ordinary
    // owner guard observes the real child and retires it if this allowance
    // is exceeded. Only this facade can mint a runtime-budget request.
    async reserveRuntime({ transition, owner, class: kind, executionClassDigest } = {}, signal) {
      if (retiring || retainedDebt || !transition || transitions.get(transition) !== transition || transition.class !== kind || transition.epoch !== capacity.resourceState().epoch) throw fail();
      signal?.throwIfAborted(); assertIncarnation();
      const sample = capacity.readAuxiliaryAdmission({ transition: transition.token, signal });
      const admission = sample instanceof Promise ? await sample : sample;
      const request = { transition, owner, class: kind, executionClassDigest,
        upperHostBytes: admission.runtimeAllowanceBytes ?? admission.hostReserveBytes, retainTransition: true };
      runtimeBudgets.add(request);
      return api.reserve(request, signal);
    },
    async reserve(request = {}, signal) {
      if (retiring || retainedDebt) throw fail();
      let { transition, owner, class: kind, upperHostBytes, executionClassDigest, qualification, expected } = request;
      // Only reserveRuntime can originate an unqualified encoder budget.
      const embedding = owner === "embedding" && kind === "embedding";
      // CAPACITY_BINDING C4: the explicit caller-retained transition mode for
      // prepared decoder/conversion admissions.  Omission/false keeps the
      // established reserve-and-release convention for unchanged callers.
      const retained = embedding || request.retainTransition === true;
      if (!transition || transitions.get(transition) !== transition || transition.class !== kind || transition.epoch !== capacity.resourceState().epoch || typeof owner !== "string" || !owner) throw fail();
      if (embedding && !runtimeBudgets.has(request)) {
        if (Object.hasOwn(request, "upperHostBytes") || Object.hasOwn(request, "executionClassDigest") || !qualification || !qualifications.has(qualification) || !embeddingExpected(expected) || parser?.match(qualification, expected) !== true) throw fail();
        upperHostBytes = parser.currentUpperBytes(qualification, 0);
        executionClassDigest = createHash("sha256").update(canonical(expected.executionClass)).digest("hex");
        if (!Number.isSafeInteger(upperHostBytes) || upperHostBytes < 1) throw fail();
      } else if (!integer(upperHostBytes) || typeof executionClassDigest !== "string" || !/^[a-f0-9]{64}$/.test(executionClassDigest)) throw fail();
      signal?.throwIfAborted();
      assertIncarnation();
      let capacityLease;
      try {
        const sample = capacity.readAuxiliaryAdmission({ transition: transition.token, signal });
        const admission = sample instanceof Promise ? await sample : sample;
        if (sample instanceof Promise) {
          signal?.throwIfAborted(); assertIncarnation();
          if (retiring || retainedDebt || transitions.get(transition) !== transition || transition.epoch !== capacity.resourceState().epoch) throw fail();
        }
        // outstandingUpperBytes is the capacity snapshot's complete host
        // exclusion, including any separately reported pending acceleration
        // reservation.  Subtract it once; the separate field is evidence,
        // not a second resource charge.
        const available = availableAuxiliaryBytes(admission);
        if (embedding && runtimeBudgets.has(request) && admission.runtimeAllowanceBytes == null)
          upperHostBytes = encoderAllowance(upperHostBytes, available);
        if (!Number.isSafeInteger(available)) throw fail();
        if (available < upperHostBytes) {
          // A bounded guest can have room while the host still has idle GPU
          // pages wired. Let the indexer's existing cancellable admission
          // backoff resample after unwind. Never retry an admitted operation.
          if (embedding && runtimeBudgets.has(request) && admission.runtimeAllowanceBytes === upperHostBytes &&
              Number.isSafeInteger(admission.guestBudgetBytes) &&
              admission.guestBudgetBytes - admission.outstandingUpperBytes >= upperHostBytes &&
              admission.totalRamBytes - admission.hostReserveBytes - admission.topologyAllowanceBytes >= upperHostBytes)
            throw fail("MIRA_AUXILIARY_RESOURCE_BUSY");
          throw fail();
        }
        capacityLease = capacity.reserveAuxiliary({ transition: transition.token, owner, class: kind, upperHostBytes, executionClassDigest });
      } catch (error) {
        // Embedding already owns this transition before reserve and keeps it
        // through startup.  Its one outer unwind also owns failed admission;
        // releasing here would leave that caller holding a stale capability.
        // Other classes retain their established reserve-and-unwind contract.
        if (embedding || request.retainTransition === true) throw error;
        try {
          await releaseTransition(transition);
        } catch (releaseError) {
          let cleanup = releaseError;
          try { api.markCleanupDebt({ transition, reservation: null }, releaseError); }
          catch (notification) {
            cleanup = new AggregateError([releaseError, notification], releaseError.message);
            retainedDebt ||= cleanup;
            debtNotice.resolve();
          }
          throw new AggregateError([error, cleanup], error.message);
        }
        throw error;
      }
      const token = {};
      const releaseRequest = deferred();
      const lease = { token, capacityLease, owner, class: kind, upperHostBytes, executionClassDigest, epoch: capacityLease.epoch, readers: new Set(), readerFailure: null, debt: null, releasing: false, releasePromise: null, physical: null, completion: null, releaseRequest };
      leases.set(token, lease);
      // C04 keeps an embedding transition in its own attempt until its
      // post-health/currentness checks.  Other auxiliary owners retain the
      // established reserve-and-release behaviour.
      // CAPACITY_BINDING C4 extends the caller-owned transition to prepared
      // decoder/conversion admissions: reserve neither consumes nor releases
      // it on success or failure.
      if (!retained) {
        try { await releaseTransition(transition); }
        catch (error) { leases.delete(token); throw error; }
      }
      const publicLease = Object.freeze({
        token,
        owner,
        class: kind,
        upperHostBytes,
        executionClassDigest,
        epoch: lease.epoch,
        assertCurrent() { admitted(lease); },
        track(promise) {
          admitted(lease);
          if (lease.releasing) throw fail("MIRA_AUXILIARY_RESOURCE_RELEASING");
          const tracked = Promise.resolve(promise);
          lease.readers.add(tracked);
          tracked.then(undefined, error => {
            lease.readerFailure ||= error;
            retainCleanupFailure(lease, lease.readerFailure);
          }).catch(() => {});
          tracked.finally(() => lease.readers.delete(tracked)).catch(() => {});
          return tracked;
        },
      });
      lease.publicLease = publicLease;
      return publicLease;
    },
    observe(lease, { ownedRssBytes, ownedPeakBytes, freeRamBytes } = {}) {
      const state = leases.get(lease?.token);
      admitted(state);
      return capacity.observeAuxiliary(state.capacityLease, { ownedRssBytes, ownedPeakBytes, freeRamBytes });
    },
    releaseAfterSettlement(lease, settlement) {
      const state = leases.get(lease?.token);
      cleanupCurrent(state);
      const release = drain(state, settlement);
      state.releaseRequest.resolve();
      return release;
    },
    markCleanupDebt(request, error) {
      if (!exact(request, ["reservation", "transition"])) throw fail();
      const { transition, reservation } = request;
      if ((!transition && !reservation) || (transition && transitions.get(transition) !== transition) || (reservation && leases.get(reservation.token)?.publicLease !== reservation)) throw fail();
      const state = reservation ? leases.get(reservation.token) : undefined;
      const token = transition?.token ?? null;
      const auxiliaryLease = state?.capacityLease ?? null;
      const debt = capacity.markCleanupDebt({ token, auxiliaryLease }, error);
      retainedDebt ||= debt;
      if (state) state.debt ||= retainedDebt;
      debtNotice.resolve();
      return debt;
    },
    bindQualification(value) {
      if (parser || !exact(value, ["parse", "evaluate", "match", "currentUpperBytes"]) || Object.values(value).some(fn => typeof fn !== "function")) throw fail("MIRA_AUXILIARY_QUALIFICATION_BINDING_INVALID");
      parser = value;
      return value;
    },
    parseQualification(bytes) {
      if (!parser) throw fail("MIRA_AUXILIARY_QUALIFICATION_UNBOUND");
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > 1024 * 1024) throw fail("MIRA_AUXILIARY_QUALIFICATION_INVALID");
      const record = parser.parse(bytes);
      if (!record || typeof record !== "object" || !deeplyFrozen(record)) throw fail("MIRA_AUXILIARY_QUALIFICATION_INVALID");
      qualifications.add(record);
      return record;
    },
    imagePlacement(transition, signal) {
      if (retiring || retainedDebt || transitions.get(transition) !== transition || transition.class !== "image") throw fail();
      return readImagePlacement?.(signal) ?? null;
    },
    readEpoch() { return capacity.resourceState().epoch; },
    // Runtime specialists use the supported native fit helper plus a live
    // resource allowance, not a synthetic "qualified" certificate. The
    // context is bounded for the one specialist effect; primary context
    // policy and offline evidence remain separate concerns.
    async prepareRuntimeDecoder({ transition, modelArtifact, projectorArtifact } = {}, signal) {
      if (retiring || retainedDebt || !transition || transitions.get(transition) !== transition || !["image", "asr"].includes(transition.class) || transition.epoch !== capacity.resourceState().epoch || llamaArtifactId === null) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      for (const artifact of [modelArtifact, projectorArtifact]) {
        if (!artifact || typeof artifact.path !== "string" || !artifact.path.startsWith("/") || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 1 || !digest(artifact.sha256)) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      }
      signal?.throwIfAborted(); assertIncarnation();
      const result = await capacity.prepareAuxiliaryDecoder({ transition: transition.token, modelArtifact, minimumContext: 8192, maximumContext: 8192, signal });
      if (retiring || retainedDebt || transition.epoch !== capacity.resourceState().epoch) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      signal?.throwIfAborted(); assertIncarnation();
      if (!Number.isSafeInteger(result?.context) || result.context < 8192 || result.context > 8192 || !Number.isSafeInteger(result.coreEstimateBytes) || result.coreEstimateBytes < 1) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      const sample = capacity.readAuxiliaryAdmission({ transition: transition.token, signal });
      const admission = sample instanceof Promise ? await sample : sample;
      const upperHostBytes = result.coreEstimateBytes + (admission.runtimeAllowanceBytes ?? admission.hostReserveBytes);
      if (!Number.isSafeInteger(upperHostBytes) || upperHostBytes < 1) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      return Object.freeze({ ...result, upperHostBytes, executionClassDigest: createHash("sha256").update(canonical({ mode: "live-native-fit", llamaArtifactId, class: transition.class, model: modelArtifact.sha256, projector: projectorArtifact.sha256, context: result.context })).digest("hex") });
    },
    // CAPACITY_BINDING C2: the public specialist decoder fit seam.  It
    // accepts only image/asr with the caller's actual same-owner transition,
    // the current epoch and a parsed immutable qualified record from this
    // facade's own parser; it compares the qualification llama identity to
    // the captured actual artifact ID (never a value copied from the record),
    // verifies the admitted model/projector facts against the record digests,
    // and delegates to the capacity owner on the same captured instance.
    async prepareDecoder({ transition, modelArtifact, projectorArtifact, qualification } = {}, signal) {
      if (retiring || retainedDebt) throw fail();
      if (typeof capacity.prepareAuxiliaryDecoder !== "function") throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      if (llamaArtifactId === null) throw fail("MIRA_AUXILIARY_DECODER_CAPTURE_MISSING");
      if (!transition || transitions.get(transition) !== transition || !(["image", "asr"].includes(transition.class)) || transition.epoch !== capacity.resourceState().epoch) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      if (!qualification || !qualifications.has(qualification) || qualification.status !== "qualified" || qualification.class !== transition.class || qualification.executionClass?.backend !== "llama-cpu") throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      if (qualification.artifactIds?.llama !== llamaArtifactId) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      const modelKey = transition.class === "image" ? "image-model" : "asr-model";
      const admittedFacts = (value, wantSha) => value && typeof value.path === "string" && value.path && !value.path.includes("\0") && Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.sha256 === wantSha;
      if (!admittedFacts(modelArtifact, qualification.modelDigests[modelKey])) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      if (!admittedFacts(projectorArtifact, qualification.projectorDigest)) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      const { minimumContext, maximumContext } = qualification.executionClass;
      if (!Number.isSafeInteger(minimumContext) || minimumContext < 1 || !Number.isSafeInteger(maximumContext) || maximumContext < minimumContext) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      signal?.throwIfAborted();
      assertIncarnation();
      const result = await capacity.prepareAuxiliaryDecoder({ transition: transition.token, modelArtifact, minimumContext, maximumContext, signal });
      // Re-check caller/retirement and transition currentness around the
      // awaited helper tail; the result must be from the still-current
      // admitted transition and record.
      if (retiring || retainedDebt) throw fail();
      if (!transition || transitions.get(transition) !== transition || transition.epoch !== capacity.resourceState().epoch) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      if (!result || !Number.isSafeInteger(result.context) || result.context < 1 || !Number.isSafeInteger(result.coreEstimateBytes) || result.coreEstimateBytes < 1) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      const upperHostBytes = parser?.currentUpperBytes(qualification, result.coreEstimateBytes);
      if (!Number.isSafeInteger(upperHostBytes) || upperHostBytes < 1) throw fail("MIRA_AUXILIARY_DECODER_INVALID");
      return Object.freeze({
        context: result.context,
        coreEstimateBytes: result.coreEstimateBytes,
        upperHostBytes,
        executionClassDigest: createHash("sha256").update(canonical(qualification.executionClass)).digest("hex"),
      });
    },
    beginRetire() { retiring = true; },
    async quiesce() {
      // Wait for the owner's real release request, then its retained physical
      // completion, not the reporting Promise which may already reject.
      const results = await Promise.allSettled([...leases.values()].map(async lease => {
        await lease.releaseRequest.promise;
        await lease.completion;
      }));
      if (retainedDebt) throw retainedDebt;
      const rejected = results.find(result => result.status === "rejected");
      if (rejected) throw rejected.reason;
    },
  };
  return Object.freeze(api);
}
