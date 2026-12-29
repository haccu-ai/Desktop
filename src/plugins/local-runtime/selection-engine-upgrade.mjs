import { needsBasisRefit } from "./context-native.mjs";
import { projectorFailure } from "./projector-fit.mjs";
// A cleanly committed selection is user intent. Its native fit and execution
// receipts belong to the old artifact. Only the normal selection transaction
// is allowed to generate replacements under the new engine.
import { inspectCycleAModel } from "./model-facts.mjs";
import { readCycleADevices } from "./gpu-facts.mjs";
import { admitCycleAModel } from "./profile-policy.mjs";
import { fileFactDigest } from "./selection-state.mjs";
import { stableRecoveryDevices } from "./selection-qualification.mjs";

function needsEngineRefit(state, artifacts) {
  const saved = state.selectionSnapshot.selection;
  return state.journalSnapshot.kind === "absent" && state.selectionSnapshot.kind === "valid" &&
    saved.v >= 2 && (saved.artifactIdentity !== artifacts.llama.artifactId ||
      saved.piArtifactIdentity !== artifacts.pi.artifactId || needsBasisRefit(saved));
}

async function refitSavedSelection({ state, reselected, capacity, restoreGpuIds, ramChanged, operation, runFacts, readState, issueLease, admit }) {
  const saved = state.selectionSnapshot.selection;
  const signal = operation.controller.signal;
  const facts = await inspectCycleAModel(saved.file, { runFacts, signal });
  if (fileFactDigest(facts) !== saved.fileFactDigest || !admitCycleAModel(facts).admitted)
    throw new Error("PHASE3_CYCLE_C_FILE_DRIFT");
  const devices = await readCycleADevices({ runFacts, signal });
  const changed = reselected || JSON.stringify(stableRecoveryDevices(devices)) !== JSON.stringify(saved.recovery.devices);
  let selectedDeviceIds = saved.devices;
  let planned;
  let profile = { id: saved.profile, context: saved.context, available: true };
  if (changed || ramChanged) {
    if (changed) selectedDeviceIds = await restoreGpuIds(devices, signal);
    // A RAM-only replan is optional, not permission to replay a receipt.
    // If planning cannot produce a menu, the previous size must still pass
    // the ordinary exact fit, resource and identity checks before loading.
    planned = await capacity.planProfiles({ facts, devices, selectedDeviceIds, token: operation.token, signal })
      .catch(error => {
        signal.throwIfAborted();
        if (projectorFailure(error) || changed || !ramChanged || !["PHASE3_CYCLE_B_FIT_FAILED", "PHASE3_CYCLE_B_FIT_OUTPUT_INVALID",
          "PHASE3_CYCLE_B_MEMORY_ESTIMATE_INVALID", "LOCAL_MODEL_CONTEXT_UNAVAILABLE"].includes(error.message)) throw error;
        return null;
      });
    if (planned && JSON.stringify(stableRecoveryDevices(planned.devices)) !== JSON.stringify(stableRecoveryDevices(devices)))
      throw new Error("PHASE3_CYCLE_C_DEVICE_DRIFT");
    const { singleTokenContext } = await import("../../lib/pi-reply-capacity.mjs");
    const ceiling = planned?.profiles.find(item => item.id === "long" && item.available);
    if (ceiling && !singleTokenContext(ceiling.context)) {
      if (saved.profile === "long" || (saved.context > ceiling.context && !planned.profiles.some(p => p.available && p.context === saved.context)) || singleTokenContext(saved.context))
        profile = ceiling;
    } else if (changed || !ramChanged || singleTokenContext(saved.context)) {
      throw new Error("LOCAL_MODEL_CONTEXT_UNAVAILABLE");
    }
  }
  const now = await readState();
  if (now.journalSnapshot.kind !== "absent" || now.selectionSnapshot.kind !== "valid" ||
      !state.selectionSnapshot.raw.equals(now.selectionSnapshot.raw))
    throw new Error("PHASE3_CYCLE_C_PREFLIGHT_CHANGED");
  signal.throwIfAborted();
  const issued = issueLease({ expectedProjector: planned?.expectedProjector, reuseFit: planned?.reuseFit, facts, devices, selectedDeviceIds, profiles: [profile] });
  operation.upgradeSnapshot = state.selectionSnapshot.raw;
  // Existing chats and personas reference the public target, not the new router receipt.
  operation.conversationDigest = saved.conversationDigest ?? saved.qualifiedSelectionDigest;
  const result = await admit(operation, { file: saved.file, profile: profile.id },
    { ...issued, lease: issued.selectionLease });
  if (result.status !== 202) throw new Error(result.body?.error?.code || "PHASE3_CYCLE_C_SELECTION_NONRESTORABLE");
  await operation.background;
}

