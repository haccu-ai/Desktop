import { lstat, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { accelerationTargetKey, parseAccelerationPreferences, roleStateBytes } from "./preference-state.mjs";

import { matchQualification } from "./qualification-record.mjs";
import { createAccelerationStore } from "./preference-store.mjs";

const fail = (code = "MIRAGE_UNAVAILABLE") => { throw new Error(code); };
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const automatic = Object.freeze({ enabled: true, mechanism: "ngram-simple", parameters: null });
const disabled = Object.freeze({ enabled: false, mechanism: "none", parameters: null });
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const unavailableQualification = () => fail("MIRA_ACCELERATION_UNAVAILABLE");

function desired(value) {
  try { return parseAccelerationPreferences(Buffer.from(JSON.stringify({ v: 2, records: [{ targetKey: "0".repeat(64), revision: 0, desired: value, lastDisposition: null }] }))).records[0].desired; }
  catch { fail("MIRAGE_REQUEST_INVALID"); }
}
function virtual(targetKey) { return Object.freeze({ targetKey, revision: 0, desired: automatic, lastDisposition: null }); }
function nextRecord(prior, nextDesired, lastDisposition) {
  if (prior.revision === Number.MAX_SAFE_INTEGER) fail("MIRAGE_REVISION_EXHAUSTED");
  return Object.freeze({ targetKey: prior.targetKey, revision: prior.revision + 1, desired: nextDesired, lastDisposition });
}
function disposition(status, reason = null, qualificationId = null, failedRevision = null) {
  return Object.freeze({ status, reason, qualificationId, failedRevision });
}

// MIRAGE owns only desired state. Every applied native change is delegated to
// the one local-runtime transaction capability; no local file/router is opened
// from this owner.
export function createAccelerationOwner({ dataRoot, assertIncarnation, retirementSignal, localRuntime, qualificationRoot, bindExecutionQualification, readExecutionBasis, write = atomicReplaceFile, fsOps = { mkdir, readFile } } = {}) {
  // F-02: the frozen local-runtime public execution-config facet is a
  // required constructor dependency, validated before any store, write or
  // transaction (MIRAGE_UNAVAILABLE on a missing/incomplete facet).
  const executionConfig = localRuntime?.executionConfig;
  if (typeof dataRoot !== "string" || !dataRoot || typeof assertIncarnation !== "function" || !localRuntime || typeof localRuntime.captureAccelerationState !== "function" || typeof localRuntime.applyExecutionIntent !== "function" || typeof localRuntime.bindAccelerationIdle !== "function" || typeof qualificationRoot !== "string" || typeof bindExecutionQualification !== "function" || typeof readExecutionBasis !== "function" || !executionConfig || !Object.isFrozen(executionConfig) || Object.keys(executionConfig).sort().join(",") !== "automatic,digest,normalize" || typeof executionConfig.automatic !== "function" || typeof executionConfig.normalize !== "function" || typeof executionConfig.digest !== "function") fail();
  const path = join(dataRoot, "mirage", "acceleration.json");
  const fileOps = { lstat, ...fsOps };
  const store = createAccelerationStore({
    dataRoot,
    qualificationRoot,
    assertIncarnation,
    fsOps: fileOps,
    replace: write,
  });
  let records = new Map(), qualifications = new Map(), preferenceBytes = null, unavailable = false, retiring = false, initialized, initializedReady = false, active = null, unsubscribe, activated = false, idleFailure = null, failureDebt = null, qualificationBound = false;
  const owned = new Set(), failures = new Map(), failureOperations = new Map();
  const assertLive = () => { if (retiring) fail("MIRAGE_RETIRED"); assertIncarnation(); };
  const snapshot = () => Object.freeze({ records: Object.freeze([...records.values()].map(Object.freeze)), retiring, unavailable, applied: localRuntime.captureAccelerationState() });
  const writeRecords = async (updated, signal, { retained = false } = {}) => {
    if (!retained) assertLive();
    const bytes = roleStateBytes({ v: 2, records: [...updated.values()].sort((a, b) => a.targetKey.localeCompare(b.targetKey)) });
    let stored;
    try { stored = await store.writePreferences({ expectedBytes: preferenceBytes, nextBytes: bytes }, signal); }
    catch (error) {
      if (error?.atomicFileEffects?.renamed) {
        unavailable = true;
        failureDebt ??= error;
      }
      throw error;
    }
    preferenceBytes = stored.bytes;
    records = new Map(stored.value.records.map(record => [record.targetKey, record]));
  };
  const failureRevisionFor = (targetKey, record) => failures.get(targetKey) ?? record.lastDisposition?.failedRevision ?? null;
  const capture = targetKey => {
    assertLive();
    if (!initializedReady || unavailable || !digest(targetKey)) fail("MIRA_ACCELERATION_UNAVAILABLE");
    const record = records.get(targetKey) ?? virtual(targetKey);
    const failedRevision = failureRevisionFor(targetKey, record);
    return Object.freeze({ targetKey, revision: record.revision, desired: record.desired, failedRevision, assertCurrent() {
      assertLive(); if (unavailable) fail("MIRA_ACCELERATION_UNAVAILABLE"); const now = records.get(targetKey) ?? virtual(targetKey);
      if (now.revision !== record.revision || failureRevisionFor(targetKey, now) !== failedRevision) fail("ACCELERATION_INTENT_STALE");
    } });
  };
  // F-02: the local-runtime public execution-config facet is the only route
  // to the owner's normalize/digest law (no direct cross-plugin import).
  const noneExecution = receipt => localRuntime.executionConfig.normalize({ v: 1, acceleration: { mechanism: "none", n: null, m: null, minHits: null }, intentReceipt: receipt, qualification: { evidenceId: null, executionBasisDigest: null, extraHostUpperBytes: 0, extraGpuUpperBytes: [] } });
  const resolveQualification = ({ basis, expectedRecord }) => {
    assertLive();
    if (unavailable || !initializedReady || !basis || typeof basis !== "object" ||
      !(expectedRecord === null || expectedRecord && Object.keys(expectedRecord).sort().join(",") === "evidenceId,executionBasisDigest" && digest(expectedRecord.evidenceId) && digest(expectedRecord.executionBasisDigest))) {
      unavailableQualification();
    }
    const matches = [...qualifications.values()].filter(record => matchQualification(record, basis));
    if (matches.length > 1) unavailableQualification();
    const record = matches[0];
    if (!record || expectedRecord && (record.id !== expectedRecord.evidenceId || record.basisDigest !== expectedRecord.executionBasisDigest)) return null;
    return Object.freeze({ evidenceId: record.id, executionBasisDigest: record.basisDigest, extraHostUpperBytes: record.resource.extraHostUpperBytes, extraGpuUpperBytes: Object.freeze([...record.resource.extraGpuUpperBytes]) });
  };
  const executionFor = async ({ targetKey, selectionDigest, generation, record }) => {
    let qualification = null;
    let acceleration = { mechanism: "none", n: null, m: null, minHits: null };
    if (record.desired.enabled) {
      const basis = await readExecutionBasis({ targetKey, selectionDigest, generation });
      const execution = executionConfig.automatic({ basis, intent: { targetKey, revision: record.revision } });
      return Object.freeze({ receipt: execution.intentReceipt, execution });
    }
    const receipt = Object.freeze({ owner: "mirage", targetKey, revision: record.revision, configDigest: localRuntime.executionConfig.digest({ v: 1, acceleration }) });
    const execution = localRuntime.executionConfig.normalize({
      v: 1,
      acceleration,
      intentReceipt: receipt,
      qualification: qualification ?? { evidenceId: null, executionBasisDigest: null, extraHostUpperBytes: 0, extraGpuUpperBytes: [] },
    });
    return Object.freeze({ receipt, execution });
  };
  const apply = async ({ targetKey, selectionDigest, generation, record, prepared }, signal) => {
    const value = prepared ?? await executionFor({ targetKey, selectionDigest, generation, record });
    return await localRuntime.applyExecutionIntent({ targetKey, expectedSelectionDigest: selectionDigest, expectedGeneration: generation, receipt: value.receipt, execution: value.execution }, signal);
  };
  const settleDisposition = async (record, value, signal) => {
    const current = records.get(record.targetKey);
    if (!current || current.revision !== record.revision || same(current.lastDisposition, value)) return;
    const updated = new Map(records); updated.set(record.targetKey, Object.freeze({ ...current, lastDisposition: value }));
    await writeRecords(updated, signal);
  };
  const runPending = async (state = localRuntime.captureAccelerationState()) => {
    if (retiring || active || !state || !state.idle || state.blocked) return null;
    // Historical selections carry their original chat identity. Applying an
    // implicit preference would replace that identity just by reopening MIRA.
    // A saved user preference or a fresh model selection can request a change.
    if (state.candidate?.v < 3 && !records.has(state.targetKey)) return null;
    const record = records.get(state.targetKey) ?? virtual(state.targetKey);
    const applied = state.execution?.intentReceipt;
    const currentReceipt = applied?.owner === "mirage" && applied.targetKey === state.targetKey &&
      applied.revision === record.revision &&
      applied.configDigest === localRuntime.executionConfig.digest({ v: state.execution.v, acceleration: state.execution.acceleration });
    const failedRevision = failures.get(state.targetKey) ?? record.lastDisposition?.failedRevision ?? null;
    const accelerated = state.execution?.acceleration?.mechanism === "ngram-simple";
    const needsFallback = accelerated && failedRevision !== null && applied?.owner === "mirage" &&
      applied.targetKey === state.targetKey && applied.revision <= failedRevision;
    if (currentReceipt && !needsFallback && accelerated === record.desired.enabled && (!accelerated || state.execution.v === 2)) return null;
    if (failedRevision === record.revision && !accelerated) return null;
    if (record.lastDisposition?.reason === "fallback_failed") return null;
    // A native failure of an already applied qualified execution is repaired
    // by one same-target NONE transition.  The durable desired preference is
    // deliberately retained; only a later explicit revision may re-enable it.
    const repair = needsFallback
      ? Object.freeze({ ...record, desired: disabled })
      : record;
    const work = (async () => {
      try {
        const prepared = await executionFor({ targetKey: state.targetKey, selectionDigest: state.selectionDigest, generation: state.generation, record: repair });
        await apply({ targetKey: state.targetKey, selectionDigest: state.selectionDigest, generation: state.generation, record: repair, prepared }, undefined);
        if (!needsFallback) {
          await settleDisposition(record, disposition(record.desired.enabled ? "automatic_requested" : "disabled", null,
            record.desired.enabled ? prepared.execution.qualification.evidenceId : null), undefined);
        }
      } catch (error) {
        // The selection owner is retired before this owner is joined. Its
        // plain retirement refusal is expected cancellation, not physical
        // debt. Any attached failure/debt still rejects; local-runtime's own
        // quiescence independently joins and verifies its physical tail.
        if (retiring && error?.message === "PHASE3_CYCLE_C_RETIRED" && !error.cleanupDebt &&
            !error.cause && !error.errors?.length && !error.cleanupErrors?.length) return null;
        if (error?.message === "LOCAL_MODEL_TRANSACTION_BUSY") return null;
        if (retiring || record.desired.enabled === false) {
          idleFailure ??= error; throw error;
        }
        const code = error?.code || error?.message;
        if (typeof code === "string" && /^[A-Z][A-Z0-9_]+$/.test(code)) {
          try { process.stderr.write(`MIRA_DIAGNOSTIC code=${code}\n`); } catch { /* diagnostics cannot own the operation */ }
        }
        failures.set(record.targetKey, record.revision);
        const failed = Object.freeze({ ...record, lastDisposition: disposition("fallback", "native_failure", null, record.revision) });
        await writeRecords(new Map(records).set(record.targetKey, failed), undefined);
        const now = localRuntime.captureAccelerationState();
        if (!now || now.targetKey !== record.targetKey) return null;
        if (now.execution?.acceleration?.mechanism !== "none") {
          try { await apply({ targetKey: now.targetKey, selectionDigest: now.selectionDigest, generation: now.generation, record: Object.freeze({ ...failed, desired: disabled }) }); }
          catch (fallbackError) { await settleDisposition(failed, disposition("unavailable", "fallback_failed", null, record.revision)); idleFailure ??= fallbackError; throw fallbackError; }
        }
        return null;
      }
    })();
    active = work; owned.add(work);
    try { return await work; } finally { owned.delete(work); if (active === work) active = null; }
  };
  const initialize = () => initialized ||= (async () => {
    assertLive();
    try {
      const [loaded, recordsLoaded] = await Promise.all([store.loadPreferences(), store.loadQualifications().catch(() => [])]);
      preferenceBytes = loaded.bytes;
      records = new Map(loaded.value.records.map(record => [record.targetKey, record]));
      qualifications = new Map(recordsLoaded.map(record => [record.id, record]));
    } catch (error) { unavailable = true; throw new Error("MIRA_ACCELERATION_UNAVAILABLE"); }
    initializedReady = true;
    if (!qualificationBound) {
      bindExecutionQualification(resolveQualification);
      qualificationBound = true;
    }
    return snapshot();
  })();
  const request = async (expected, nextDesired, signal) => {
    if (!expected || Object.keys(expected).sort().join(",") !== "expectedGeneration,expectedRevision,expectedSelectionDigest,targetKey" || !digest(expected.targetKey) || !digest(expected.expectedSelectionDigest) || !natural(expected.expectedGeneration) || !natural(expected.expectedRevision)) fail("MIRAGE_REQUEST_INVALID");
    assertLive(); await initialize(); if (unavailable || active) fail("MIRAGE_BUSY");
    const normalized = desired(nextDesired), state = localRuntime.captureAccelerationState();
    if (!state || state.targetKey !== expected.targetKey || state.selectionDigest !== expected.expectedSelectionDigest || state.generation !== expected.expectedGeneration) fail("MIRAGE_STALE");
    const prior = records.get(expected.targetKey) ?? virtual(expected.targetKey);
    if (prior.revision !== expected.expectedRevision) fail("MIRAGE_STALE");
    if (same(prior.desired, normalized) && (prior.lastDisposition?.failedRevision ?? null) === null) return prior;
    const record = nextRecord(prior, normalized, disposition("pending"));
    const work = (async () => {
      await writeRecords(new Map(records).set(record.targetKey, record), signal);
      return record;
    })();
    active = work; owned.add(work);
    let result;
    try { result = await work; } finally { owned.delete(work); if (active === work) active = null; }
    await runPending();
    return records.get(record.targetKey) ?? result;
  };
  const markFailure = ({ targetKey, revision, reason, qualificationId }, signal) => {
    if (!digest(targetKey) || !natural(revision) || !["failed_qualification", "native_failure", "resource_pressure"].includes(reason) || !(qualificationId === null || digest(qualificationId))) fail("MIRAGE_FAILURE_INVALID");
    assertLive();
    const admitted = localRuntime.captureAccelerationState();
    const applied = admitted?.execution;
    if (!admitted || admitted.targetKey !== targetKey || applied?.intentReceipt?.owner !== "mirage" ||
      applied.intentReceipt.targetKey !== targetKey || applied.intentReceipt.revision !== revision ||
      applied.qualification?.evidenceId !== qualificationId) fail("MIRAGE_FAILURE_INVALID");
    const operationKey = `${targetKey}:${revision}`;
    const duplicate = failureOperations.get(operationKey);
    if (duplicate) return duplicate;
    const existing = failures.get(targetKey);
    if (existing !== undefined && existing >= revision) return Promise.resolve();
    failures.set(targetKey, revision);
    const preceding = active;
    const work = (async () => {
      // Failure admission is synchronous, but an earlier preference mutation
      // owns the only ordinary write slot. Merge into its actual successor;
      // never rewrite an older snapshot over a newer user revision.
      await preceding?.catch(() => {});
      await initialize(); const record = records.get(targetKey) ?? virtual(targetKey); if (revision > record.revision) fail("MIRAGE_FAILURE_INVALID");
      const latest = record.lastDisposition?.failedRevision;
      if (latest !== undefined && latest !== null && latest >= revision) return;
      const updated = new Map(records); updated.set(targetKey, Object.freeze({ ...record, lastDisposition: disposition("fallback", reason, qualificationId, revision) }));
      // Once synchronously admitted, failure persistence belongs to this
      // captured owner/use, rather than to the observer that reported it.
      // In particular, that observer may be cancelled while the retained
      // durable failure transition still has to settle.
      await writeRecords(updated, undefined, { retained: true });
    })();
    active = work;
    failureOperations.set(operationKey, work);
    owned.add(work);
    work.finally(() => {
      owned.delete(work);
      if (active === work) active = null;
    }).catch(error => { failureDebt ??= error; });
    return work;
  };
  return Object.freeze({
    initialize,
    async activate() { assertLive(); await initialize(); if (activated) fail("MIRAGE_ALREADY_ACTIVATED"); activated = true; unsubscribe = localRuntime.bindAccelerationIdle(() => { const work = runPending(); work.catch(() => {}); return work; }); return await runPending(); },
    captureDesiredForExecution: capture,
    desiredFor(targetKey) { return capture(targetKey); },
    request,
    onIdle() { return runPending(); },
    markFailure,
    snapshot,
    beginRetire() { if (retiring) return; retiring = true; unsubscribe?.(); unsubscribe = undefined; },
    async quiesce() { const settled = await Promise.allSettled([...owned]); const rejected = settled.find(value => value.status === "rejected"); if (rejected) throw rejected.reason; if (idleFailure) throw idleFailure; if (failureDebt) throw failureDebt; }
  });
}
