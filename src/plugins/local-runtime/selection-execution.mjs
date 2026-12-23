import { createHash } from "node:crypto";
import { executionConfigDigest, normalizeExecutionConfig, automaticExecution, assertAutomaticExecutionBasis } from "./execution-config.mjs";
import { readOwnedExecutionHardware } from "./context-environment.mjs";

const unavailable = () => { throw new Error("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE"); };
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const none = receipt => normalizeExecutionConfig({ v: 1, acceleration: { mechanism: "none", n: null, m: null, minHits: null }, intentReceipt: receipt, qualification: { evidenceId: null, executionBasisDigest: null, extraHostUpperBytes: 0, extraGpuUpperBytes: [] } });
const config = acceleration => executionConfigDigest({ v: 1, acceleration });

function receipt(intent, acceleration) {
  if (intent === null) return null;
  if (!intent || !digest(intent.targetKey) || !Number.isSafeInteger(intent.revision) || intent.revision < 0) unavailable();
  return Object.freeze({ owner: "mirage", targetKey: intent.targetKey, revision: intent.revision, configDigest: config(acceleration) });
}

function desired(intent) {
  const value = intent?.desired;
  if (!value || Object.keys(value).sort().join(",") !== "enabled,mechanism,parameters" ||
    typeof value.enabled !== "boolean" || !["none", "ngram-simple"].includes(value.mechanism)) unavailable();
  if (!value.enabled && (value.mechanism !== "none" || value.parameters !== null)) unavailable();
  if (value.enabled && value.parameters === null && value.mechanism === "ngram-simple") return value;
  if (value.enabled && (value.mechanism !== "ngram-simple" || !value.parameters ||
    Object.keys(value.parameters).sort().join(",") !== "m,minHits,n" ||
    value.parameters.n !== 12 || value.parameters.m !== 16 || value.parameters.minHits !== 1)) unavailable();
  return value;
}

function qualification(value) {
  if (!value || Object.keys(value).sort().join(",") !== "evidenceId,executionBasisDigest,extraGpuUpperBytes,extraHostUpperBytes" ||
    !digest(value.evidenceId) || !digest(value.executionBasisDigest) || value.extraHostUpperBytes !== 268435456 ||
    !Array.isArray(value.extraGpuUpperBytes) || value.extraGpuUpperBytes.length !== 0) unavailable();
  return Object.freeze({ evidenceId: value.evidenceId, executionBasisDigest: value.executionBasisDigest, extraHostUpperBytes: 268435456, extraGpuUpperBytes: Object.freeze([]) });
}

export function executionBasis({ fileFactDigest, artifactId, piArtifactId, profile, context, fitArgs, devices, hardwareDigest }) {
  if (![fileFactDigest, artifactId, piArtifactId, hardwareDigest].every(digest) || !["quick", "everyday", "long"].includes(profile) || !Number.isSafeInteger(context) || context < 1 || !Array.isArray(fitArgs) || !Array.isArray(devices)) unavailable();
  return Object.freeze({ v: 1, fileFactDigest, artifactId, piArtifactId, profile, context, fitArgs: Object.freeze([...fitArgs]), cacheTypes: Object.freeze({ k: "q8_0", v: "q8_0" }), devices: Object.freeze([...devices]), threadPolicy: "vendor-default", hardwareDigest, acceleration: Object.freeze({ mechanism: "ngram-simple", n: 12, m: 16, minHits: 1 }) });
}
export function resolveExecution({ desired, targetKey, qualification }) {
  if (!desired || !digest(targetKey)) unavailable();
  const receipt = Object.freeze({ owner: "mirage", targetKey, revision: desired.revision, configDigest: executionConfigDigest({ v: 1, acceleration: { mechanism: "none", n: null, m: null, minHits: null } }) });
  if (!desired.desired?.enabled || !qualification) return none(receipt);
  if (!digest(qualification.evidenceId) || !digest(qualification.executionBasisDigest) || qualification.extraHostUpperBytes !== 268435456 || !Array.isArray(qualification.extraGpuUpperBytes) || qualification.extraGpuUpperBytes.length) unavailable();
  const acceleration = { mechanism: "ngram-simple", n: 12, m: 16, minHits: 1 };
  return normalizeExecutionConfig({ v: 1, acceleration, intentReceipt: Object.freeze({ ...receipt, configDigest: executionConfigDigest({ v: 1, acceleration }) }), qualification });
}

