import { reserveDiagnostic } from "./reserve-diagnostic.mjs";
import { randomUUID } from "node:crypto";
import { serializeSelection } from "./selection-state.mjs";
import { serializeCandidatePreset } from "./selection-router.mjs";
import { serializeJournal, previousFromSnapshot } from "./selection-journal.mjs";

const codeOf = (error) => reserveDiagnostic(error) ?? (/^[A-Z0-9_]{1,128}$/.test(error?.message || "") ? error.message : "PHASE3_CYCLE_C_RECOVERY_FAILED");
const sameRaw = (actual, expected) => actual?.kind === expected?.kind && (actual?.raw === null ? expected?.raw === null : actual?.raw && expected?.raw && Buffer.from(actual.raw).equals(expected.raw));
const sameJournal = (actual, expected) => actual?.v === expected?.v && actual?.transactionId === expected?.transactionId && actual?.mode === expected?.mode && JSON.stringify(actual?.candidate) === JSON.stringify(expected?.candidate) && JSON.stringify(actual?.previous) === JSON.stringify(expected?.previous) && JSON.stringify(actual?.intent) === JSON.stringify(expected?.intent);

async function guardFailure(context, selectionSnapshot, journal, decisions, { journalAbsent = false } = {}) {
  const state = await context.readState();
  context.check();
  if (!sameRaw(state.selectionSnapshot, selectionSnapshot) || (journalAbsent ? state.journalSnapshot.kind !== "absent" : !sameJournal(state.journalSnapshot.journal, journal)) || !decisions.includes(state.classification.decision)) throw new Error("LOCAL_MODEL_TRANSACTION_BLOCKED");
  return state.journalSnapshot.journal;
}

function intentFromSelection(selection) {
  return {
    file: selection.file,
    profile: selection.profile,
    fileFactDigest: selection.fileFactDigest,
    devices: [...selection.devices],
    artifactIdentity: selection.artifactIdentity,
    piArtifactIdentity: selection.piArtifactIdentity,
    recovery: selection.v >= 2 ? selection.recovery : { devices: [] }
  };
}

function restoreJournal(snapshot) {
  return {
    v: snapshot.selection.v === 3 ? 3 : 2,
    transactionId: randomUUID(),
    mode: "RESTORE_COMMITTED",
    phase: "COMMITTED",
    previous: previousFromSnapshot(snapshot, true),
    intent: intentFromSelection(snapshot.selection),
    candidate: snapshot.selection,
    lastError: null
  };
}

// Recovery uses the transaction owner's one qualified-record path.  Keeping
// this named boundary prevents a recovery branch from bypassing the current
// execution-qualification callback that `context.qualify` carries.
async function qualifyForRecovery(context, snapshot) {
  const qualified = await context.qualify(snapshot.selection, snapshot.raw);
  if (!qualified?.candidate) throw new Error("PHASE3_CYCLE_C_SELECTION_NONRESTORABLE");
  return qualified;
}

