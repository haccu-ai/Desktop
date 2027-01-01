import { importWindow } from "./import-window.mjs";
import { importedSummary, importReceipt, recentMarker, recentImport, recentRecallHint, recallHint } from "./recent-import.mjs";
import { capturePredecessor, resolveNewNativeCompaction, resolveSnapshot } from "./snapshot.mjs";
import { createCandidateValidator } from "./schema.mjs";
import { createSnapshotDataValidator } from "./snapshot-data.mjs";
import { selectAnchors, anchorReferences } from "./anchors.mjs";
import { renderContinuity } from "./render.mjs";
import { recallHistory } from "./recall.mjs";
import { captureSources, previousEvidence, matchingEntryIds, completeUsage } from "./session-evidence.mjs";

const continuityFocus = "Preserve the latest user corrections, what they supersede and why. Keep rejected approaches and reasons, distinguish assumptions from verified facts, and retain open questions and the next action. Do not turn suggestions into decisions. Keep temporary exceptions scoped to their stated task. Mark work done only when the conversation confirms completion.";
const marker = "mira-context-v1";
const stale = () => Object.assign(new Error("MIRACLE_BINDING_STALE"), { code: "MIRACLE_BINDING_STALE" });
const strip = (messages) => messages.filter((message) => !(message.role === "custom" && message.customType === marker));