// The ordinary-selection boundary calls this only after the final vendor fit.
// A disabled or failed captured preference remains a truthful target-only
// execution. Automatic uses the live native binding; legacy v1 execution
// retains its original same-record resolver for safe restore compatibility.
export function resolveFinalSelectionExecution({ intent, basis, resolveQualification, baselineFirst = false }) {
  if (intent === null) return none(null);
  const captured = desired(intent);
  if (!captured.enabled || intent.failedRevision === intent.revision) {
    return none(receipt(intent, { mechanism: "none", n: null, m: null, minHits: null }));
  }
  // A current hardware/basis observation is not always available at the
  // final-fit boundary.  That is a truthful NONE disposition for the
  // captured desired receipt, not permission to claim a qualification.
  if (!basis) {
    return none(receipt(intent, { mechanism: "none", n: null, m: null, minHits: null }));
  }
  if (captured.parameters === null) {
    // A first selection establishes a working target-only rollback point.
    // The existing idle transaction then applies Auto once, with no turn replay.
    if (baselineFirst) return none(receipt(intent, { mechanism: "none", n: null, m: null, minHits: null }));
    return automaticExecution({ basis, intent });
  }
  if (typeof resolveQualification !== "function") unavailable();
  const resolved = resolveQualification({ basis, expectedRecord: null });
  if (resolved === null) {
    return none(receipt(intent, { mechanism: "none", n: null, m: null, minHits: null }));
  }
  const accepted = qualification(resolved);
  const acceleration = { mechanism: "ngram-simple", n: 12, m: 16, minHits: 1 };
  return normalizeExecutionConfig({ v: 1, acceleration, intentReceipt: receipt(intent, acceleration), qualification: accepted });
}
export const executionBasisDigest = basis => createHash("sha256").update(JSON.stringify(basis)).digest("hex");

// Explicit reconfiguration receives an already-shaped execution object.  It
// must still prove that the exact current ready basis is represented by the
// same immutable MIRAGE record before it can replace a native selection.
export async function validateCurrentExecution({ execution, candidate, payloadPid, signal, assertCurrent, resolveQualification } = {}) {
  const normalized = normalizeExecutionConfig(execution);
  if (normalized.acceleration.mechanism === "none") return Object.freeze({ execution: normalized, basis: null, qualification: null });
  if (!candidate || typeof resolveQualification !== "function" || typeof assertCurrent !== "function") unavailable();
  const pid = typeof payloadPid === "function" ? payloadPid() : payloadPid;
  const current = () => {
    assertCurrent();
    if ((typeof payloadPid === "function" ? payloadPid() : payloadPid) !== pid) unavailable();
  };
  const { hardwareDigest } = await readOwnedExecutionHardware({ payloadPid: pid, signal, assertCurrent: current });
  current();
  const basis = executionBasis({
    fileFactDigest: candidate.fileFactDigest,
    artifactId: candidate.artifactIdentity,
    piArtifactId: candidate.piArtifactIdentity,
    profile: candidate.profile,
    context: candidate.context,
    fitArgs: candidate.fitArgs,
    devices: candidate.devices,
    hardwareDigest,
  });
  if (normalized.v === 2) {
    assertAutomaticExecutionBasis(normalized, basis);
    return Object.freeze({ execution: normalized, basis, qualification: normalized.qualification });
  }
  const expectedRecord = Object.freeze({
    evidenceId: normalized.qualification.evidenceId,
    executionBasisDigest: normalized.qualification.executionBasisDigest,
  });
  const resolved = resolveQualification({ basis, expectedRecord });
  if (resolved === null || resolved.evidenceId !== expectedRecord.evidenceId ||
    resolved.executionBasisDigest !== expectedRecord.executionBasisDigest ||
    resolved.extraHostUpperBytes !== normalized.qualification.extraHostUpperBytes ||
    JSON.stringify(resolved.extraGpuUpperBytes) !== JSON.stringify(normalized.qualification.extraGpuUpperBytes)) unavailable();
  return Object.freeze({ execution: normalized, basis, qualification: Object.freeze({ ...resolved, extraGpuUpperBytes: Object.freeze([...resolved.extraGpuUpperBytes]) }) });
}