async function restoreCommitted(context, snapshot, existing, refitJournal) {
  const journal = existing ?? restoreJournal(snapshot);
  let qualified;
  try {
    await guardFailure(context,snapshot,journal,["COMMITTED","COMMITTED_COMPAT"],{journalAbsent:!existing});
    await context.ensureUnloaded(snapshot.selection);
  } catch (error) { context.setBlocked(error); return {state:"blocked",decision:"COMMITTED",error}; }
  if (!existing) {
    try { qualified = await qualifyForRecovery(context, snapshot); }
    catch (error) {
      try { await guardFailure(context, snapshot, journal, ["COMMITTED", "COMMITTED_COMPAT"], { journalAbsent: true }); }
      catch (guardError) { error.cleanupErrors = [...(error.cleanupErrors || []), guardError]; context.setBlocked(error); return { state: "blocked", decision: "COMMITTED", error }; }
      if (error?.nonrestorable) { context.setError(error); return { state: "error", decision: "COMMITTED", error }; }
      context.setBlocked(error); return { state: "blocked", decision: "COMMITTED", error };
    }
  }
  try {
    if (!existing) await context.publishJournal(journal);
    qualified ??= await qualifyForRecovery(context, snapshot);
    context.check();
    let handle = context.candidateHandle?.(qualified.candidate);
    if (!handle) { handle = await context.aliases.prepare({ signal: context.signal, transactionId: journal.transactionId, facts: qualified.facts, expectedProjector: qualified.qualification?.snapshot?.projector?.file ?? null }); context.retainRecoveryHandle?.(qualified.candidate, handle); }
    context.check();
    await context.unloadDifferentBasis(qualified.candidate);
    const preset = await context.stageCandidate(qualified.candidate, handle);
    await context.reloadCandidate(qualified.candidate, handle);
    const beforeLoad = await context.recheck(snapshot.selection, snapshot.raw, "PRE_LOAD");
    await context.aliases.validate(handle, beforeLoad.facts);
    context.check();
    await context.ensureLoaded(qualified.candidate, handle);
    const requalified = await context.recheck(snapshot.selection, snapshot.raw, "POST_LOAD");
    await context.aliases.validate(handle, requalified.facts);
    await context.refreshPi({ connecting: true });
    const projected = context.exactPi(qualified.candidate);
    const terminal = await context.recheck(snapshot.selection, snapshot.raw, "POST_LOAD");
    await context.aliases.validate(handle, terminal.facts);
    await context.assertLoaded(qualified.candidate, handle);
    await context.verifySelection(snapshot.raw);
    await context.verifyPreset(preset.bytes);
    await context.removeAbandoned(handle);
    await context.clearJournal();
    // R03-C: the ready transition is now async (R2 gate); await it before
    // returning ready, releasing recovery ownership or reporting the target
    // current. Qualification rejection stays in this existing catch path.
    await context.setReady({ candidate: qualified.candidate, handle, facts: terminal.facts, projected });
    return { state: "ready", decision: "COMMITTED" };
  } catch (error) {
    try {
      const currentJournal = await guardFailure(context, snapshot, journal, ["COMMITTED", "COMMITTED_COMPAT"]);
      if (currentJournal.candidate) await context.ensureUnloaded(currentJournal.candidate);
      await context.stageEmpty(); await context.reloadEmpty(journal.candidate ? [journal.candidate] : []); await context.refreshPi(); context.assertNoProjection(journal.candidate ? [journal.candidate] : []); await context.verifySelection(snapshot.raw); await context.removeAbandoned();
      // Only a prior restore of the very same committed selection can settle
      // here. SELECT/RECONFIGURE and uncertain cleanup remain recovery-owned.
      if (refitJournal && !qualified && error.placementChanged === true &&
          existing?.mode === "RESTORE_COMMITTED" && existing.phase === "FORWARD_BLOCKED") {
        const latest = await context.readState();
        context.check();
        if (latest.journalSnapshot.sha256 !== refitJournal || latest.classification.decision !== "COMMITTED" ||
            !sameRaw(latest.selectionSnapshot, snapshot)) throw new Error("PHASE3_CYCLE_C_PREFLIGHT_CHANGED");
        await context.clearJournal();
        return { state: "error", decision: "COMMITTED", error, restoreSettled: true };
      }
      if (currentJournal.v >= 2) await context.publishJournal({ ...currentJournal, phase: "FORWARD_BLOCKED", lastError: codeOf(error) });
    } catch (cleanupError) { error.cleanupErrors = [...(error.cleanupErrors || []), cleanupError]; }
    context.setBlocked(error);
    return { state: "blocked", decision: "COMMITTED", error };
  }
}

async function safeEmpty(context, journal, reason, snapshot = context.snapshotFromPrevious(journal?.previous), stagedRecovery) {
  try {
    const owned = [];
    // A v1 PREPARED candidate is only an intent subset; it has no qualified
    // router identity and must never be inferred as an owned native target.
    if (journal?.v >= 2 && journal.candidate) owned.push(journal.candidate);
    if (journal?.previous?.selection) owned.push(journal.previous.selection);
    for (const candidate of owned.filter((item, index) => owned.findIndex((other) => other.routerId === item.routerId) === index)) {
      const staged = stagedRecovery?.candidate;
      const handle = staged && context.sameBasisCandidate(staged, candidate) ? stagedRecovery.handle : undefined;
      await context.ensureUnloaded(candidate, handle);
    }
    await context.stageEmpty();
    await context.reloadEmpty(owned);
    await context.refreshPi();
    context.assertNoProjection(owned);
    await context.verifyPrevious(journal?.previous);
    await context.removeAbandoned();
    if (journal?.v >= 2) await context.publishJournal({ ...journal, phase: "ROLLBACK_COMPLETE", lastError: codeOf(reason) });
    await context.clearJournal();
    context.setError(reason);
    return { state: "error", decision: "PRIOR" };
  } catch (error) {
    try { const currentJournal = await guardFailure(context, snapshot, journal, ["PRIOR", "PRIOR_COMPAT"]); if (currentJournal.v >= 2) await context.publishJournal({ ...currentJournal, phase: "ROLLBACK_BLOCKED", lastError: codeOf(reason || error) }); }
    catch (guardError) { error.cleanupErrors = [...(error.cleanupErrors || []), guardError]; }
    context.setBlocked(error);
    return { state: "blocked", decision: "AMBIGUOUS", error };
  }
}