// Construct before createAgentSession; install extensionFactory only in that session.
// All capabilities are local trusted composition inputs, never request JSON.
export function createMiracleSessionBinding({ getSession, getStreamCapability, operationAccess,
  readIdentity, readIntent, readPrivacyAllowed, getContinuityAllowance, onDiagnostic,
  parameters, augmentationPrompt, validateToolArguments, convertToLlm, estimateTokens }) {
  for (const fn of [getSession, getStreamCapability, operationAccess?.requireCurrent, readIdentity,
    readIntent, readPrivacyAllowed, getContinuityAllowance, onDiagnostic, validateToolArguments, convertToLlm, estimateTokens]) {
    if (typeof fn !== "function") throw new TypeError("MIRACLE_BINDING_DEPENDENCY_INVALID");
  }
  if (typeof augmentationPrompt !== "string" || !augmentationPrompt.length) throw new TypeError("MIRACLE_BINDING_DEPENDENCY_INVALID");
  const validator = createCandidateValidator({ parameters, validateToolArguments });
  const validateSnapshotData = createSnapshotDataValidator({ parameters, validateToolArguments });
  const pending = new Set();
  let api, capture = null, retired = false;
  const suspensions = new Set();
  let optional = new AbortController();
  const totals = { nativeCompactions: 0, augmentationInvocations: 0, snapshotsAppended: 0, injections: 0, skipped: 0 };
  let lastOutcome = null;
  const increment = key => { totals[key] = Math.min(Number.MAX_SAFE_INTEGER, totals[key] + 1); };
  function diagnostic(reason, started = performance.now()) {
    increment(reason === "snapshot_saved" ? "snapshotsAppended" : "skipped");
    lastOutcome = Object.freeze({ code: reason, durationMs: Math.max(0, Math.round(performance.now() - started)) });
    try { onDiagnostic(reason); } catch { /* Diagnostics cannot replace native results. */ }
  }
  function enabled() { return !retired && suspensions.size === 0 && readIntent().effectiveEnabled === true && readPrivacyAllowed() === true; }
  function readCurrent() {
    const manager = getSession().sessionManager;
    return { sessionId: manager.getSessionId(), generation: readIdentity().sessionGeneration,
      branchId: manager.getLeafId(), entries: manager.getBranch(), enabled: enabled(), privacyAllowed: readPrivacyAllowed() === true };
  }
  function assertIdentity(operation, revision, signal) {
    signal?.throwIfAborted(); operation.assertCurrent();
    const identity = readIdentity();
    if (!enabled() || readIntent().revision !== revision ||
      ["incarnation", "sessionKey", "sessionGeneration", "targetIdentity", "targetRevision", "preferenceRevision"].some((key) => identity[key] !== operation[key])) throw stale();
  }
  function preallocation(operation, messages, signal) {
    operation.assertCurrent(); signal?.throwIfAborted();
    // This synchronous owner join assembles the COMPLETE mandatory base, including tools/system.
    const value = getContinuityAllowance({ operation, messages: strip(messages), signal });
    if (!value || value.v !== 1 || value.estimateKind !== "pi-preallocation" ||
      ["operationId", "sessionGeneration", "targetRevision", "preferenceRevision"].some((key) => value[key] !== operation[key]) ||
      !Number.isSafeInteger(value.providedContinuityAllowance) || value.providedContinuityAllowance < 0) throw new Error("MIRACLE_BUDGET_UNAVAILABLE");
    return { baseFits: value.baseFits, limit: Math.min(16000, Math.floor(.12 * operation.C), value.providedContinuityAllowance) };
  }
  function allowance(operation, messages, signal) {
    return preallocation(operation, messages, signal).limit;
  }
  function before(event) {
    if (retired) return;
    increment("nativeCompactions");
    // Mandatory request classification remains active even when optional memory is disabled.
    getStreamCapability().setNativeCompactionActive(true);
    capture = null;
    try {
      const operation = operationAccess.requireCurrent();
      const recent = recentImport(event, operation, estimateTokens);
      if (recent) return recent;
      if (!enabled()) return;
      const revision = readIntent().revision;
      const signal = AbortSignal.any([event.signal, operation.signal, optional.signal]);
      assertIdentity(operation, revision, signal);
      const current = readCurrent();
      // Pi 1.11 passes this preparation to compact() on both manual and
      // automatic cuts. Supply historical data, not custom instructions.
      const p = event.preparation;
      let forwardedImport = false;
      if (operation.kind === "semantic" && p.messagesToSummarize?.length &&
          (!p.previousSummary || p.previousSummary === recentMarker)) {
        const prior = importedSummary(current.entries);
        if (prior && estimateTokens({role:"user",content:prior}) <= allowance(operation,p.messagesToSummarize,signal)) {
          p.previousSummary = prior;
          forwardedImport = true;
        }
      }
      capture = { operation, revision, signal, forwardedImport, reason: event.reason,
        expectedFirstKeptEntryId: event.preparation.firstKeptEntryId,
        predecessor: capturePredecessor({ readCurrent, validateSnapshotData, signal }),
        compactedSources: captureSources(event.preparation, current.entries, convertToLlm) };
    } catch { diagnostic("invalid_result"); }
    // Otherwise Pi generates and commits its native summary.
  }
  async function augment(saved) {
    const { operation, revision, signal } = saved;
    const started = performance.now(), report = reason => diagnostic(reason, started);
    try {
      assertIdentity(operation, revision, signal);
      const linked = resolveNewNativeCompaction({ capture: saved.predecessor, readCurrent,
        expectedFirstKeptEntryId: saved.expectedFirstKeptEntryId, fromExtension: false, signal });
      if (!linked) { report("target_stale"); return; }
      // Capture the exact new leaf. Another metadata append during the await invalidates publication.
      const branchId = linked.branchId;
      let validationDeadline = null;
      const assertCurrent = () => {
        assertIdentity(operation, revision, signal);
        if (validationDeadline !== null && performance.now() >= validationDeadline) throw Object.assign(new Error("MIRACLE_AUGMENTATION_DEADLINE"), { code: "MIRACLE_AUGMENTATION_DEADLINE" });
        if (readCurrent().branchId !== branchId) throw stale();
      };
      const already = resolveSnapshot({ readCurrent, validateSnapshotData, signal });
      if (already?.compactionEntryId === linked.compaction.id) return;
      const current = readCurrent();
      const prior = previousEvidence(linked.predecessor, current.entries);
      const supplied = new Map([...saved.compactedSources.entryIds, ...prior].map(({ entryId, role }) => [entryId, role]));
      const content = JSON.stringify({ previousState: linked.predecessor?.data.canonicalState ?? null,
        nativeSummary: linked.compaction.summary, compactedSources: saved.compactedSources, previousEvidence: prior });
      // Preallocation availability is checked before optional dispatch; final shared admission still owns fit.
      allowance(operation, getSession().messages, signal);
      validationDeadline = Math.min(performance.now() + 120000, operation.deadlineAtMonotonic ?? Infinity);
      increment("augmentationInvocations");
      const result = await getStreamCapability().requestAugmentation({ systemPrompt: augmentationPrompt,
        messages: [{ role: "user", content, timestamp: Date.now() }],
        tools: [{ ...validator.tool, constrainedSampling: { type: "json_schema", strict: "prefer" } }],
      }, { assertCurrent }, signal);
      assertCurrent();
      const calls = result?.content?.filter((part) => part.type === "toolCall");
      if (result?.stopReason !== "toolUse" || calls?.length !== 1 || calls[0].name !== validator.tool.name) throw new Error("MIRACLE_RESULT_INVALID");
      const validated = validator.validate({ candidate: calls[0].arguments, resolveEvidence: (id) => supplied.get(id) ?? null, signal });
      const entries = readCurrent().entries;
      const resolved = selectAnchors({ entries, retained: linked.predecessor?.data.anchors ?? [],
        candidates: validated.anchorCandidates.filter((item) => supplied.has(item.entryId)),
        tailEntryIds: matchingEntryIds(getSession().messages, entries),
        anchorAllowance: allowance(operation, getSession().messages, signal), estimateTokens, signal });
      const data = { schemaVersion: 1, stateVersion: (linked.predecessor?.data.stateVersion ?? 0) + 1,
        sourceCompactionEntryId: linked.compaction.id, sourceFirstKeptEntryId: linked.compaction.firstKeptEntryId,
        sourcePreviousSnapshotEntryId: linked.predecessor?.entryId ?? null, reason: saved.reason,
        timestamp: Date.now(), canonicalState: validated.canonicalState, anchors: anchorReferences(resolved),
        generation: { sessionGeneration: operation.sessionGeneration, targetIdentity: operation.targetIdentity },
        validation: validated.diagnostics };
      const usage = completeUsage(result.usage);
      if (usage) data.usage = usage;
      if (!validateSnapshotData(data)) throw new Error("MIRACLE_RESULT_INVALID");
      assertCurrent();
      try { api.appendEntry("mira.context.v1", data); } catch { report("persistence_failed"); return; }
      report("snapshot_saved");
    } catch (error) {
      report(error?.code === "MIRACLE_AUGMENTATION_DEADLINE" ? "deadline" :
        signal.aborted ? "cancelled" : error?.code === "MIRACLE_BINDING_STALE" ? "target_stale" :
          error?.message === "MIRACLE_BUDGET_UNAVAILABLE" ? "budget_unavailable" : "invalid_result");
    }
  }
  function after(event) {
    if (retired) return;
    getStreamCapability().setNativeCompactionActive(false);
    const saved = capture; capture = null; // Consume synchronously, including duplicate hook delivery.
    if (!saved || event.fromExtension !== false) return;
    if (saved.forwardedImport) {
      try {
        const linked = resolveNewNativeCompaction({capture:saved.predecessor, readCurrent,
          expectedFirstKeptEntryId:saved.expectedFirstKeptEntryId, fromExtension:false, signal:saved.signal});
        if (linked) api.appendEntry(importReceipt, {compactionId:linked.compaction.id});
      } catch { diagnostic("persistence_failed"); }
    }
    // Automatic recovery is latency-critical. Pi's committed summary is the
    // supported fallback; optional structured enrichment must not hold a reply.
    // Pi also labels MIRA pre-send compaction as manual. It is still part
    // of the semantic reply, so it uses the same native fallback.
    if (saved.reason !== "manual" || saved.operation.kind === "semantic") { diagnostic("native_fallback"); return; }
    // Register before running even synchronous augmentation setup.
    const work = Promise.resolve().then(() => augment(saved));
    pending.add(work);
    work.then(() => pending.delete(work), () => pending.delete(work));
    return work;
  }
  function failed() {
    if (retired) return;
    getStreamCapability().setNativeCompactionActive(false); capture = null;
  }
  function context(event) {
    const started = performance.now(), report = reason => diagnostic(reason, started);
    const messages = strip(event.messages);
    try {
      if (!enabled()) { report("disabled"); return { messages }; }
      const operation = operationAccess.requireCurrent(), revision = readIntent().revision;
      const signal = AbortSignal.any([operation.signal, optional.signal]);
      assertIdentity(operation, revision, signal);
      let full, projected;
      const window = messages[1]?.provider === "browser-import" && getSession().getActiveToolNames?.().includes("mira_context_recall")
        ? importWindow(messages, operation, readCurrent, estimateTokens, signal,
          getSession().settingsManager?.getCompactionSettings(operation.model),
          () => (full = preallocation(operation, messages, signal)).baseFits === false,
          rows => (projected = preallocation(operation, rows, signal)).baseFits === true) : undefined;
      const base = window?.messages ?? messages;
      const branchId = window?.branchId ?? readCurrent().branchId;
      const recall = window ? recallHint : recentRecallHint(messages, readCurrent);
      const imported = operation.kind === "semantic" ? importedSummary(readCurrent().entries) : undefined;
      let limit = window ? projected.limit : full?.limit;
      const budget = () => limit ??= allowance(operation, base, signal);
      const cost = (content) => estimateTokens({ role: "user", content });
      const fits = (content) => cost(content) <= budget();
      const hint = recall && fits(recall) ? recall : undefined;
      // A recall hint without an import stays hint-only, as before.
      const snapshot = hint && !imported ? undefined : resolveSnapshot({ readCurrent, validateSnapshotData, signal });
      let block;
      if (snapshot) {
        // The snapshot gets room first; the import only uses what remains.
        const room = Math.max(0, budget() - (hint ? cost(hint) + 1 : 0));
        const entries = readCurrent().entries;
        const resolvedAnchors = selectAnchors({ entries, retained: snapshot.data.anchors,
          tailEntryIds: matchingEntryIds(base, entries), anchorAllowance: room, estimateTokens, signal });
        block = renderContinuity({ canonicalState: snapshot.data.canonicalState, resolvedAnchors,
          C: operation.C, allowance: room, estimateTokens, signal }).block?.text;
      }
      const content = [[hint, imported, block], [hint, block], [block]]
        .map((parts) => parts.filter(Boolean).join("\n"))
        .find((text) => text && fits(text));
      assertIdentity(operation, revision, signal);
      if (readCurrent().branchId !== branchId) throw stale();
      if (snapshot && !block) report("budget_unavailable");
      if (!content) {
        if (!snapshot) report("no_snapshot");
        return { messages: base };
      }
      if (block) increment("injections");
      // Public CustomMessage shape; ephemeral only, never appendMessage/sendMessage.
      return { messages: [{ role: "custom", customType: marker, content,
        display: false, timestamp: Date.now() }, ...base] };
    } catch { report("context_hook_failed"); return { messages }; }
  }
  const binding = {
    compactionFocus(personaInstructions) {
      try {
        if (!enabled()) return personaInstructions;
      } catch {
        // An unavailable optional check must not block Pi's native summary.
        return personaInstructions;
      }
      return personaInstructions ? continuityFocus + "\n\n" + personaInstructions : continuityFocus;
    },
    get isRetired() { return retired; },
    readDiagnostics() { return Object.freeze({ totals: Object.freeze({ ...totals }), pendingAugmentations: pending.size, lastOutcome }); },
    extensionFactory(pi) {
      if (api || retired) throw new Error("MIRACLE_BINDING_ALREADY_INSTALLED");
      api = pi;
      pi.on("session_before_compact", before); pi.on("session_compact", after);
      pi.on("session_compact_failed", failed); pi.on("context", context);
    },
    // Config owner calls synchronously before its write and awaits quiesce before completion.
    suspendOptional(reason = "branch") {
      if (!["branch", "configuration", "retirement"].includes(reason)) throw stale();
      suspensions.add(reason); capture = null; optional.abort(stale());
    },
    resumeOptional(reason = "branch") {
      if (retired || pending.size || !["branch", "configuration"].includes(reason)) throw stale();
      suspensions.delete(reason);
      if (!suspensions.size) optional = new AbortController();
    },
    retire() { retired = true; binding.suspendOptional("retirement"); },
    async quiesce() { while (pending.size) await Promise.allSettled([...pending]); },
    // Managed executor only, AFTER consuming its ordinary read claim. No tool registration here.
    recallAfterClaim(input, signal) { return recallHistory({ input, readCurrent, signal }); },
  };
  return Object.freeze(binding);
}