export const loadedProjector = handle => handle?.projectorPath ? handle.members.at(-1).target : null;

// This is a read-only no-op predicate. The transaction owner supplies its
// captured state/effects; this helper owns only exact execution comparison.
export async function exactCurrentSelection(input) {
  const { operation, snapshot, evidence, ready, artifacts, payloadPid, executionQualification, check, executionForIntent, targetOnlyExecution, readJournal, observePhysical, assertOwnership, assertCatalogue, aliases, exactPi, matchesIntent, stableDevices } = input;
  if (JSON.stringify(loadedProjector(ready?.handle)) !== JSON.stringify(evidence.projector?.file ?? null)) return false;
  if (!ready || snapshot.kind !== "valid" || !matchesIntent(snapshot.selection, { facts: evidence.facts, profile: operation.profile, selectedDeviceIds: operation.lease.selectedDeviceIds, artifactIdentity: artifacts.llama.artifactId, piArtifactIdentity: artifacts.pi.artifactId, context: operation.context, basis: "CP" }) || JSON.stringify(snapshot.selection.fitArgs) !== JSON.stringify(ready.candidate.fitArgs)) return false;
  if (snapshot.selection.v === 1 ? evidence.devices.length !== 0 || snapshot.selection.devices.length !== 0 : JSON.stringify(snapshot.selection.recovery.devices) !== JSON.stringify(stableDevices(evidence.devices))) return false;
  let expected;
  try {
    const intent = operation.executionIntent ?? null;
    if (!intent || !intent.desired?.enabled || intent.failedRevision === intent.revision) expected = executionForIntent(intent);
    else {
      if (typeof executionQualification !== "function") return false;
      const pid = typeof payloadPid === "function" ? payloadPid() : payloadPid;
      const current = () => { check(operation); if ((typeof payloadPid === "function" ? payloadPid() : payloadPid) !== pid) unavailable(); };
      const { hardwareDigest } = await readOwnedExecutionHardware({ payloadPid: pid, signal: operation.controller.signal, assertCurrent: current });
      current();
      expected = resolveFinalSelectionExecution({ intent, basis: executionBasis({ fileFactDigest: snapshot.selection.fileFactDigest, artifactId: snapshot.selection.artifactIdentity, piArtifactId: snapshot.selection.piArtifactIdentity, profile: snapshot.selection.profile, context: snapshot.selection.context, fitArgs: snapshot.selection.fitArgs, devices: snapshot.selection.devices, hardwareDigest }), resolveQualification: executionQualification });
    }
  } catch { return false; }
  if (JSON.stringify(snapshot.selection.execution ?? targetOnlyExecution(null)) !== JSON.stringify(expected) || (await readJournal()).kind !== "absent") return false;
  const observed = await observePhysical([ready.candidate]); check(operation); assertOwnership({ candidate: ready.candidate, rows: observed.rows, selection: snapshot.selection }); assertCatalogue({ rows: observed.rows, candidate: ready.candidate, aliasHandle: ready.handle, requireLoaded: true }); await aliases.validate(ready.handle, evidence.facts); exactPi(ready.candidate); return true;
}

export async function readCurrentExecutionBasis({ targetKey, selectionDigest, expectedGeneration, capture, assertCurrent, payloadPid, signal, artifacts } = {}) {
  const current = capture?.({ targetKey, selectionDigest, expectedGeneration });
  if (!current || typeof assertCurrent !== "function" || !artifacts) unavailable();
  const pid = typeof payloadPid === "function" ? payloadPid() : payloadPid;
  const verify = () => { assertCurrent(current); if ((typeof payloadPid === "function" ? payloadPid() : payloadPid) !== pid) unavailable(); };
  const { hardwareDigest } = await readOwnedExecutionHardware({ payloadPid: pid, signal, assertCurrent: verify });
  verify();
  return executionBasis({ fileFactDigest: current.candidate.fileFactDigest, artifactId: artifacts.llama.artifactId, piArtifactId: artifacts.pi.artifactId, profile: current.candidate.profile, context: current.candidate.context, fitArgs: current.candidate.fitArgs, devices: current.candidate.devices, hardwareDigest });
}