async function restorePrevious(context, journal, reason) {
  const snapshot = context.snapshotFromPrevious(journal.previous);
  let stagedRecovery;
  try {
    context.setRestoring(snapshot.selection);
    await context.publishJournal({ ...journal, phase: "ROLLBACK_BEGIN", lastError: codeOf(reason) });
    if (journal.candidate) {
      await context.publishJournal({ ...journal, phase: "FAILED_CANDIDATE_UNLOAD_SENT", lastError: codeOf(reason) });
      await context.ensureUnloaded(journal.candidate);
      await context.publishJournal({ ...journal, phase: "FAILED_CANDIDATE_UNLOADED", lastError: codeOf(reason) });
    }
    await context.ensureUnloaded(snapshot.selection);
    const qualified = await qualifyForRecovery(context, snapshot);
    const handle = await context.aliases.prepare({ signal: context.signal, transactionId: randomUUID(), facts: qualified.facts, expectedProjector: qualified.qualification?.snapshot?.projector?.file ?? null }); context.retainRecoveryHandle?.(qualified.candidate, handle);
    await context.unloadDifferentBasis(qualified.candidate);
    const preset = await context.stageCandidate(qualified.candidate, handle);
    stagedRecovery = { candidate: qualified.candidate, handle };
    await context.publishJournal({ ...journal, phase: "PREVIOUS_PRESET_RESTORED", lastError: codeOf(reason) });
    await context.reloadCandidate(qualified.candidate, handle);
    await context.publishJournal({ ...journal, phase: "PREVIOUS_LOAD_SENT", lastError: codeOf(reason) });
    const beforeLoad = await context.recheck(snapshot.selection, snapshot.raw, "PRE_LOAD");
    await context.aliases.validate(handle, beforeLoad.facts);
    context.check();
    await context.ensureLoaded(qualified.candidate, handle);
    await context.publishJournal({ ...journal, phase: "PREVIOUS_LOADED", lastError: codeOf(reason) });
    const current = await context.recheck(snapshot.selection, snapshot.raw, "POST_LOAD");
    await context.aliases.validate(handle, current.facts);
    await context.refreshPi();
    const projected = context.exactPi(qualified.candidate);
    await context.publishJournal({ ...journal, phase: "PREVIOUS_PI_PROJECTED", lastError: codeOf(reason) });
    await context.verifySelection(snapshot.raw);
    await context.verifyPreset(preset.bytes);
    const terminal = await context.recheck(snapshot.selection, snapshot.raw, "POST_LOAD");
    await context.aliases.validate(handle, terminal.facts);
    await context.assertLoaded(qualified.candidate, handle);
    await context.publishJournal({ ...journal, phase: "ROLLBACK_COMPLETE", lastError: codeOf(reason) });
    await context.removeAbandoned(handle);
    await context.clearJournal();
    // R03-C: await the async ready transition (R2 gate) before returning ready
    // or releasing recovery ownership.
    await context.setReady({ candidate: qualified.candidate, handle, facts: terminal.facts, projected }, reason);
    return { state: "ready", decision: "PRIOR" };
  } catch (error) {
    let currentJournal;
    try { currentJournal = await guardFailure(context, snapshot, journal, ["PRIOR", "PRIOR_COMPAT"]); }
    catch (guardError) { error.cleanupErrors = [...(error.cleanupErrors || []), guardError]; context.setBlocked(error); return { state: "blocked", decision: "PRIOR", error }; }
    if (error?.nonrestorable) return safeEmpty(context, currentJournal, reason, snapshot, stagedRecovery);
    try { if (currentJournal.v >= 2) await context.publishJournal({ ...currentJournal, phase: "ROLLBACK_BLOCKED", lastError: codeOf(reason || error) }); } catch (publishError) { error.cleanupErrors = [...(error.cleanupErrors || []), publishError]; }
    context.setBlocked(error);
    return { state: "blocked", decision: "PRIOR", error };
  }
}

