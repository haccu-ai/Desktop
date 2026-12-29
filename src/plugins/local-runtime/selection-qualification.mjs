import { inspectCycleAModel } from "./model-facts.mjs";
import { readCycleADevices } from "./gpu-facts.mjs";
import { assertCycleBFitInputsCurrent, fitCycleBSelection } from "./selection-fit.mjs";
import { admitCycleAModel } from "./profile-policy.mjs";
import { durableSelectionRecord, fileFactDigest } from "./selection-state.mjs";
import { parseStoredBasis, needsBasisRefit } from "./context-native.mjs";
import { normalizeExecutionConfig, assertAutomaticExecutionBasis } from "./execution-config.mjs";
import { executionBasis } from "./selection-execution.mjs";
import { readOwnedExecutionHardware } from "./context-environment.mjs";

const nonrestorable = (code, cause) => Object.assign(new Error(code), { cause, nonrestorable: true });
const stableDevices = (devices) => devices.map(({ id, name, description, type, totalBytes }) => ({ id, name, description, type, totalBytes })).sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);

async function currentStoredInputs({ current, expectedRaw, readSelection, artifacts, runFacts, payloadPid, capacity, token, qualification, stage = "COHERENCE", signal }) {
  const llamaPin = artifacts?.llama?.manifest?.recipeIdentity?.llamaPin;
  if (current.artifactIdentity !== artifacts?.llama?.artifactId || current.piArtifactIdentity !== artifacts?.pi?.artifactId || current.llamaPin !== llamaPin) throw nonrestorable("PHASE3_CYCLE_C_ARTIFACT_DRIFT");
  let checked;
  try {
    const facts = await inspectCycleAModel(current.file, { runFacts, signal });
    if (fileFactDigest(facts) !== current.fileFactDigest || !admitCycleAModel(facts).admitted) throw nonrestorable("PHASE3_CYCLE_C_FILE_DRIFT");
    const devices = await readCycleADevices({ runFacts, signal });
    if (current.v === 1) {
      if (current.devices.length || devices.length) throw nonrestorable("PHASE3_CYCLE_C_LEGACY_GPU_NONRESTORABLE");
    } else {
      const stable = stableDevices(devices);
      const selected = [...current.devices].sort();
      if (JSON.stringify(stable) !== JSON.stringify(current.recovery.devices) || JSON.stringify(selected) !== JSON.stringify(current.devices) || current.devices.some((id) => !stable.some((device) => device.id === id))) throw nonrestorable("PHASE3_CYCLE_C_DEVICE_DRIFT");
    }
    const basis = parseStoredBasis(current.fitArgs);
    checked = await assertCycleBFitInputsCurrent({ facts, profile: current.profile, devices, selectedDeviceIds: current.devices, runFacts, payloadPid, intent: { basis, context: current.context, stored: true }, capacity, token, qualification, stage, signal });
  } catch (error) {
    if (error?.nonrestorable) throw error;
    throw nonrestorable("PHASE3_CYCLE_C_VENDOR_FACTS_UNAVAILABLE", error);
  }
  const observed = await readSelection();
  if (!observed?.raw || !Buffer.from(observed.raw).equals(expectedRaw)) throw new Error("PHASE3_CYCLE_C_SELECTION_CHANGED");
  return checked;
}