export async function runStartupRecovery({ startup, artifacts, waitForStartupChoice, restoreGpuIds, rememberedModels, operation, signal, capacity, begin, finish,
  recover, readState, runFacts, issueLease, admit, modelState, reject }) {
  begin();
  const retire = () => operation.controller.abort(signal.reason);
  signal.addEventListener("abort", retire, { once: true });
  operation.detachRetire = () => signal.removeEventListener("abort", retire);
  try {
    const upgrade = startup && needsEngineRefit(startup, artifacts);
    const pending = startup?.journalSnapshot;
    const retryRestore = pending?.kind === "valid" && pending.journal?.mode === "RESTORE_COMMITTED" &&
      pending.journal.phase === "FORWARD_BLOCKED" && startup.decision?.decision === "COMMITTED";
    const mayRefit = (pending?.kind === "absent" || retryRestore) && startup.selectionSnapshot.kind === "valid" &&
      startup.selectionSnapshot.selection.devices.length > 0;
    const clean = pending?.kind === "absent" && startup.selectionSnapshot.kind === "valid" &&
      startup.selectionSnapshot.selection.v >= 2 && !!startup.selectionSnapshot.selection.recovery;
    let reselected = false;
    if (clean && waitForStartupChoice) {
      const ids = await waitForStartupChoice(operation.controller.signal);
      operation.controller.signal.throwIfAborted();
      if (ids === null) return { state: "unconfigured", decision: "COMMITTED" };
      reselected = JSON.stringify(ids) !== JSON.stringify([...startup.selectionSnapshot.selection.devices].sort());
    }
    operation.token = capacity.acquire(upgrade || mayRefit || clean ? "selection" : "recovery");
    if (!startup) return await recover();
    const now = await readState();
    if (now.selectionSnapshot.sha256 !== startup.selectionSnapshot.sha256 ||
        now.journalSnapshot.sha256 !== startup.journalSnapshot.sha256)
      throw new Error("PHASE3_CYCLE_C_PREFLIGHT_CHANGED");
    const ramChanged = clean && await rememberedModels?.ramChanged(now.selectionSnapshot.selection);
    if (!upgrade && !ramChanged && !reselected) {
      const result = await recover(mayRefit && retryRestore ? pending.sha256 : undefined);
      // Free GPU memory varies between launches. Never replay stale layer
      // counts. Reuse the ordinary transaction once for a clean receipt only.
      const hardware = clean && result?.error?.nonrestorable && result.error.message === "PHASE3_CYCLE_C_DEVICE_DRIFT";
      const placement = mayRefit && result?.error?.placementChanged === true && (!retryRestore || result.restoreSettled);
      if (result?.state !== "error" || result.decision !== "COMMITTED" || !(hardware || placement)) return result;
    }
    try {
      await refitSavedSelection({ state: now, reselected, capacity, restoreGpuIds, ramChanged, operation, runFacts, readState, issueLease, admit });
      return { state: modelState().state, decision: "COMMITTED" };
    } catch (error) {
      reject(error);
      return { state: modelState().state, decision: "COMMITTED", error };
    }
  } finally {
    operation.storedQualifications?.clear();
    operation.qualification = undefined;
    operation.detachRetire();
    finish();
    if (operation.token) await capacity.release(operation.token);
  }
}