// Planning unloaded the prior model but has not handed off to forward execution.
// If PREPARED publication fails, there is no new preset or selection to roll back.
// Reuse the qualified prior, without needing another rename on the failed medium.
export async function recoverAdmission(context, operation, reason) {
  const { journal, previousReady: prior, planningRelease } = operation;
  if (!operation.consumed || operation.background || !planningRelease?.unloaded || !prior ||
      planningRelease.previous !== prior || journal?.mode !== "SELECT" || journal.phase !== "PREPARED" ||
      journal.previous.kind !== "valid" || !journal.previous.restorable) return recoverSelection(context, reason);
  // Matching canonical bytes say nothing about a failed temp close/unlink/sync.
  // The planning owner records unresolved cleanup as capacity debt.
  if (reason?.cleanupErrors?.length) throw new Error("MIRA_LOCAL_CLEANUP_PENDING", { cause: reason.cleanupErrors[0] });
  const snapshot = context.snapshotFromPrevious(journal.previous);
  const preset = serializeCandidatePreset({ candidate: prior.candidate, aliasHandle: prior.handle });
  const guard = async () => {
    const state = await context.readState();
    context.check(operation);
    const { journalSnapshot: actual } = state;
    if (!sameRaw(state.selectionSnapshot, snapshot) || (actual.kind !== "absent" &&
        (actual.kind !== "valid" || !actual.raw.equals(serializeJournal(journal))))) throw new Error("PHASE3_CYCLE_C_PREFLIGHT_CHANGED");
    await context.verifyPreset(preset);
    return actual.kind;
  };
  const initial = await guard();
  const current = await context.recheck(snapshot.selection, snapshot.raw, "PRE_LOAD");
  await context.aliases.validate(prior.handle, current.facts);
  context.check(operation);
  await context.ensureLoaded(prior.candidate, prior.handle);
  await context.refreshPi();
  const restored = await context.tryReusePrevious(journal, reason, { clear: false });
  if (!restored || await guard() !== initial) throw new Error("PHASE3_CYCLE_C_PREFLIGHT_CHANGED");
  if (initial === "valid") await context.clearJournal();
  await context.setReady(restored, reason);
  return { state: "ready", decision: "PRIOR" };
}

export async function recoverSelection(context, reason = new Error("PHASE3_CYCLE_C_STARTUP_RECOVERY"), { retryBlocked = true, refitJournal } = {}) {
  context.check();
  const state = await context.readState();
  context.check();
  const { selectionSnapshot, journalSnapshot, classification } = state;
  const journal = journalSnapshot.journal;
  try { await context.observeRecoveryState(selectionSnapshot, journal); }
  catch (error) { context.setBlocked(error); return { state: "blocked", decision: classification.decision, error }; }
  if (classification.decision === "AMBIGUOUS") { const error = new Error("LOCAL_MODEL_TRANSACTION_BLOCKED"); context.setBlocked(error); return { state: "blocked", decision: "AMBIGUOUS", error }; }
  if (!retryBlocked && journal?.v >= 2 && ["FORWARD_BLOCKED", "ROLLBACK_BLOCKED"].includes(journal.phase)) { const error = new Error("LOCAL_MODEL_TRANSACTION_BLOCKED"); context.setBlocked(error); return { state: "blocked", decision: classification.decision, error }; }
  if (!journal) {
    if (classification.decision === "EMPTY") { context.setUnconfigured(); return { state: "unconfigured", decision: "EMPTY" }; }
    if (classification.decision === "INVALID_INTENT") { context.setError(reason); return { state: "error", decision: "INVALID_INTENT" }; }
    return restoreCommitted(context, selectionSnapshot, null);
  }
  if (classification.decision === "COMMITTED" || classification.decision === "COMMITTED_COMPAT") return restoreCommitted(context, selectionSnapshot, journal, refitJournal);
  if (classification.decision === "PRIOR_COMPAT") return safeEmpty(context, journal, reason, selectionSnapshot);
  if (classification.decision === "PRIOR") {
    if (journal.v >= 2 && journal.phase === "PREPARED" && journal.previous.kind === "valid" && journal.previous.restorable) {
      try { const reused = await context.tryReusePrevious(journal, reason); if (reused) { await context.setReady(reused, reason); return { state: "ready", decision: "PRIOR" }; } }
      catch (error) { try { await guardFailure(context, selectionSnapshot, journal, ["PRIOR", "PRIOR_COMPAT"]); } catch (guardError) { error.cleanupErrors = [...(error.cleanupErrors || []), guardError]; context.setBlocked(error); return { state: "blocked", decision: "PRIOR", error }; } }
    }
    if (journal.v >= 2 && journal.previous.kind === "valid" && journal.previous.restorable) return restorePrevious(context, journal, reason);
    return safeEmpty(context, journal, reason, selectionSnapshot);
  }
  const error = new Error("LOCAL_MODEL_TRANSACTION_BLOCKED"); context.setBlocked(error); return { state: "blocked", decision: classification.decision, error };
}

export async function prepareSupersession(context, operation) {
  const result = await recoverSelection(context, new Error("PHASE3_CYCLE_C_SUPERSEDED"));
  context.check(operation);
  return result;
}