async function assertRestorableExecution({ current, checked, payloadPid, signal, assertCurrent, resolveQualification }) {
  if (current.v !== 3) return null;
  const execution = normalizeExecutionConfig(current.execution);
  if (execution.acceleration.mechanism === "none") return null;
  if (typeof resolveQualification !== "function") throw nonrestorable("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
  const pid = typeof payloadPid === "function" ? payloadPid() : payloadPid;
  const currentness = () => {
    assertCurrent?.();
    if ((typeof payloadPid === "function" ? payloadPid() : payloadPid) !== pid) {
      throw new Error("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
    }
  };
  const { hardwareDigest } = await readOwnedExecutionHardware({ payloadPid: pid, signal, assertCurrent: currentness });
  currentness();
  const basis = executionBasis({
    fileFactDigest: current.fileFactDigest,
    artifactId: current.artifactIdentity,
    piArtifactId: current.piArtifactIdentity,
    profile: current.profile,
    context: current.context,
    fitArgs: current.fitArgs,
    devices: current.devices,
    hardwareDigest,
  });
  if (execution.v === 2) {
    assertAutomaticExecutionBasis(execution, basis);
    return Object.freeze({ basis, qualification: execution.qualification });
  }
  const expectedRecord = Object.freeze({
    evidenceId: execution.qualification.evidenceId,
    executionBasisDigest: execution.qualification.executionBasisDigest,
  });
  const resolved = resolveQualification({ basis, expectedRecord });
  if (resolved === null || resolved.evidenceId !== expectedRecord.evidenceId ||
    resolved.executionBasisDigest !== expectedRecord.executionBasisDigest ||
    resolved.extraHostUpperBytes !== 268435456 || !Array.isArray(resolved.extraGpuUpperBytes) ||
    resolved.extraGpuUpperBytes.length !== 0) {
    throw nonrestorable("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
  }
  return Object.freeze({ basis, qualification: Object.freeze({ ...resolved, extraGpuUpperBytes: Object.freeze([]) }) });
}

export async function qualifyStoredSelection({ reuseFit, onFit, selection, expectedRaw, readSelection, artifacts, runFacts, runFit, payloadPid, capacity, token, signal, assertCurrent, resolveQualification }) {
  let current;
  try { current = durableSelectionRecord(selection); }
  catch (error) { throw nonrestorable("PHASE3_CYCLE_C_SELECTION_NONRESTORABLE", error); }
  try {
    const basis = parseStoredBasis(current.fitArgs);
    const checked = await currentStoredInputs({ current, expectedRaw, readSelection, artifacts, runFacts, payloadPid, capacity, token, signal });
    let fitted;
    onFit?.(true);
    try { fitted = await fitCycleBSelection({ facts: checked.facts, profile: current.profile, devices: checked.devices, selectedDeviceIds: current.devices, runFit, runFacts, payloadPid, intent: { basis, context: current.context, stored: true, reuseFit }, capacity, token, signal }); }
    finally { onFit?.(false); }
    if (fitted.context !== current.context || JSON.stringify(fitted.fitArgs) !== JSON.stringify(current.fitArgs) || fitted.fitOutputDigest !== current.fitOutputDigest) {
      // Only a fresh, successful exact fit with different placement is a
      // candidate for re-admission. Digest-only drift still fails closed.
      const error = nonrestorable("PHASE3_CYCLE_C_FIT_DRIFT");
      error.placementChanged = basis === "CP" && current.devices.length > 0 && fitted.context === current.context &&
        JSON.stringify(fitted.fitArgs) !== JSON.stringify(current.fitArgs) &&
        (fitted.fitOutputDigest !== current.fitOutputDigest || needsBasisRefit(current, fitted.fitArgs));
      throw error;
    }
    const execution = await assertRestorableExecution({ current, checked, payloadPid, signal, assertCurrent, resolveQualification });
    const observed = await readSelection();
    if (!observed?.raw || !Buffer.from(observed.raw).equals(expectedRaw)) throw new Error("PHASE3_CYCLE_C_SELECTION_CHANGED");
    return Object.freeze({ facts: checked.facts, devices: checked.devices, candidate: Object.freeze({ ...current, deviceNames: current.devices.map((id) => checked.devices.find((device) => device.id === id)?.name) }), qualification: fitted.qualification, execution });
  } catch (error) {
    if (error?.message === "PHASE3_CYCLE_C_SELECTION_CHANGED") throw error;
    if (error?.nonrestorable) throw error;
    throw nonrestorable("PHASE3_CYCLE_C_SELECTION_NONRESTORABLE", error);
  }
}

export async function recheckStoredSelectionCurrent({ selection, expectedRaw, readSelection, artifacts, runFacts, payloadPid, capacity, token, qualification, stage, signal, assertCurrent, resolveQualification }) {
  let current;
  try { current = durableSelectionRecord(selection); }
  catch (error) { throw nonrestorable("PHASE3_CYCLE_C_SELECTION_NONRESTORABLE", error); }
  const checked = await currentStoredInputs({ current, expectedRaw, readSelection, artifacts, runFacts, payloadPid, capacity, token, qualification, stage, signal });
  const execution = await assertRestorableExecution({ current, checked, payloadPid, signal, assertCurrent, resolveQualification });
  return Object.freeze({ facts: checked.facts, devices: checked.devices, candidate: Object.freeze({ ...current, deviceNames: current.devices.map((id) => checked.devices.find((device) => device.id === id)?.name) }), execution });
}

export function stableRecoveryDevices(devices) {
  return stableDevices(devices);
}

// Verify current hardware and reload headroom before touching PREPARED or
// unloading a working baseline. The saved receipt contains no live memory.
export async function reconfigurationDevices({ readyCandidate, runFacts, capacity, token, execution, signal, check }) {
  const {candidate,facts} = readyCandidate;
  const devices = await readCycleADevices({runFacts,signal});
  check();
  if (JSON.stringify(stableRecoveryDevices(devices)) !== JSON.stringify(candidate.recovery.devices))
    throw new Error("MIRAGE_STALE");
  if (candidate.v < 2 || !facts || candidate.devices.some(id => !devices.some(device => device.id === id)))
    throw new Error("MIRAGE_EXECUTION_INTENT_INVALID");
  if (candidate.devices.length && execution.acceleration.mechanism !== "none")
    await capacity.checkReload(token,execution.qualification.extraHostUpperBytes,signal);
  return devices;
}
