import { during, onPreviousUnload } from "./selection-activity.mjs";
import { prepareSelectedReasoning } from "./reasoning-qualification.mjs";
import { runStartupRecovery } from "./selection-engine-upgrade.mjs";
import { targetKeyFor, targetOnlyExecution, sameReceipt, executionForIntent } from "./selection-intent.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile, durableUnlink } from "../../lib/atomic-file.mjs";
import { createCopy } from "../../ui/copy.js";
import uiText from "../../../config/ui-text.json" with { type: "json" };
import { assertCycleBFitInputsCurrent, fitCycleBSelection } from "./selection-fit.mjs";
import { fileFactDigest, uniqueOwned, sameBasisCandidate, buildFittedSelection, conversationSelectionIdentity, serializeSelection, selectionBytesDigest, matchesSelectionIntent } from "./selection-state.mjs";
import { normalizeExecutionConfig } from "./execution-config.mjs";
import { readSelectionSnapshot, readJournalSnapshot, readTransactionState, serializeJournal, previousFromSnapshot, selectionSnapshotFromPrevious, cleanupSelectionTemps } from "./selection-journal.mjs";
import { qualifyStoredSelection, recheckStoredSelectionCurrent, stableRecoveryDevices } from "./selection-qualification.mjs";
import { assertRouterIdentityOwnership, assertCandidateCatalogue, stageCandidatePreset, stageEmptyPreset, reloadCandidate, observeOwnedModels, observePhysicalOwned, ensureOwnedUnloaded, ensureOwnedLoaded } from "./selection-router.mjs";
import { recoverAdmission, recoverSelection, prepareSupersession } from "./selection-recovery.mjs";
import { readCycleADevices } from "./gpu-facts.mjs";
import { loadedProjector, exactCurrentSelection, readCurrentExecutionBasis, validateCurrentExecution } from "./selection-execution.mjs";
import { resolveForwardExecution } from "./selection-forward-execution.mjs";
import { createSelectionUse } from "./selection-use.mjs";
import { createRememberedModels } from "./remembered-models.mjs";
import { disconnectSelection } from "./selection-disconnect.mjs";
import { createSelectionPlanning } from "./selection-planning.mjs";
import { runSelectionReconfigure } from "./selection-reconfigure.mjs";

const { ui } = createCopy(uiText);
const fail = (code) => { throw new Error(code); };
const freshEffects = () => Object.fromEntries(["preparedReplaced", "preparedVerified", "presetReplaced", "presetVerified", "selectionReplaced", "selectionVerified", "committedReplaced", "committedVerified", "journalUnlinked", "journalAbsenceVerified"].map((key) => [key, false]));
export function createSelectionOwner({ restoreGpuIds, warmStartup, dataRoot, router, getPi, artifacts, runFacts, runFit, payloadPid, aliases, capacity, incarnationId, revision, startup, captureExecutionIntent, reasoningQualification } = {}) {
  if (!capacity) fail("PHASE3_CYCLE_B_CAPACITY_MISSING");
  const rememberedModels = createRememberedModels(dataRoot, artifacts.llama.artifactId + ":" + artifacts.pi.artifactId);
  const remember = (candidate, qualification) => rememberedModels.remember(candidate, qualification).catch(error => console.warn("Could not remember the local model", error.message));
  const paths = { selection: join(dataRoot, "local-runtime/model-selection.json"), journal: join(dataRoot, "local-runtime/model-transaction.json"), preset: join(dataRoot, "local-runtime/models.ini") };
  const controller = new AbortController(), pending = new Set(), recoveryHandles = new Map();
  let retiring = false, generation = 1, targetGeneration = 0, lease, admission, active, ready, idleListener;
  let executionQualification;
  let qualificationGate = null;
  let blocked = false, phase = "IDLE", failure = null, effects = freshEffects();
  let model = { state: "unconfigured" };
  const track = (promise) => { pending.add(promise); promise.finally(() => pending.delete(promise)).catch(() => {}); return promise; };
  const rejection = (status, code) => ({ status, body: { error: { code, message: ui("model.unavailable") } } });
  const check = (operation) => { if (retiring || (operation && operation.generation !== generation) || operation?.controller?.signal.aborted) fail("PHASE3_CYCLE_C_RETIRED"); };
  const retainHandle = (candidate, handle) => { if (candidate?.routerId && candidate?.qualifiedSelectionDigest && handle) recoveryHandles.set(handle, candidate); };
  // Retarget/unload/retirement invalidates the current projection binding
  // before the next control publication; the derived qualification cache is
  // re-observed through fresh public props on the next attempt.
  const clearReady = () => { if (ready) { reasoningQualification?.invalidate?.(ready.candidate.routerId); ready = undefined; targetGeneration += 1; } };
  const notifyIdle = () => { if (idleListener && !retiring) queueMicrotask(() => { if (idleListener && !retiring && !active && !admission && ready && !blocked && capacity.isIdle?.()) idleListener(); }); };
  const unbindCapacityIdle = capacity.bindIdle?.(() => notifyIdle());
  const publishReady = (value, restoreError = null) => {
    recoveryHandles.delete(value.handle); ready = value; targetGeneration += 1; blocked = false; failure = restoreError;
    phase = "READY";
    model = restoreError ? { state: "ready", file: value.candidate.file, context: value.candidate.context, message: ui("model.previousRestored"), error: `${ui("model.previousRestored")}. ${ui("model.selectedLoadFailed", { error: ui("model.statusUnavailable") })}` } : { state: "ready", file: value.candidate.file, context: value.candidate.context };
    notifyIdle();
  };
  const setBlocked = (error) => { check(); retainHandle(ready?.candidate, ready?.handle); retainHandle(active?.candidate, active?.handle); retainHandle(active?.previousReady?.candidate, active?.previousReady?.handle); failure = error; blocked = true; clearReady(); phase = "BLOCKED"; model = { state: "error", ...(model.file ? { file: model.file, context: model.context } : {}), error: ui("model.selectedLoadFailed", { error: ui("model.statusUnavailable") }) }; };
  const setError = (error) => { check(active); failure = error; blocked = false; clearReady(); phase = "ERROR"; model = { state: "error", error: ui("model.selectedLoadFailed", { error: ui("model.statusUnavailable") }) }; };
  const projectModel = () => active?.startup && (model.state === "unconfigured" || (model.state === "error" && (failure?.placementChanged === true || failure?.message === "PHASE3_CYCLE_C_DEVICE_DRIFT"))) && startup?.selectionSnapshot?.kind === "valid"
    ? { state: "loading", startup: true, file: startup.selectionSnapshot.selection.file, context: startup.selectionSnapshot.selection.context }
    : !getPi()?.ready && model.state === "ready" ? { ...model, state: "error", error: ui("model.statusUnavailable") } : (active || admission || capacity.isReconfiguring?.()) && model.state === "ready" ? { ...model, state: "loading", message: ui("model.preparing") } : { ...model };
  const visibleModel = () => {
    const value = projectModel(), activity = active?.reconfigure ? "ACCELERATION" : active?.activity;
    return value.state === "loading" && activity ? { ...value, phase: activity } : value;
  };
  const response = (status, selection, loadRequired) => ({ status, body: { selection: { local: { file: selection.file } }, loadRequired, model: { ...model } } });

  const readState = () => readTransactionState({dataRoot, signal:controller.signal});
  async function publishJournal(journal) {
    check(active);
    const bytes = serializeJournal(journal);
    let result;
    try { result = await atomicReplaceFile(paths.journal, bytes, { signal: controller.signal }); }
    catch (error) {
      if (journal.phase === "PREPARED") { effects.preparedReplaced = Boolean(error.atomicFileEffects?.renamed); effects.preparedVerified = Boolean(error.atomicFileEffects?.readbackVerified); }
      if (journal.phase === "COMMITTED") { effects.committedReplaced = Boolean(error.atomicFileEffects?.renamed); effects.committedVerified = Boolean(error.atomicFileEffects?.readbackVerified); }
      throw error;
    }
    if (journal.phase === "PREPARED") effects.preparedReplaced = result.renamed;
    if (journal.phase === "COMMITTED") effects.committedReplaced = result.renamed;
    if (!Buffer.from(await readFile(paths.journal)).equals(bytes)) fail("PHASE3_CYCLE_C_JOURNAL_READBACK_FAILED");
    if (journal.phase === "PREPARED") effects.preparedVerified = true;
    if (journal.phase === "COMMITTED") effects.committedVerified = true;
    check(active);
    phase = journal.phase;
    return journal;
  }
  async function clearJournal() {
    check(active);
    let result;
    try { result = await durableUnlink(paths.journal, { signal: controller.signal }); }
    catch (error) { effects.journalUnlinked = Boolean(error.durableUnlinkEffects?.unlinked); effects.journalAbsenceVerified = Boolean(error.durableUnlinkEffects?.absenceVerified); throw error; }
    effects.journalUnlinked = result.unlinked; effects.journalAbsenceVerified = result.absenceVerified;
    check(active);
  }
  async function verifySelection(raw) { const actual = await readSelectionSnapshot({ dataRoot, signal: controller.signal }); if (!raw || actual.kind === "absent" || !actual.raw.equals(raw)) fail("PHASE3_CYCLE_C_SELECTION_CHANGED"); }
  async function verifyPrevious(previous) {
    if (!previous) return;
    const actual = await readSelectionSnapshot({ dataRoot, signal: controller.signal }), expected = selectionSnapshotFromPrevious(previous);
    if (actual.kind !== expected.kind || (actual.raw === null ? expected.raw !== null : !expected.raw || !actual.raw.equals(expected.raw))) fail("PHASE3_CYCLE_C_SELECTION_CHANGED");
  }
  function exactPi(candidate) {
    const projected = getPi().getProjectedModel(candidate.routerId);
    if (!projected || projected.provider !== "llama.cpp" || projected.id !== candidate.routerId || projected.contextWindow !== candidate.context) fail("PHASE3_CYCLE_C_PI_PROJECTION_MISMATCH");
    return projected;
  }
  // R1 §R2: run the identity-bound local reasoning qualification under the
  // active selection transaction after the physical candidate load/currentness
  // and before the public ready/control publication. The gate is set
  // synchronously on entry; the owner refreshes the same Pi runtime for the
  // provisional projection, performs at most the frozen two Pi requests and
  // refreshes the terminal projection. Every load and restore path publishes
  // ready only through this helper.
  const qualifyForReady = async (operation, candidate, projected) => {
    check(operation);
    if (!reasoningQualification) return null;
    qualificationGate = candidate.routerId;
    try {
      return await prepareSelectedReasoning(reasoningQualification, { candidate, projected, artifacts, incarnationId, router,
        refreshPi: async () => { await getPi().refresh(); check(operation); },
        assertCurrent: () => check(operation), signal: operation.controller.signal });
    } finally {
      qualificationGate = null;
    }
  };
  const qualify = async (selection, raw, operation = active) => {
    check(operation);
    const value = await qualifyStoredSelection({ reuseFit: operation.reconfigureFit, onFit: running => { operation.activity = running ? "FITTING" : undefined; },
      selection, expectedRaw: raw, readSelection: () => readSelectionSnapshot({ dataRoot, signal: operation.controller.signal }),
      artifacts, runFacts, runFit, payloadPid, capacity, token: operation.token, signal: operation.controller.signal,
      assertCurrent: () => check(operation), resolveQualification: executionQualification });
    (operation.storedQualifications ??= new Map()).set(selectionBytesDigest(raw), { raw: Buffer.from(raw), value });
    check(operation); return value;
  };
  const planning = createSelectionPlanning({
    dataRoot, router, aliases, capacity, readState, getReady: () => ready, exactPi, qualify, check,
    ownerSignal: controller.signal, isRetiring: () => retiring,
    fence(previous, operation) {
      if ((active && active !== operation) || (admission && admission !== operation)) fail("LOCAL_MODEL_TRANSACTION_BUSY");
      if (!active) active = operation;
      targetGeneration++;
      model = {state:"loading",file:previous.candidate.file,context:previous.candidate.context,message:ui("model.preparing")};
    },
    async restored(previous, operation, cleanup) {
      if (ready !== previous) return;
      const projected = exactPi(previous.candidate);
      const reasoning = await qualifyForReady(cleanup, previous.candidate, projected);
      check(cleanup);
      if (active === operation) active = undefined;
      publishReady({...previous,projected,reasoning});
    },
    block: setBlocked, track, refreshPi: () => getPi().refresh(),
    beginCleanup: operation => { active = operation; },
    async recover(operation,error) {
      const result = await recoverAdmission(recoveryContext(operation), operation, error);
      if (result.state !== "ready") throw result.error ?? new Error("LOCAL_MODEL_TRANSACTION_BLOCKED");
    },
    endCleanup: operation => { if (active === operation) active = undefined; },
    makeOperation: input => ({generation,controller:new AbortController(),token:input.token}),
    finishOperation: operation => { if (active === operation) active = undefined; },
  });
  const recheck = async (selection, raw, stage = "COHERENCE", qualification, operation = active) => { check(operation); const cached = qualification ?? operation?.storedQualifications?.get(selectionBytesDigest(raw)); if (cached && !cached.raw.equals(raw)) fail("PHASE3_CYCLE_C_SELECTION_CHANGED"); const value = await recheckStoredSelectionCurrent({ selection, expectedRaw: raw, readSelection: () => readSelectionSnapshot({ dataRoot, signal: operation.controller.signal }), artifacts, runFacts, payloadPid, capacity, token: operation.token, stage, qualification: cached?.value?.qualification, signal: operation.controller.signal, assertCurrent: () => check(operation), resolveQualification: executionQualification }); check(operation); return value; };
  const reserveExecutionExtra = async (operation, candidate, execution, qualification) => {
    if (execution.acceleration.mechanism === "none" || operation.accelerationReservation) return;
    const reservation = capacity.reserveAcceleration({ token: operation.token, upperHostBytes: execution.qualification.extraHostUpperBytes, executionClassDigest: execution.qualification.executionBasisDigest });
    operation.accelerationReservation = reservation;
    try {
      await assertCycleBFitInputsCurrent({ facts: operation.facts, profile: candidate.profile, devices: operation.devices, selectedDeviceIds: candidate.devices, runFacts, payloadPid, intent: { basis: "CP", context: candidate.context, stored: false }, capacity, token: operation.token, qualification, stage: "PRE_LOAD", signal: operation.controller.signal });
      check(operation);
    } catch (error) {
      capacity.releaseAcceleration(reservation);
      operation.accelerationReservation = undefined;
      throw error;
    }
  };
  const releaseExecutionExtra = operation => {
    if (!operation?.accelerationReservation) return;
    const reservation = operation.accelerationReservation;
    operation.accelerationReservation = undefined;
    capacity.releaseAcceleration(reservation);
  };
  const operationHandles = () => [...new Set([ready?.handle, active?.handle, active?.previousReady?.handle, ...recoveryHandles.keys()].filter(Boolean))];
  const handleFor = (candidate) => {
    if (ready?.handle && sameBasisCandidate(ready.candidate, candidate)) return ready.handle;
    if (active?.handle && sameBasisCandidate(active.candidate, candidate)) return active.handle;
    if (active?.previousReady?.handle && sameBasisCandidate(active.previousReady.candidate, candidate)) return active.previousReady.handle;
    for (const [handle, owned] of recoveryHandles) if (sameBasisCandidate(owned, candidate)) return handle;
  };
  const representations = (...extra) => {
    const values = [ready, active, active?.previousReady, ...[...recoveryHandles].map(([aliasHandle, candidate]) => ({ candidate, aliasHandle })), ...extra]
      .map((item) => item && ({ candidate: item.candidate, aliasHandle: item.aliasHandle ?? item.handle }))
      .filter((item) => item?.candidate?.routerId && item.aliasHandle);
    return values.filter((item, index) => !values.slice(0, index).some((other) => other.aliasHandle === item.aliasHandle && sameBasisCandidate(other.candidate, item.candidate)));
  };
  const observePhysical = async (owned, ...extra) => observePhysicalOwned({ router, owned, representations: representations(...extra), signal: controller.signal });
  const physical = async (candidate, ...extra) => {
    const observation = await observePhysical([candidate], ...extra);
    return { pair: observation.resolved.get(candidate.routerId), row: observation.byId.get(candidate.routerId) };
  };
  const recoveryContext = (operation = active) => ({
    check, readState, publishJournal, clearJournal,
    qualify: (selection, raw) => qualify(selection, raw, operation),
    recheck: (selection, raw, stage, qualification) => recheck(selection, raw, stage, qualification, operation),
    aliases, signal: operation.controller.signal, snapshotFromPrevious: selectionSnapshotFromPrevious,
    assertConfig: async () => { await capacity.assertConfig({ token: operation.token, signal: operation.controller.signal }); check(operation); },
    candidateHandle: (candidate) => handleFor(candidate),
    sameBasisCandidate,
    retainRecoveryHandle(candidate, handle) { check(active); retainHandle(candidate, handle); },
    stageCandidate: async (candidate, handle) => { check(active); await capacity.assertConfig({ token: operation.token, signal: operation.controller.signal }); try { const value = await stageCandidatePreset({ dataRoot, candidate, aliasHandle: handle, signal: controller.signal }); effects.presetReplaced = true; effects.presetVerified = true; check(active); return value; } catch (error) { effects.presetReplaced = Boolean(error.presetReplaced || error.atomicFileEffects?.renamed); effects.presetVerified = false; throw error; } },
    stageEmpty: async () => { check(active); await capacity.assertConfig({ token: operation.token, signal: operation.controller.signal }); const value = await stageEmptyPreset({ dataRoot, signal: controller.signal }); check(active); return value; },
    async unloadDifferentBasis(candidate) {
      const { pair, row } = await physical(candidate);
      if (!row || row.status.value === "unloaded" || sameBasisCandidate(pair.candidate, candidate)) return;
      await ensureOwnedUnloaded({ router, candidate: pair.candidate, aliasHandle: pair.aliasHandle, signal: controller.signal }); check(active);
    },
    reloadCandidate: async (candidate, handle) => { await capacity.assertConfig({ token: operation.token, signal: operation.controller.signal }); const value = await reloadCandidate({ router, candidate, aliasHandle: handle, signal: controller.signal }); check(active); return value; },
    ensureLoaded: async (candidate, handle) => { await capacity.assertConfig({ token: operation.token, signal: operation.controller.signal }); const value = await during(operation, "LOADING", () => ensureOwnedLoaded({ router, candidate, aliasHandle: handle ?? handleFor(candidate), signal: controller.signal, warm: operation?.startup ? warmStartup : undefined })); check(active); return value; },
    ensureUnloaded: async (candidate, handle, onUnload) => { const { pair } = await physical(candidate, handle ? { candidate, aliasHandle: handle } : undefined); const value = await ensureOwnedUnloaded({ router, candidate: pair.candidate, aliasHandle: pair.aliasHandle, signal: controller.signal, onUnload }); check(active); return value; },
    assertLoaded: async (candidate, handle) => { const observed = await observeOwnedModels({ router, owned: [{ candidate, aliasHandle: handle }], signal: controller.signal }); assertRouterIdentityOwnership({ candidate, rows: observed.rows, selection: candidate }); return assertCandidateCatalogue({ rows: observed.rows, candidate, aliasHandle: handle, requireLoaded: true }); },
    reloadEmpty: async (owned) => { await capacity.assertConfig({ token: operation.token, signal: operation.controller.signal }); await router.reloadModels({ signal: controller.signal }); check(active); const observation = await observePhysical(owned); check(active); for (const candidate of owned) { const row = observation.byId.get(candidate.routerId); if (row && ["loaded", "sleeping", "loading", "downloading"].includes(row.status.value)) fail("PHASE3_CYCLE_C_SAFE_EMPTY_FAILED"); } },
    refreshPi: async ({ connecting } = {}) => {
      const value = connecting ? await during(operation, "CONNECTING", () => getPi().refresh()) : await getPi().refresh();
      check(active); return value;
    }, exactPi,
    assertNoProjection: (owned) => { for (const candidate of owned) if (getPi().getProjectedModel(candidate.routerId)) fail("PHASE3_CYCLE_C_PI_NOT_EMPTY"); },
    observeRecoveryState: async (selectionSnapshot, journal) => {
      const owned = uniqueOwned([selectionSnapshot?.kind === "valid" ? selectionSnapshot.selection : null, journal?.candidate, journal?.previous?.selection]);
      const value = await observePhysical(owned); check(active); return value;
    },
    verifySelection, verifyPrevious,
    verifyPreset: async (bytes) => { if (!Buffer.from(await readFile(paths.preset)).equals(bytes)) fail("PHASE3_CYCLE_C_PRESET_CHANGED"); },
    setRestoring(previous) { check(active); model = { state: "loading", file: previous.file, context: previous.context, message: ui("model.restoringPrevious") }; },
    setReady(value, restoreError) {
      check(operation);
      // A restored target qualifies under the same R2 gate before its public
      // ready/control publication; the tracked join settles through quiesce.
      return track(qualifyForReady(operation, value.candidate, value.projected).then((reasoning) => {
        check(operation);
        publishReady({ ...value, reasoning }, restoreError || null);
        return remember(value.candidate);
      }));
    },
    setBlocked, setError,
    setUnconfigured() { check(active); clearReady(); blocked = false; failure = null; phase = "IDLE"; model = { state: "unconfigured" }; },
    async removeAbandoned(keep) {
      for (const handle of operationHandles()) if (handle !== keep) {
        check(active); await aliases.remove(handle); recoveryHandles.delete(handle);
        if (ready?.handle === handle) { ready = { ...ready, handle: undefined }; targetGeneration += 1; }
        if (active?.handle === handle) active.handle = undefined;
        if (active?.previousReady?.handle === handle) active.previousReady = { ...active.previousReady, handle: undefined };
        check(active);
      }
      if (keep) recoveryHandles.delete(keep);
    },
    async tryReusePrevious(journal, reason, { clear = true } = {}) {
      const priorReady = active?.previousReady;
      if (journal?.phase !== "PREPARED" || !priorReady || journal.previous?.kind !== "valid" || !journal.previous.restorable || priorReady.candidate.qualifiedSelectionDigest !== journal.previous.selection.qualifiedSelectionDigest) return null;
      const snapshot = selectionSnapshotFromPrevious(journal.previous);
      const current = await recheck(snapshot.selection, snapshot.raw, "COHERENCE", undefined, operation);
      const rows = await router.models({ signal: controller.signal });
      assertRouterIdentityOwnership({ candidate: priorReady.candidate, rows, selection: snapshot.selection, journal });
      assertCandidateCatalogue({ rows, candidate: priorReady.candidate, aliasHandle: priorReady.handle, requireLoaded: true });
      await aliases.validate(priorReady.handle, current.facts); exactPi(priorReady.candidate); await verifySelection(snapshot.raw); if (clear) await clearJournal();
      return { ...priorReady, facts: current.facts, projected: exactPi(priorReady.candidate), reason };
    },
    async prepareBlockedSupersession() {
      const before = await readState(), journal = before.journalSnapshot.journal;
      if (!journal || before.classification.decision === "AMBIGUOUS") fail("LOCAL_MODEL_TRANSACTION_BLOCKED");
      const owned = uniqueOwned([journal.candidate, journal.previous?.selection]);
      for (const candidate of owned) await recoveryContext(operation).ensureUnloaded(candidate);
      await capacity.assertConfig({ token: operation.token, signal: operation.controller.signal }); await stageEmptyPreset({ dataRoot, signal: controller.signal }); await capacity.assertConfig({ token: operation.token, signal: operation.controller.signal }); await router.reloadModels({ signal: controller.signal });
      const observation = await observePhysical(owned);
      for (const candidate of owned) { const row = observation.byId.get(candidate.routerId); if (row && ["loaded", "sleeping", "loading", "downloading"].includes(row.status.value)) fail("LOCAL_MODEL_TRANSACTION_BLOCKED"); }
      await getPi().refresh(); for (const candidate of owned) if (getPi().getProjectedModel(candidate.routerId)) fail("LOCAL_MODEL_TRANSACTION_BLOCKED");
      const after = await readState();
      if (after.selectionSnapshot.sha256 !== before.selectionSnapshot.sha256 || after.journalSnapshot.sha256 !== before.journalSnapshot.sha256) fail("LOCAL_MODEL_TRANSACTION_BLOCKED");
      return after.selectionSnapshot;
    }
  });

  function intentFromLease(operation, evidence) {
    return { file: evidence.facts.canonicalFile, profile: operation.profile, fileFactDigest: fileFactDigest(evidence.facts), devices: [...operation.lease.selectedDeviceIds], artifactIdentity: artifacts.llama.artifactId, piArtifactIdentity: artifacts.pi.artifactId, recovery: { devices: stableRecoveryDevices(evidence.devices) } };
  }
  async function publishPhase(operation, value, patch = {}) { check(operation); operation.journal = { ...operation.journal, ...patch, phase: value }; await publishJournal(operation.journal); check(operation); }
  async function forward(operation) {
    try {
      if (operation.previousReady) {
        await publishPhase(operation, "PREVIOUS_UNLOAD_SENT");
        await recoveryContext(operation).ensureUnloaded(operation.previousReady.candidate, operation.previousReady.handle,
          onPreviousUnload(operation));
        check(operation);
      } else { await observeOwnedModels({ router, owned: [], signal: operation.controller.signal }); check(operation); }
      await publishPhase(operation, "PREVIOUS_UNLOADED"); model = { ...model, message: ui("model.preparing") };
      const fitted = await during(operation, "FITTING", () => fitCycleBSelection({ facts: operation.facts, profile: operation.profile, devices: operation.devices, selectedDeviceIds: operation.lease.selectedDeviceIds, runFit, runFacts, payloadPid, intent: { basis: "CP", context: operation.context, stored: false, expectedProjector: operation.lease.expectedProjector, reuseFit: operation.reuseFit }, capacity, token: operation.token, signal: operation.controller.signal })); check(operation);
      const qualified = { v: 1, file: operation.facts.canonicalFile, fileFactDigest: fileFactDigest(operation.facts), profile: operation.profile, context: fitted.context, devices: [...operation.lease.selectedDeviceIds], fitOutputDigest: fitted.fitOutputDigest, artifactIdentity: artifacts.llama.artifactId };
      const execution = operation.execution ?? await resolveForwardExecution({ operation, fitted, artifacts, payloadPid, resolveQualification: executionQualification, check });
      const selection = await buildFittedSelection({ qualified, execution, fitArgs: fitted.fitArgs, artifacts, operation, rememberedModels });
      check(operation);
      const candidate = { ...selection, deviceNames: operation.lease.selectedDeviceIds.map((id) => operation.devices.find((device) => device.id === id).name) };
      // The qualified 256MiB execution envelope is part of this transaction's
      // live resource picture before a preset or native load can be touched.
      // It remains reserved until the forward/rollback path has reached its
      // coherent physical terminal state.
      await reserveExecutionExtra(operation, candidate, execution, fitted.qualification);
      const preexistingRows = (await observePhysical([candidate, ...(operation.previousReady ? [operation.previousReady.candidate] : [])])).rows; check(operation);
      assertRouterIdentityOwnership({ candidate, rows: preexistingRows, selection: operation.journal.previous.selection, journal: operation.journal });
      operation.candidate = candidate; await publishPhase(operation, "CANDIDATE_FIT_COMPLETE", { candidate: selection });
      operation.handle = await aliases.prepare({ signal: operation.controller.signal, transactionId: operation.transactionId, facts: operation.facts, expectedProjector: fitted.qualification?.snapshot?.projector?.file ?? null }); check(operation);
      try { await capacity.assertConfig({ token: operation.token, signal: operation.controller.signal }); operation.preset = await stageCandidatePreset({ dataRoot, candidate, aliasHandle: operation.handle, signal: operation.controller.signal }); effects.presetReplaced = true; effects.presetVerified = true; }
      catch (error) { effects.presetReplaced = Boolean(error.presetReplaced || error.atomicFileEffects?.renamed); effects.presetVerified = false; throw error; }
      await publishPhase(operation, "CANDIDATE_PRESET_STAGED");
      await capacity.assertConfig({ token: operation.token, signal: operation.controller.signal }); await reloadCandidate({ router, candidate, aliasHandle: operation.handle, signal: operation.controller.signal }); check(operation); await publishPhase(operation, "CANDIDATE_CATALOGUE_RELOADED");
      const current = await assertCycleBFitInputsCurrent({ facts: operation.facts, profile: operation.profile, devices: operation.devices, selectedDeviceIds: operation.lease.selectedDeviceIds, runFacts, payloadPid, intent: { basis: "CP", context: operation.context }, capacity, token: operation.token, qualification: fitted.qualification, stage: "PRE_LOAD", signal: operation.controller.signal }); check(operation); await aliases.validate(operation.handle, current.facts); check(operation);
      await publishPhase(operation, "CANDIDATE_LOAD_SENT");
      await capacity.assertConfig({ token: operation.token, signal: operation.controller.signal });
      await during(operation, "LOADING", () => ensureOwnedLoaded({ router, candidate, aliasHandle: operation.handle, signal: operation.controller.signal })); check(operation);
      const loadedCurrent = await assertCycleBFitInputsCurrent({ facts: operation.facts, profile: operation.profile, devices: operation.devices, selectedDeviceIds: operation.lease.selectedDeviceIds, runFacts, payloadPid, intent: { basis: "CP", context: operation.context }, capacity, token: operation.token, qualification: fitted.qualification, stage: "POST_LOAD", signal: operation.controller.signal }); check(operation);
      await aliases.validate(operation.handle, loadedCurrent.facts); check(operation);
      await publishPhase(operation, "CANDIDATE_LOADED");
      await during(operation, "CONNECTING", () => getPi().refresh()); check(operation);
      const projected = exactPi(candidate);
      await publishPhase(operation, "PI_PROJECTED");
      await publishPhase(operation, "SELECTION_COMMITTING");
      const bytes = serializeSelection(selection); let replaced;
      try { replaced = await during(operation, "SAVING", () => atomicReplaceFile(paths.selection, bytes, { signal: operation.controller.signal })); }
      catch (error) { effects.selectionReplaced = Boolean(error.atomicFileEffects?.renamed); effects.selectionVerified = Boolean(error.atomicFileEffects?.readbackVerified); throw error; }
      effects.selectionReplaced = replaced.renamed;
      if (!Buffer.from(await readFile(paths.selection)).equals(bytes)) fail("PHASE3_CYCLE_C_SELECTION_READBACK_FAILED");
      effects.selectionVerified = true; check(operation);
      await publishPhase(operation, "COMMITTED");
      const rows = (await observePhysical([candidate, ...(operation.previousReady ? [operation.previousReady.candidate] : [])])).rows; check(operation);
      assertRouterIdentityOwnership({ candidate, rows, selection, journal: operation.journal });
      assertCandidateCatalogue({ rows, candidate, aliasHandle: operation.handle, requireLoaded: true });
      exactPi(candidate);
      await aliases.validate(operation.handle, current.facts);
      await verifySelection(bytes);
      if (!Buffer.from(await readFile(paths.preset)).equals(operation.preset.bytes)) fail("PHASE3_CYCLE_C_FINAL_COHERENCE_FAILED");
      const terminalCurrent = await assertCycleBFitInputsCurrent({ facts: operation.facts, profile: operation.profile, devices: operation.devices, selectedDeviceIds: operation.lease.selectedDeviceIds, runFacts, payloadPid, intent: { basis: "CP", context: operation.context }, capacity, token: operation.token, qualification: fitted.qualification, stage: "POST_LOAD", signal: operation.controller.signal }); check(operation); await aliases.validate(operation.handle, terminalCurrent.facts); exactPi(candidate);
      await recoveryContext(operation).removeAbandoned(operation.handle); operation.previousReady = undefined; check(operation); await clearJournal(); check(operation);
      const reasoning = await qualifyForReady(operation, candidate, projected);
      // R2 C1-F04: the awaited qualification held across a possible
      // retirement; a stale success must not publish READY on a retired
      // transaction.
      check(operation);
      await remember(candidate, fitted.qualification);
      check(operation);
      publishReady({ candidate, reuseFit: fitted.reuseFit, handle: operation.handle, facts: terminalCurrent.facts, projected, reasoning }); active = undefined;
    } catch (error) {
      failure = error;
      if (operation.reconfigure) {
        const rawCode = error?.code || error?.message;
        const code = typeof rawCode === "string" && /^[A-Za-z][A-Za-z0-9_]+$/.test(rawCode) ? rawCode : error?.name || "MIRAGE_RECONFIGURE_FAILED";
        const location = error?.stack?.split("\n")[1]?.trim() || "unknown";
        try { process.stderr.write(`MIRA_DIAGNOSTIC code=${code} stage=${phase} ${location}\n`); } catch { /* diagnostics are isolated */ }
      }
      if (retiring || operation.generation !== generation || operation.controller.signal.aborted) return;
      if (effects.journalUnlinked && !effects.journalAbsenceVerified) {
        setBlocked(error);
        active = undefined;
        return;
      }
      try {
        const state = await readState();
        if (state.journalSnapshot.kind === "absent") await cleanupSelectionTemps({ dataRoot, signal: controller.signal });
        await recoverSelection(recoveryContext(operation), error);
      } catch (recoveryError) {
        error.cleanupErrors = [...(error.cleanupErrors || []), recoveryError]; setBlocked(recoveryError);
      } finally { active = undefined; }
      if (operation.reconfigure) throw error;
    } finally {
      // A blocked/unsettled recovery is still using the qualified envelope as
      // an exclusion.  It is released only once a coherent ready terminal
      // state exists; retaining it is deliberate cleanup debt, not a leak
      // hidden by the transaction finally block.
      if (!blocked && ready) releaseExecutionExtra(operation);
    }
  }

  const exactCurrent = (operation, snapshot, evidence) => exactCurrentSelection({ operation, snapshot, evidence, ready, artifacts, payloadPid, executionQualification, check, executionForIntent, targetOnlyExecution, readJournal: () => readJournalSnapshot({ dataRoot, signal: operation.controller.signal }), observePhysical, assertOwnership: assertRouterIdentityOwnership, assertCatalogue: assertCandidateCatalogue, aliases, exactPi, matchesIntent: matchesSelectionIntent, stableDevices: stableRecoveryDevices });
  async function admit(operation, body, metadata) {
    let detach;
    try {
      const selectedLease = lease;
      if (!selectedLease || selectedLease.consumed || typeof metadata.lease !== "string" || metadata.lease !== selectedLease.token || metadata.incarnationId !== incarnationId || (!operation.startup && metadata.uiRevision !== revision()) || metadata.uiRevision !== selectedLease.uiRevision || !body || Object.keys(body).sort().join(",") !== "file,profile" || body.file !== selectedLease.facts.canonicalFile || typeof body.profile !== "string" || !selectedLease.profiles.some((item) => item.id === body.profile && item.available)) return rejection(409, "PHASE3_CYCLE_B_SELECTION_STALE");
      const leasedProfile = selectedLease.profiles.find((item) => item.id === body.profile && item.available === true);
      if (!leasedProfile || !Number.isSafeInteger(leasedProfile.context) || leasedProfile.context <= 0 || leasedProfile.context % 256 !== 0) return rejection(409, "PHASE3_CYCLE_B_SELECTION_STALE");
      operation.lease = selectedLease; operation.profile = leasedProfile.id.startsWith("fixed-") ? "everyday" : leasedProfile.id; operation.context = leasedProfile.context;
      const abort = () => operation.controller.abort(metadata.signal?.reason); if (metadata.signal?.aborted) abort(); else metadata.signal?.addEventListener("abort", abort, { once: true }); detach = () => metadata.signal?.removeEventListener("abort", abort);
      let evidence = await assertCycleBFitInputsCurrent({ facts: selectedLease.facts, profile: operation.profile, devices: selectedLease.devices, selectedDeviceIds: selectedLease.selectedDeviceIds, runFacts, payloadPid, intent: { basis: "CP", context: operation.context, expectedProjector: selectedLease.expectedProjector }, capacity, token: operation.token, stage: "IDENTITY", signal: operation.controller.signal }); check(operation);
      operation.executionIntent = captureExecutionIntent ? captureExecutionIntent(targetKeyFor(fileFactDigest(evidence.facts))) : null;
      operation.executionIntent?.assertCurrent?.();
      let state = await readState(); check(operation); let superseding = false;
      if (operation.upgradeSnapshot && (state.journalSnapshot.kind !== "absent" || !operation.upgradeSnapshot.equals(state.selectionSnapshot.raw)))
        fail("PHASE3_CYCLE_C_PREFLIGHT_CHANGED");
      const checkLease = () => {
        check(operation);
        if (lease !== selectedLease || (!operation.startup && revision() !== selectedLease.uiRevision)) fail("PHASE3_CYCLE_B_SELECTION_STALE");
      };
      if (state.journalSnapshot.kind === "absent") {
        const current = await exactCurrent(operation, state.selectionSnapshot, evidence);
        checkLease();
        if (current) return response(200, state.selectionSnapshot.selection, false);
        await planning.suspend(operation);
      }
      // With a journal, recovery owns the router state. Preflight uses the
      // capacity actually available until prepareSupersession reconciles it.
      const preflight = await capacity.qualifyExact({ expectedProjector: selectedLease.expectedProjector, reuseFit: selectedLease.reuseFit, facts: evidence.facts, devices: evidence.devices, selectedDeviceIds: selectedLease.selectedDeviceIds, context: operation.context, stored: false, token: operation.token, signal: operation.controller.signal });
      operation.qualification = preflight.qualification; operation.reuseFit = preflight.reuseFit;
      checkLease();
      if (state.journalSnapshot.kind !== "absent") {
        operation.executionIntent?.assertCurrent?.();
        const result = await prepareSupersession(recoveryContext(operation), operation);
        state = await readState();
        if (result.state === "blocked") { state = { ...state, selectionSnapshot: await recoveryContext(operation).prepareBlockedSupersession() }; superseding = true; }
        else if (state.journalSnapshot.kind !== "absent") fail("LOCAL_MODEL_TRANSACTION_BLOCKED");
      }
      const refreshPreflight = () => assertCycleBFitInputsCurrent({ facts: selectedLease.facts, profile: operation.profile, devices: selectedLease.devices, selectedDeviceIds: selectedLease.selectedDeviceIds, runFacts, payloadPid, intent: { basis: "CP", context: operation.context }, capacity, token: operation.token, qualification: operation.qualification, stage: "PRE_LOAD", signal: operation.controller.signal });
      evidence = await refreshPreflight(); checkLease();
      const previous = superseding ? previousFromSnapshot(state.selectionSnapshot, false) : await planning.capturePrevious(state.selectionSnapshot, evidence, operation);
      evidence = await refreshPreflight(); checkLease();
      const finalState = await readState(); checkLease();
      for (const key of ["selectionSnapshot", "journalSnapshot"]) {
        const before = state[key], after = finalState[key];
        if (before.kind !== after.kind || (before.raw === null ? after.raw !== null : !after.raw || !before.raw.equals(after.raw))) fail("PHASE3_CYCLE_C_PREFLIGHT_CHANGED");
      }
      operation.executionIntent?.assertCurrent?.();
      selectedLease.consumed = true; operation.consumed = true; operation.facts = evidence.facts; operation.devices = evidence.devices; operation.previousReady = superseding ? undefined : ready; clearReady(); effects = freshEffects(); failure = null; operation.transactionId = randomUUID(); active = operation;
      model = { state: "loading", file: body.file, context: operation.context, message: ui("model.preparing") };
      operation.journal = { v: 3, transactionId: operation.transactionId, mode: "SELECT", phase: "PREPARED", previous, intent: intentFromLease(operation, evidence), candidate: null, lastError: null };
      await publishJournal(operation.journal); check(operation); operation.planningRelease?.transfer(); phase = "PREPARED"; detach(); detach = undefined; operation.background = track(forward(operation)); return response(202, operation.journal.intent, true);
    } catch (error) {
      if (!await planning.restoreAfterFailure(operation,error)) return rejection(500,"MIRA_LOCAL_CLEANUP_PENDING");
      if (operation.consumed && !operation.background && !operation.planningRecovered) {
        failure = error;
        if (retiring || operation.generation !== generation || operation.controller.signal.aborted) { if (active === operation) active = undefined; return rejection(500, error.message || "PHASE3_CYCLE_C_SELECTION_FAILED"); }
        try {
          const actual = await readState();
          if (actual.journalSnapshot.kind === "absent") {
            await cleanupSelectionTemps({ dataRoot, signal: controller.signal });
            const preserved = operation.journal ? await recoveryContext(operation).tryReusePrevious(operation.journal, error, { clear: false }) : null;
            // R03-C: await the async ready transition before releasing recovery ownership.
            if (preserved) await recoveryContext(operation).setReady(preserved, error); else setError(error);
          } else if (actual.journalSnapshot.journal?.transactionId !== operation.transactionId) setBlocked(error);
          else await recoverSelection(recoveryContext(operation), error);
        } catch (recoveryError) { error.cleanupErrors = [...(error.cleanupErrors || []), recoveryError]; setBlocked(recoveryError); }
        if (active === operation) active = undefined;
      }
      return rejection(operation.consumed ? 500 : 409, error.message || "PHASE3_CYCLE_C_SELECTION_FAILED");
    }
    finally { detach?.(); if (admission === operation) admission = undefined; if (!operation.background) operation.detachRetire(); }
  }

  async function applyExecutionIntent(input, signal) {
    if (!input || Object.keys(input).sort().join(",") !== "execution,expectedGeneration,expectedSelectionDigest,receipt,targetKey" || typeof input.targetKey !== "string" || !/^[a-f0-9]{64}$/.test(input.targetKey) || typeof input.expectedSelectionDigest !== "string" || !/^[a-f0-9]{64}$/.test(input.expectedSelectionDigest) || !Number.isSafeInteger(input.expectedGeneration) || input.expectedGeneration < 0) fail("MIRAGE_EXECUTION_INTENT_INVALID");
    const execution = normalizeExecutionConfig(input.execution);
    if (!sameReceipt(execution.intentReceipt, input.receipt) || input.receipt?.owner !== "mirage" || input.receipt.targetKey !== input.targetKey) fail("MIRAGE_EXECUTION_INTENT_INVALID");
    if (retiring || admission || active || blocked || !ready || model.state !== "ready") fail("LOCAL_MODEL_TRANSACTION_BUSY");
    const preflightReady = ready, preflightGeneration = targetGeneration;
    if (targetKeyFor(preflightReady.candidate.fileFactDigest) !== input.targetKey || preflightReady.candidate.qualifiedSelectionDigest !== input.expectedSelectionDigest || preflightGeneration !== input.expectedGeneration) fail("MIRAGE_STALE");
    // An enabled receipt is not executable merely because its shape is valid:
    // prove its exact current H basis and immutable record before the
    // reconfiguration adapter can create PREPARED state or unload anything.
    await validateCurrentExecution({
      execution,
      candidate: preflightReady.candidate,
      payloadPid,
      signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
      resolveQualification: executionQualification,
      assertCurrent() {
        if (retiring || admission || active || blocked || ready !== preflightReady || targetGeneration !== preflightGeneration ||
          targetKeyFor(preflightReady.candidate.fileFactDigest) !== input.targetKey ||
          preflightReady.candidate.qualifiedSelectionDigest !== input.expectedSelectionDigest) {
          fail("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
        }
      },
    });
    return track(runSelectionReconfigure({
      captureReady() {
        if (retiring || admission || active || blocked || !ready || model.state !== "ready") fail("LOCAL_MODEL_TRANSACTION_BUSY");
        const captured = ready, capturedGeneration = targetGeneration;
        if (targetKeyFor(captured.candidate.fileFactDigest) !== input.targetKey || captured.candidate.qualifiedSelectionDigest !== input.expectedSelectionDigest || capturedGeneration !== input.expectedGeneration) fail("MIRAGE_STALE");
        return Object.freeze({ captured, capturedGeneration });
      },
      assertCurrent(captured) {
        if (retiring || admission || blocked || ready !== captured.captured || targetGeneration !== captured.capturedGeneration ||
          targetKeyFor(captured.captured.candidate.fileFactDigest) !== input.targetKey ||
          captured.captured.candidate.qualifiedSelectionDigest !== input.expectedSelectionDigest) fail("MIRAGE_STALE");
      },
      acquire: () => capacity.acquire("reconfigure"),
      async release(token, operation) {
        operation?.detachSignal?.(); operation?.detachRetire?.();
        if (active === operation) active = undefined;
        operation?.storedQualifications?.clear();
        if (operation) operation.qualification = undefined;
        await capacity.release(token);
      },
      async begin(captured, token, retain) {
        const operation = { generation, controller: new AbortController(), execution, reconfigure: true, token };
        retain(operation);
        const retire = () => operation.controller.abort(controller.signal.reason);
        controller.signal.addEventListener("abort", retire, { once: true });
        operation.detachRetire = () => controller.signal.removeEventListener("abort", retire);
        const abort = () => operation.controller.abort(signal?.reason);
        if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
        operation.detachSignal = () => signal?.removeEventListener("abort", abort);
        const state = await readState(); check(operation);
        const readyCandidate = captured.captured;
        if (state.journalSnapshot.kind !== "absent" || state.selectionSnapshot.kind !== "valid" ||
          !state.selectionSnapshot.raw.equals(serializeSelection(readyCandidate.candidate))) fail("MIRAGE_STALE");
        // Recovery stores stable device identity, not live free memory. Obtain
        // actual vendor observations before fitting a reconfiguration.
        const devices = await readCycleADevices({ runFacts, signal: operation.controller.signal });
        check(operation);
        if (JSON.stringify(stableRecoveryDevices(devices)) !== JSON.stringify(readyCandidate.candidate.recovery.devices)) fail("MIRAGE_STALE");
        if (readyCandidate.candidate.v < 2 || !readyCandidate.facts || readyCandidate.candidate.devices.some(id => !devices.some(device => device.id === id))) fail("MIRAGE_EXECUTION_INTENT_INVALID");
        operation.lease = { selectedDeviceIds: [...readyCandidate.candidate.devices], expectedProjector: loadedProjector(readyCandidate.handle) }; operation.reconfigureFit = operation.reuseFit = readyCandidate.reuseFit;
        operation.profile = readyCandidate.candidate.profile; operation.context = readyCandidate.candidate.context;
        operation.facts = readyCandidate.facts; operation.devices = devices; operation.previousReady = readyCandidate;
        const evidence = { facts: operation.facts, devices: operation.devices };
        await planning.suspend(operation);
        const previous = await planning.capturePrevious(state.selectionSnapshot, evidence, operation); check(operation);
        effects = freshEffects(); failure = null; operation.transactionId = randomUUID(); active = operation; clearReady();
        model = { state: "loading", file: readyCandidate.candidate.file, context: readyCandidate.candidate.context, message: ui("model.preparing") };
        operation.journal = { v: 3, transactionId: operation.transactionId, mode: "RECONFIGURE", phase: "PREPARED", previous, intent: intentFromLease(operation, evidence), candidate: null, lastError: null };
        await publishJournal(operation.journal); check(operation); operation.planningRelease?.transfer();
        return operation;
      },
      run: operation => track(forward(operation)),
      finish(operation) {
        if (!ready || ready.candidate.execution?.intentReceipt?.owner !== "mirage" || !sameReceipt(ready.candidate.execution.intentReceipt, input.receipt)) fail("MIRAGE_EXECUTION_NOT_APPLIED");
        return Object.freeze({ targetKey: input.targetKey, selectionDigest: ready.candidate.qualifiedSelectionDigest, generation: targetGeneration, execution: ready.candidate.execution });
      },
      async recover(operation, error) {
        if (!await planning.restoreAfterFailure(operation,error)) throw error;
        if (operation.planningRecovered) return;
        // A retained operation may fail while begin is publishing PREPARED.
        // Recover through this same owner before release can clear active or
        // return the reconfigure token to another transaction.
        if (!operation.journal || active !== operation) return;
        failure = error;
        if (retiring || operation.generation !== generation || operation.controller.signal.aborted) return;
        try {
          const actual = await readState();
          if (actual.journalSnapshot.kind === "absent") {
            await cleanupSelectionTemps({ dataRoot, signal: controller.signal });
            const preserved = await recoveryContext(operation).tryReusePrevious(operation.journal, error, { clear: false });
            // R03-C: prior restore awaits the async ready transition (R2 gate).
            if (preserved) await recoveryContext(operation).setReady(preserved, error);
            else setError(error);
            return;
          }
          if (actual.journalSnapshot.journal?.transactionId !== operation.transactionId) {
            setBlocked(error);
            return;
          }
          await recoverSelection(recoveryContext(operation), error);
        } catch (recoveryError) {
          error.cleanupErrors = [...(error.cleanupErrors || []), recoveryError];
          setBlocked(recoveryError);
          throw recoveryError;
        }
      },
    }));
  }

  const readExecutionBasis = ({ targetKey, selectionDigest, generation: expectedGeneration } = {}) => readCurrentExecutionBasis({ targetKey, selectionDigest, expectedGeneration, capture: ({ targetKey, selectionDigest, expectedGeneration }) => {
    if (retiring || !ready || active || admission || !/^[a-f0-9]{64}$/.test(targetKey || "") || targetKey !== targetKeyFor(ready.candidate.fileFactDigest) || selectionDigest !== ready.candidate.qualifiedSelectionDigest || expectedGeneration !== targetGeneration || !ready.facts) return null;
    return Object.freeze({ candidate: ready.candidate, ready, targetKey, selectionDigest, expectedGeneration });
  }, assertCurrent: captured => { if (retiring || ready !== captured.ready || active || admission || targetKeyFor(captured.candidate.fileFactDigest) !== captured.targetKey || captured.candidate.qualifiedSelectionDigest !== captured.selectionDigest || targetGeneration !== captured.expectedGeneration) fail("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE"); }, payloadPid, signal: controller.signal, artifacts });

  const use = createSelectionUse({ view: () => ({ retiring, blocked, active, admission, ready, model, qualificationGate, targetGeneration }), exactPi, getPi, capacity, visibleModel, setBlocked });
  function issueLease({ expectedProjector, reuseFit, facts, devices, selectedDeviceIds, topology, ownedMemory, profiles, basis = "CP" }) { if (retiring) fail("PHASE3_CYCLE_C_RETIRED"); lease = { expectedProjector, reuseFit, token: randomBytes(32).toString("base64url"), facts, devices, selectedDeviceIds: [...selectedDeviceIds], topology, ownedMemory, basis, profiles: profiles.map(({ id, context, available }) => Object.freeze({ id, context, available: available === true })), uiRevision: revision(), consumed: false }; return { selectionLease: lease.token, incarnationId, uiRevision: lease.uiRevision }; }
  return {
    get failure() { return failure; }, get phase() { return phase; }, get effects() { return Object.freeze({ ...effects }); },
    canBindExecutionIntent() { return !retiring && !admission && !active; },
    bindExecutionQualification(resolve) {
      if (retiring || admission || active || executionQualification || typeof resolve !== "function") {
        fail("MIRA_COMPOSITION_NOT_BOUND");
      }
      executionQualification = resolve;
    },
    async disconnect(identity) {
      if (!ready || retiring || blocked || active || admission || qualificationGate ||
          conversationSelectionIdentity(ready.candidate) !== identity) fail("LOCAL_MODEL_TRANSACTION_BUSY");
      const previous = ready;
      const token = capacity.acquire("selection");
      const operation = { generation, controller, token, previousReady: previous };
      active = operation;
      lease = undefined;
      try {
        await track(disconnectSelection({
          context: recoveryContext(operation), previous, selectionBytes: serializeSelection(previous.candidate),
          forget: () => durableUnlink(paths.selection, { signal: controller.signal })
        }));
        capacity.clearPrimaryResourceBasis(token);
      } catch (error) {
        if (!retiring) setBlocked(error);
        throw error;
      } finally {
        active = undefined;
        await capacity.release(token);
      }
    },
    rememberedModels, readExecutionBasis, planProfiles: planning.planProfiles,
    issueLease,
    admitSelection(body, metadata = {}) {
      if (retiring) return Promise.resolve(rejection(409, "PHASE3_CYCLE_C_RETIRED"));
      if (admission || active) return Promise.resolve(rejection(409, "LOCAL_MODEL_TRANSACTION_BUSY"));
      const operation = { generation, controller: new AbortController() };
      try { operation.token = capacity.acquire("selection"); } catch (error) { return Promise.resolve(rejection(409, error.message)); }
      const retire = () => operation.controller.abort();
      controller.signal.addEventListener("abort", retire, { once: true });
      operation.detachRetire = () => controller.signal.removeEventListener("abort", retire);
      admission = operation;
      const result = track(admit(operation, body, metadata));
      track((async () => {
        try { await result; await operation.background; }
        finally { operation.storedQualifications?.clear(); operation.qualification = undefined; operation.detachRetire(); await capacity.release(operation.token); }
      })()).catch(() => {});
      return result;
    },
    recoverStartup() {
      const operation = { generation, controller: new AbortController(), startup: true };
      return track(runStartupRecovery({ startup, artifacts, restoreGpuIds, rememberedModels, operation, signal: controller.signal, capacity,
        begin() { check(operation); if (admission || active) fail("LOCAL_MODEL_TRANSACTION_BUSY"); active = operation; },
        finish() { if (active === operation) active = undefined; },
        recover: refitJournal => recoverSelection(recoveryContext(operation), undefined, { refitJournal }), readState, runFacts, issueLease, admit,
        modelState: visibleModel, reject: error => { if (!retiring && !blocked) setError(error); }
      }));
    },
    beginRetire() { if (retiring) return; retiring = true; unbindCapacityIdle?.(); idleListener = undefined; generation++; lease = undefined; clearReady(); qualificationGate = null; phase = "RETIRED"; controller.abort(new DOMException("PHASE3_CYCLE_C_RETIRED", "AbortError")); model = { ...model, state: "error", error: ui("model.statusUnavailable") }; },
    captureTargetUse: use.captureTargetUse,
    captureAccelerationState: use.captureAccelerationState,
    bindAccelerationIdle(callback) { if (typeof callback !== "function" || idleListener) fail("MIRA_ACCELERATION_IDLE_BINDING_INVALID"); idleListener = callback; notifyIdle(); let live = true; return () => { if (live && idleListener === callback) idleListener = undefined; live = false; }; },
    applyExecutionIntent,
    async quiesce() { while (pending.size) await Promise.allSettled([...pending]); },
    failStartupRecovery(error) { if (!retiring) setBlocked(error); },
    modelState() { return visibleModel(); },
    projectTarget: use.projectTarget,
    modelTargets: use.modelTargets
  };
}
