import { speakingOrder } from "./speaking-round.mjs";
import { rememberConferenceStop } from "./conference-stop.mjs";
import { startConferenceRows, conferenceRowsFor } from "./conference-rows.mjs";
import { rememberConferencePeers } from "./conference-context.mjs";
import { createPersonaSessionBinder } from "./persona-session-binding.mjs";
import { createParentRunProjections } from "./submission-parent-runs.mjs";
// C-R10 — assembled admission and lifetime ordering. This owner retains the
// aggregate preparation objects until settlement, orders the admission steps
// (reservations, held target, navigation, media, prompt, preflight), runs the
// sequential persona presentation (C-R9/C-R15), publishes the post-persistence
// projection (C-R8), reserves the C-R6 segment, and owns the C-R12 parent
// resolvers. The T02 run registry (tool-handoff), the tool inventory
// (tool-projection) and the persistence bridge (stream-projection) keep their
// own algorithms.
import { join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { admitBrowserPath } from "./browser-path.mjs";
import { recordPreparationCancellation } from "./preparation-cancellation.mjs";
import { classifyBrowserAction } from "./browser-action.mjs";
import { loadBasePrompt } from "./prompt.mjs";
import { isReasoningLevel } from "./reasoning.mjs";
import { createRowMinter, publishPendingTurn, publishCompletedTurn } from "./stream-projection.mjs";
import { normalizeBudget, bindContext, createAggregate, prepareAggregate } from "./submission-admission.mjs";
import { classifyNextTurn, sseStateFor, appendAssistantSse, closeSseSegment, compositeSpanMessage, onMessagePersisted, completeSpan, buildSpanRows, rowMessageFor, markSpanIncomplete, errorRowFor, personaTitle, previousBrowserAssistant, previousAssistantRow, toolContent, userContentText, admissionTail, pendingReplaces, selectOutcome, publishReceipt, terminalPersonaWitnesses } from "./submission-publication.mjs";

const fail = (code, status = 409) => Object.assign(new Error(code), { code, status });
const bounded = (value, limit = 512) => typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= limit;
const MAX_LEDGER = 64; // C-R14: all preparing and committed aggregates until cleanup
const MAX_WIRE_ID = 8706; // C-R14: the original bounded x-conversation-id
const DEFAULT_STOCK_TIMEOUT = 300000; // T02 selected default

export function createSubmissions({ dataRoot, repoRoot, incarnation, assertIncarnation, retirementSignal,
  createProductSession, sessions, targets, continuity, tombstones, handoff, toolProjection,
  providerProfiles, localRuntime, hostShield, projectsRag, miracle, mirabile, mirage, reasoningPreferences }) {
  for (const value of [dataRoot, repoRoot, incarnation]) if (!bounded(value, 8192)) throw fail("MIRA_SUBMISSIONS_INVALID", 503);
  if (!(retirementSignal instanceof AbortSignal)) throw fail("MIRA_SUBMISSIONS_INVALID", 503);
  for (const value of [assertIncarnation, createProductSession]) if (typeof value !== "function") throw fail("MIRA_SUBMISSIONS_INVALID", 503);
  for (const value of [sessions, targets, continuity, tombstones, handoff, toolProjection, providerProfiles,
    localRuntime, hostShield, projectsRag, miracle, mirabile, mirage]) if (!value || typeof value !== "object") throw fail("MIRA_SUBMISSIONS_INVALID", 503);
  if (reasoningPreferences !== undefined && typeof reasoningPreferences?.levelFor !== "function") throw fail("MIRA_SUBMISSIONS_INVALID", 503);

  let basePrompt = null, initialized = null, activated = false, retired = false, retiring = false;
  const ledger = new Map(); // wireId -> {intake, aggregate, transferred}: the 64-entry preparation ledger
  const ownerPending = new Set(); // owner-level submission work ledger (never an admission task set)
  // S0-A (J4A-E-P1-023): owner-scoped capture bundles for the two exact
  // helper namespaces; the helpers hold no shared ledger/lifecycle state.
  const pubDeps = { continuity, toolProjection, handoff, tombstones, rowMessages: new WeakMap() };
  const requestContext = new AsyncLocalStorage();
  const bindPersonaSession = createPersonaSessionBinder({ incarnation, createProductSession, requestContext,
    miracle, mirage, continuity, handoff, cancelCoordinator });
  const admissionDeps = {
    incarnation, assertIncarnation, sessions, projectsRag, localRuntime, targets, providerProfiles,
    ownerTrack, continuity, mirabile, toolProjection, handoff, cancelCoordinator, reasoningPreferences,
    basePrompt: () => basePrompt,
    normalizeBudget: target => normalizeBudget(target, miracle.contextPolicy), bindPersonaSession,
    bindContext: (aggregate, record, operation, capture) => bindContext(aggregate, record, operation, capture, miracle.contextPolicy),
    contextPolicy: miracle.contextPolicy, assertAccessCaptureCurrent,
    onMessagePersisted: (a, r, i, e) => onMessagePersisted(a, r, i, e, pubDeps),
  };
  // R02-B (V2 §2.1): there is no parallel binding registry here. The
  // persistent binding and its private mutable context object live on the
  // session reservation (sessions.mjs); submissions read them through the
  // admission's trusted getters and context refresh.

  // R02-A: distinct browser conversations/wire identities are independent.
  // Identical concurrent first turns keep both: the wireId is the only
  // intake identity, so the re-post law remains the sole conflict detector.
  function releaseLedger(wireId) {
    const entry = ledger.get(wireId);
    ledger.delete(wireId);
  }
  function ownerTrack(promise) {
    ownerPending.add(promise);
    promise.then(() => ownerPending.delete(promise), () => ownerPending.delete(promise));
    return promise;
  }

  function initialize() {
    if (!initialized) initialized = loadBasePrompt({ cwd: repoRoot, agentDir: join(dataRoot, "pi") }).then((value) => { basePrompt = value; });
    return initialized;
  }
  function activate() {
    assertIncarnation();
    if (retiring) throw fail("MIRA_SUBMISSIONS_RETIRED", 503);
    if (activated) throw fail("MIRA_SUBMISSIONS_ACTIVATION_DUPLICATE", 503);
    activated = true;
  }
  const admissionOpen = () => {
    assertIncarnation();
    if (retiring) throw fail("MIRA_SUBMISSIONS_RETIRED", 503);
    if (!activated) throw fail("MIRA_SUBMISSIONS_INACTIVE", 503);
  };

  // ---- fresh intake (C-R14 step 1: synchronous validation, no effects) ----
  function validateFresh(request) {
    admissionOpen();
    if (!request || typeof request !== "object" || Array.isArray(request)) throw fail("MIRA_SUBMISSION_FRESH_INVALID");
    const { wireId, conversationId, personas, body, media, stockMcpTimeout } = request;
    if (!bounded(wireId, MAX_WIRE_ID) || !bounded(conversationId) || !body || typeof body !== "object" || Array.isArray(body)
      || !Array.isArray(body.messages) || !Array.isArray(personas) || personas.length > 16
      || personas.some((id) => !(id === null || bounded(id)))
      || new Set(personas.map((id) => id ?? "")).size !== personas.length
      || typeof body.__mira_target_v1 !== "string"
      // R03-K: the browser per-turn reasoning preference is the only browser
      // source; unknown levels reject at fresh admission, not at dispatch.
      || (body.reasoning_profile !== undefined && !isReasoningLevel(body.reasoning_profile))
      // R04-I: a present body.tools must be an array before any capture.
      || (body.tools !== undefined && !Array.isArray(body.tools))
      || (stockMcpTimeout !== undefined && (!Number.isSafeInteger(stockMcpTimeout) || stockMcpTimeout <= 0))) throw fail("MIRA_SUBMISSION_FRESH_INVALID");
    const admitted = admitBrowserPath(body, conversationId);
    if (!admitted.ok) throw Object.assign(new Error(admitted.code), { code: admitted.code, status: admitted.status ?? 409 });
    const action = classifyBrowserAction(admitted.body, admitted.snapshot, conversationId);
    const intake = Object.freeze({
      wireId, conversationId, requestedMode: action.kind, action,
      body: admitted.body, snapshot: admitted.snapshot, messages: admitted.body.messages,
      personas, media: Object.isFrozen(media) ? media : Object.freeze([]), stockMcpTimeout: stockMcpTimeout ?? DEFAULT_STOCK_TIMEOUT,
    });
    const existing = ledger.get(wireId);
    if (existing) {
      // Idempotent re-post of the identical intake. The owner-created intake is
      // the only accepted form; a JSON clone cannot substitute for it.
      if (existing.intake.body === intake.body && existing.intake.personas === intake.personas) return existing.intake;
      if (JSON.stringify(existing.intake.body) === JSON.stringify(intake.body)
        && JSON.stringify(existing.intake.personas) === JSON.stringify(intake.personas)
        && existing.intake.stockMcpTimeout === intake.stockMcpTimeout) return existing.intake;
      throw fail("MIRA_SUBMISSION_FRESH_CONFLICT");
    }
    // Reject full capacity before any capture; the bound counts every preparing
    // and committed aggregate until cleanup.
    // R31: the early fresh-ledger boundary keeps the same code, idempotent
    // re-post and resource-free rejection; only the status moves to the
    // owner-approved 429 overload policy (distinct from the later transport
    // MIRA_STREAM_CAPACITY 429 that runs after preflight).
    if (ledger.size >= MAX_LEDGER) throw fail("MIRA_SUBMISSION_FRESH_FULL", 429);
    ledger.set(wireId, { intake, aggregate: createAggregate(intake), transferred: false });
    return intake;
  }
  function discardFresh(intake) {
    const entry = ledger.get(intake?.wireId);
    if (!entry) return; // idempotent for its own already-discarded intake
    if (entry.transferred) throw fail("MIRA_SUBMISSION_FRESH_TRANSFERRED");
    releaseLedger(intake.wireId);
  }

  // ---- C-R14 step 2/3: transferred intake -> prepared {stream,start,cancel} ----
  async function submit(intake, accessCapture, precommitSignal) {
    admissionOpen();
    const entry = ledger.get(intake?.wireId);
    if (!entry || entry.intake !== intake || entry.transferred) throw fail("MIRA_SUBMISSION_FRESH_STALE");
    entry.transferred = true; // synchronous transfer mark
    try { accessCapture?.assertCurrent?.(); } catch (error) { releaseLedger(intake.wireId); throw error; }
    const aggregate = entry.aggregate;
    aggregate.accessCapture = accessCapture;
    aggregate.signalSource = new AbortController();
    // R03-I: the fresh request's precommit signal composes into the aggregate
    // signal; after handoff/attachment the browser listener is removed, so a
    // committed run is untouched by later reader detachment.
    aggregate.signal = AbortSignal.any([retirementSignal, aggregate.signalSource.signal, ...(precommitSignal instanceof AbortSignal ? [precommitSignal] : [])]);
    const pipeline = ownerTrack((async () => {
      try {
        await prepareAggregate(aggregate, admissionDeps);
      } catch (error) {
        if (!aggregate.failures.length) aggregate.failures.push(error);
        await finishAggregate(aggregate);
        throw aggregate.failures[0] ?? error;
      }
    })());
    await pipeline; // C-R6 segment capacity fails before prompt, before this returns
    const start = () => {
      if (aggregate.dispatchPromise) throw fail("MIRA_SUBMISSION_START_DUPLICATE");
      assertIncarnation();
      if (aggregate.cancelling || aggregate.finished) throw fail("MIRA_SUBMISSION_CANCELLED");
      aggregate.signal.throwIfAborted();
      for (const record of aggregate.records) record.admission.assertCurrent();
      aggregate.targetUse?.assertCurrent?.();
      accessCapture?.assertCurrent?.();
      // R03-H: the final synchronous revalidation immediately before commit.
      if (aggregate.preparedInvalidated) throw fail("MIRA_SUBMISSION_PREPARED_INVALIDATED", 503);
      aggregate.projectAccess.assertCurrent(); assertAccessCaptureCurrent(aggregate);
      aggregate.committed = true; // committed synchronously on first prompt admission
      aggregate.dispatchPromise = ownerTrack(presentAll(aggregate).then((outcomes) => {
        aggregate.outcomes = outcomes;
        return finishAggregate(aggregate);
      }, (error) => {
        if (!aggregate.failures.length) aggregate.failures.push(error);
        return finishAggregate(aggregate);
      }));
      return undefined;
    };
    const cancel = (reason) => cancelCoordinator(aggregate, reason);
    return Object.freeze({ stream: aggregate.stream, start, cancel, canSteer: canSteer(aggregate) });
  }

  // ---- sequential dispatch at start: pending -> prompt -> drain -> outcome ----
  async function presentAll(aggregate) {
    const { intake } = aggregate;
    startConferenceRows(aggregate);
    aggregate.minter = createRowMinter(intake.snapshot);
    // Phase 1: dispatch every generating persona sequentially. A failed persona
    // settles, receives its retained error projection, and the next may run.
    for (const record of speakingOrder(aggregate)) {
      if (aggregate.conferenceRows && aggregate.signal.aborted) break;
      try {
        // The unchanged observer registers no RunRef/tool slot (R02-E).
        if (!record.observer) handoff.activateRun?.(record.runRef);
        // C-R9: the pending entry appends after complete preparation and
        // immediately before the public semantic action.
        const returning = Boolean(record.pendingEntryId);
        if (!returning) {
          const basePiEntryId = record.observer ? record.observerBase.anchorEntryId : admissionTail(record);
          // R02-F: the span starts on the intake's segment identity; each
          // accepted continuation advances the record's segment fields.
          record.pendingBaseBrowserAnchorId = record.baseBrowserAnchorId;
          record.segmentSnapshotId = intake.snapshot.snapshotId;
          record.segmentOutputRowId = intake.requestedMode === "append" ? intake.action.anchorBrowserId
            : (intake.action.outputAssistantId ?? aggregate.minter());
          record.spanAssistantParentId = intake.requestedMode === "user" ? intake.action.triggerUserId
            : (intake.requestedMode === "append" ? record.replacesPreviousParentId : record.baseBrowserAnchorId);
          record.pendingEntryId = publishPendingTurn({ operation: record.operation, session: record.admission, manager: record.manager,
            pending: { ...(aggregate.conferenceRows ? { conference:true } : {}), targetIdentity: record.route.target.identity, turnId: aggregate.coordinatorId, conversationId: intake.conversationId, personaId: record.personaId, mode: intake.requestedMode,
              snapshotId: intake.snapshot.snapshotId, basePiEntryId, baseBrowserAnchorId: record.baseBrowserAnchorId } });
        }
        if (aggregate.discuss) { record.headingEmitted = false; record.speechIndex = aggregate.discuss.spoken++; }
        if (record.observer) { record.outcome = "unchanged"; continue; }
        aggregate.signal.throwIfAborted();
        await rememberConferencePeers(aggregate, record, {beforeReply:true});
        const invitation = record.invitedBy && "You are " + JSON.stringify(record.persona.title) + ". " + JSON.stringify(record.invitedBy) + " invited you to answer their question. Remaining speaking allowance: " + record.remaining + " visible tokens.";
        if (returning) await record.session.answerHandoff(invitation || "A colleague has added to the discussion since you last spoke. Respond if you have a substantive point to add, otherwise reply only with Pass. Remaining speaking allowance: " + record.remaining + " visible tokens.",record.route.target.kind === "local");
        else {
          if (invitation) await record.session.session.sendCustomMessage({customType:"mira.conference.handoff.v1",content:invitation,display:false},{triggerTurn:false});
          await dispatchPersona(aggregate, record, aggregate.minter);
        }
        record.settled = aggregate.discuss ? await record.bridge.checkpoint() : await record.bridge.drain();
        record.outcome = selectOutcome(record.settled, record.hasTools);
        // R02-H: a resolved non-success outcome (error/length/aborted stop
        // reason) is a real failure even without an exception; its retained
        // error row is constructed before completed-span construction, and the
        // browser-safe text is the singleton public-safe message.
        if (record.outcome !== "success" && !record.errorRows.length) {
          record.errorRows = [errorRowFor(aggregate, record, record.pendingBaseBrowserAnchorId, pubDeps)];
          const rowMessage = pubDeps.rowMessages.get(record.errorRows[0])?.message;
          try {
            appendAssistantSse(aggregate, rowMessage?.content ?? "", rowMessage?.reasoning_content, [], pubDeps);
          } catch (cause) { try { record.operation?.markCleanupDebt(cause); } catch { /* retained */ } }
        }
        if (aggregate.discuss && record.outcome === "success") handoff.pauseRun?.(record.runRef);
        else handoff.settleRun?.(record.runRef, { outcome: record.outcome === "success" ? "success" : "failed" });
      } catch (error) {
        record.outcome = "error";
        if (!aggregate.failures.length) aggregate.failures.push(error);
        try { record.settled = await record.bridge?.drain() ?? record.settled; } catch { /* retained settled state */ }
        if (!record.errorRows.length) record.errorRows = [errorRowFor(aggregate, record, record.pendingBaseBrowserAnchorId, pubDeps)];
        // Present the retained error row truthfully (never a stop reason).
        try {
          const rowMessage = pubDeps.rowMessages.get(record.errorRows[0])?.message;
          appendAssistantSse(aggregate, rowMessage?.content ?? "", rowMessage?.reasoning_content, [], pubDeps);
        } catch (cause) { try { record.operation?.markCleanupDebt(cause); } catch { /* retained */ } }
        try { if (record.runRef) handoff.settleRun?.(record.runRef, { outcome: "failed" }); } catch { /* fenced */ }
      }
    }
    if (aggregate.discuss) for (const record of aggregate.records) {
      if (record.outcome === "success") { await record.bridge.drain(); if (!aggregate.signal.aborted) handoff.settleRun?.(record.runRef,{outcome:"success"}); }
    }
    // R02-G: finalize the shared browser presentation row once, after every
    // persona's semantic outcome and persistence-bridge drain is known. The
    // shared row truth is the exact ordered visible conversion (headings,
    // successful text, retained safe error rows); every phase-2 completed span
    // references the same finalized row IDs/parent chain/digests with its own
    // semantic anchor. Mid-loop tool spans already carry their own segment
    // rows (a mid-stream span cannot know later personas).
    const sharedAssistantMessage = aggregate.records.some((record) => !record.observer && !record.pendingCompleted)
      ? compositeSpanMessage(aggregate, pubDeps) : null;
    // Phase 2: after every persona settles, append each persona's completed
    // span under its still-held admission (C-R9). A failed append marks its
    // binding incomplete, no retry.
    for (const record of aggregate.records) {
      if (aggregate.conferenceRows && aggregate.signal.aborted && !record.pendingEntryId) continue;
      if (record.observer) {
        try {
          record.completedEntryId = publishCompletedTurn({ operation: record.operation, session: record.admission, manager: record.manager,
            completed: { pendingEntryId: record.pendingEntryId, ownMessageIds: Object.freeze([]), rows: Object.freeze([]), outcome: "unchanged", replaces: null } });
        } catch (error) { markSpanIncomplete(aggregate, record, error); }
        continue;
      }
      if (record.pendingCompleted && !record.spanOpen) continue; // R02-F: final span completed at its tool boundary
      if (record.outcome !== "success" && !record.errorRows.length) {
        record.errorRows = [errorRowFor(aggregate, record, record.pendingBaseBrowserAnchorId, pubDeps)];
      }
      // R02-F: an interruption that left a mid-loop span open (its pending was
      // published at the last boundary but its completion never ran) settles
      // that open span as an error under the still-held admission, so the
      // branch carries no uncompleted pending into the next turn.
      const spanOutcome = record.outcome === "success" && !record.spanOpen ? "success" : (record.spanOpen ? "error" : record.outcome === "success" ? "success" : "error");
      const own = record.settled.slice(record.spanMessageStart);
      try {
        record.completedEntryId = publishCompletedTurn({ operation: record.operation, session: record.admission, manager: record.manager,
          completed: { pendingEntryId: record.pendingEntryId, ownMessageIds: Object.freeze(own.map((item) => item.id)),
            rows: Object.freeze(conferenceRowsFor(aggregate, record, own, pubDeps) ?? buildSpanRows(aggregate, record, own, spanOutcome, record.spanOpen ? null : sharedAssistantMessage, pubDeps)),
            outcome: spanOutcome, replaces: record.spanIndex === 0 ? (record.replaces ?? null) : null } });
        if (spanOutcome === "success") record.terminalAssistantRowId = aggregate.conferenceRows ? aggregate.currentSegment.outputAssistantId : record.segmentOutputRowId;
      } catch (error) { markSpanIncomplete(aggregate, record, error); }
      record.spanOpen = false;
    }
    rememberConferenceStop(aggregate);
    for (const record of aggregate.records) {
      try { await rememberConferencePeers(aggregate, record); }
      catch (error) { markSpanIncomplete(aggregate, record, error); }
    }
    // Phase 3: close the semantic scopes now that the projection is
    // published; the context bindings release once in finishAggregate after
    // settlement. R29 C4-F01 / R30 C4-R29-F01: every terminal scope close is
    // joined FIRST — before any terminal SSE decision or receipt; a close
    // that rejects routes into the aggregate cleanup debt through
    // closeOperation, so no terminal close failure can be invisible to the
    // stop/receipt gates below.
    for (const record of aggregate.records) await closeOperation(aggregate, record);
    // C-R6/R31: close the presentation segment with its actual terminal
    // reason — stop only when every successful span is durably current, no
    // span failed and the aggregate carries no cleanup debt. A terminal is
    // trusted only from the actual owner state: the in-memory sse flag plus
    // the continuity describe of the SAME current segment in phase terminal;
    // a tool_calls-terminated segment already observes both.
    const succeeded = aggregate.records.filter((record) => record.outcome === "success");
    const durable = succeeded.length > 0 && succeeded.every((record) => record.completedEntryId !== null && !record.spanFailed);
    // R31: the terminal PRIMARY is unconditionally retained even after an
    // earlier persona failure and routes into the cleanup-debt law (no
    // fabricated DONE/ACK/second terminal); the abnormal terminal is then
    // physically forgotten synchronously — never a semantic continuity.cancel
    // await — and the returned physical reader debt, or the forget throw, is
    // retained as a distinct SECONDARY. A single failed persona never vetoes
    // the durable receipts of the personas that completed.
    let terminalClosed = false;
    try {
      closeSseSegment(aggregate, durable && !aggregate.cleanupDebt ? "stop" : "length", pubDeps);
      const described = aggregate.sse?.terminal === true ? continuity.describe(aggregate.sse.segment.key) : null; terminalClosed = described?.segmentId === aggregate.sse?.segment?.segmentId && described?.phase === "terminal";
    } catch (error) { aggregate.failures.push(error); aggregate.markCleanupDebt(error); }
    if (terminalClosed && durable && !aggregate.cleanupDebt) publishReceipt(aggregate, pubDeps);
    if (!terminalClosed) { try { const debt = continuity.forget(aggregate.sse?.segment); if (debt) aggregate.failures.push(debt); } catch (error) { aggregate.failures.push(error); } }
    return Object.freeze(aggregate.records.map((record) => ({ personaId: record.personaId, outcome: record.outcome ?? "error", terminalAssistantRowId: record.terminalAssistantRowId })));
  }

  // Presentation digests are recomputable from the message; retain the exact

  function dispatchPersona(aggregate, record, minter) {
    const { intake } = aggregate;
    const { snapshot, action, requestedMode } = intake;
    if (requestedMode === "user") {
      return Promise.resolve().then(async () => {
        // R03-D: the once-prepared current user content (text + native image
        // parts) is the actual Pi prompt; the raw browser message remains the
        // correlation identity.
        const user = record.route.userContent;
        const text = user ? user.text : userContentText(intake);
        // R02-F: the current segment's assistant row (the fresh snapshot's
        // pre-created pending row) resolves before the prompt so a completed
        // assistant tool group binds it; later rounds advance through the
        // accepted continuation identities at their result boundaries.
        record.segmentOutputRowId = record.segmentOutputRowId ?? (action.outputAssistantId ?? minter());
        // R1 §R2: reassert the held model/currentness immediately before dispatch.
        record.route.target.assertCurrent?.();
        // C-R4: the submissions owner supplies the admitted target branch.
        // R02-F: no mid-prompt row assembly — the persisted-bridge handler
        // completes each span at its exact boundary and builds its rows from
        // the persisted messages (the group link and row truth no longer
        // depend on post-prompt continuation reconciliation).
        await record.session.prompt(text, user?.images.length ? { signal: record.operation.signal, triggerTurn: true, images: user.images } : { signal: record.operation.signal, triggerTurn: true }, record.route.target.kind === "local");
      });
    }
    // append / next-turn: the C-R5 public custom-message continuation operation.
    return Promise.resolve().then(async () => {
      const tail = record.observer ? record.observerBase.anchorEntryId : admissionTail(record);
      if (requestedMode === "append") {
        // R02-D: pre-dispatch, prove the previous turn's completed span for
        // this persona ends in exactly the intake-validated anchor row (id +
        // full hash, from the browser-validated snapshot node). A missing,
        // failed or non-assistant endpoint rejects here rather than throwing
        // mid-projection; no fallback to the latest assistant row or a prefix
        // match.
        const anchorNode = snapshot.nodes.find((node) => node.id === action.anchorBrowserId);
        const { row } = previousAssistantRow(aggregate, record, pubDeps);
        if (row.id !== action.anchorBrowserId || row.requestMessageSha256 !== anchorNode?.requestMessageSha256) {
          throw fail("MIRA_SUBMISSION_ANCHOR_MISMATCH");
        }
      }
      // C-R4: the tracked product handle starts the presentation scope around
      // the vendor continuation; the exact options are unchanged. R02-F: the
      // continuation's outputAssistantId is the current segment's admitted
      // output row; per-segment spans advance through accepted continuations.
      await record.session.continue({
        mode: requestedMode, local: record.route.target.kind === "local", snapshotId: snapshot.snapshotId,
        outputAssistantId: action.outputAssistantId, anchorEntryId: tail,
      });
    });
  }

  // R29 C4-F01: the terminal semantic scope is always joined at settlement;
  // a close that rejects on retained operation cleanup debt routes into the
  // aggregate debt law instead of being swallowed, so the owner can never
  // report clean while an operation-owned close failed.
  async function closeOperation(aggregate, record) {
    const scope = record.scope;
    record.scope = null;
    if (scope) {
      try { await scope.close(); }
      catch (error) { aggregate.markCleanupDebt(error); }
    }
  }

  // ---- C-R14 cancellation: fence once, same reporting promise for repeats ----
  function cancelCoordinator(aggregate, reason) {
    if (aggregate.cancelling) return aggregate.settledPromise;
    aggregate.cancelling = true;
    // C-R6: explicit semantic cancellation fences the producer publication
    // synchronously; bytes cannot resume a retired operation.
    try { if (aggregate.sse && !aggregate.sse.terminal) void continuity.cancel(aggregate.sse.segment, reason).catch(() => {}); } catch { /* fenced */ }
    const cause = Object.assign(fail("MIRA_SUBMISSION_CANCELLED"), { reason });
    ownerTrack((async () => {
      // First signal every admitted persona and effect owner synchronously.
      for (const record of aggregate.records) {
        try { record.scope?.abort(cause); } catch { /* retained capability */ }
        if (record.runRef) { try { handoff.cancelRun?.(record.runRef, reason); } catch { /* fenced */ } }
      }
      try { aggregate.signalSource.abort(cause); } catch { /* already aborted */ }
      if (!aggregate.failures.length) aggregate.failures.push(cause);
      try { await aggregate.dispatchPromise; } catch { /* joined */ }
      await finishAggregate(aggregate);
    })()).catch(() => {});
    return aggregate.settledPromise;
  }

  // ---- settlement: scopes, bindings, admissions, target use, coordinator ----
  async function finishAggregate(aggregate) {
    if (aggregate.finished) return;
    aggregate.finished = true;
    try {
      for (const record of aggregate.records) await closeOperation(aggregate, record);
      for (const binding of aggregate.contextBindings) {
        try { await binding.release?.(); } catch (cause) { aggregate.markCleanupDebt(cause); }
      }
      if (!retirementSignal.aborted && !aggregate.cleanupDebt) {
        try { recordPreparationCancellation(aggregate); } catch (cause) { aggregate.markCleanupDebt(cause); }
      }
      // Keep every admission reservation until the aggregate projection closes;
      // release each, retaining a blocked record on failure.
      for (const admission of aggregate.sessionAdmissions) {
        try { await admission.release(); } catch (cause) { aggregate.markCleanupDebt(cause); }
      }
      // Release target/provider use only after actual dependent work settled.
      try { aggregate.targetUse?.release?.(); } catch { /* retained */ }
      // Retire the shared coordinator once, after actual aggregate settlement;
      // retained cleanup debt forbids removal.
      const first = aggregate.records[0];
      if (!aggregate.cleanupDebt && first?.runRef) {
        try { handoff.retireRun?.(first.runRef); } catch { /* fenced */ }
      }
    } finally {
      releaseLedger(aggregate.intake.wireId);
      aggregate.settle();
    }
  }

  // A single active speaker owns the entire tool round. Never fan a
  // steering instruction out to a different speaker or a historical replay.
  const canSteer = aggregate => aggregate.records.length === 1 && aggregate.intake.requestedMode === "user";
  // ---- continuation / cancellation / acknowledgement (C-R14 delegates) ----
  async function prepareContinuation(request) {
    admissionOpen();
    const { wireId, turnToken, streamId, body } = request ?? {};
    if (!bounded(wireId, MAX_WIRE_ID) || !bounded(turnToken) || !Number.isSafeInteger(streamId) || !body || typeof body !== "object") throw fail("MIRA_SUBMISSION_CONTINUATION_INVALID");
    const entry = [...ledger.values()].find((candidate) => candidate.aggregate.browserTurnToken === turnToken);
    const aggregate = entry?.aggregate;
    if (!aggregate || aggregate.intake.wireId !== wireId) throw fail("MIRA_SUBMISSION_CONTINUATION_STALE");
    if (body.__mira_live_browser_path_v1?.steering && !canSteer(aggregate)) throw fail("MIRA_TOOL_PATH_INVALID");
    // Full T04/C-R7 validation reserves the group's sole continuation sink first.
    let prepared;
    try {
      prepared = await Promise.resolve(handoff.prepareResults?.({ wireId, turnToken, streamId, body, signal: request.signal }));
    } catch (cause) {
      throw cause;
    }
    if (!prepared) throw fail("MIRA_SUBMISSION_CONTINUATION_INVALID");
    // A matching duplicate of an already accepted group returns 204 without a
    // new segment/sink (C-R14); no cell settlement or Pi injection repeats.
    if (prepared.status === 204) return Object.freeze({ status: 204 });
    // Same-run tool continuation starts a new segment after complete result
    // validation, before settling any tool cells, under the admitted coordinator.
    const stream = continuity.start({
      key: wireId, browserConversationId: aggregate.intake.conversationId, replayFromEmptyRow: true,
      coordinatorId: aggregate.coordinatorId, turnToken: aggregate.browserTurnToken,
      onCancel: (reason) => cancelCoordinator(aggregate, reason),
    });
    aggregate.sse = sseStateFor(stream, aggregate.intake); // new response: new segment identity
    let started = false;
    return Object.freeze({
      stream,
      start: () => {
        if (started) throw fail("MIRA_SUBMISSION_START_DUPLICATE");
        started = true;
        if (prepared.status === 204) return; // matching already-accepted repetition
        // R02-F: the accepted continuation's exact segment identity becomes
        // current before any result cell resumes the Pi operation (T04); a
        // matching duplicate (204) advances nothing and settles no cells.
        aggregate.currentSegment = Object.freeze({
          snapshotId: prepared.metadata.snapshotId,
          outputAssistantId: prepared.metadata.outputAssistantId,
          receiptParentId: prepared.metadata.receiptParentId,
          steering: prepared.metadata.steering,
          tools: Object.freeze(prepared.metadata.tools ?? []),
        });
        Promise.resolve(handoff.commitResults?.(prepared)).catch((cause) => aggregate.markCleanupDebt(cause));
      },
      cancel: (reason) => cancelCoordinator(aggregate, reason),
    });
  }
  // Read-only: Pi's own flag, visible only while this exact request is still preparing.
  function isCompacting(request) {
    admissionOpen();
    const entry = ledger.get(request?.wireId);
    if (!entry || entry.intake.conversationId !== request.conversationId) return false;
    const { committed, cancelling, finished, records } = entry.aggregate;
    return !committed && !cancelling && !finished && records.some((record) => record.session?.session?.isCompacting === true);
  }
  // C-R6 stream cancel: the handoff onCancel delegates by RunRef to the shared
  // coordinator the run was registered under; unknown runs are idempotent.
  function cancelRun(ref) {
    assertIncarnation();
    if (!ref || typeof ref !== "object" || typeof ref.turnId !== "string") throw fail("MIRA_SUBMISSION_RUN_INVALID");
    const entry = [...ledger.values()].find((candidate) => candidate.aggregate.coordinatorId === ref.turnId);
    if (!entry) return Promise.resolve(Object.freeze({ cancelled: true }));
    return cancelCoordinator(entry.aggregate, "stream-cancelled").then(() => Object.freeze({ cancelled: true }));
  }
  function cancel(request) {
    admissionOpen();
    const { wireId, turnToken, reason } = request ?? {};
    if (!bounded(turnToken)) throw fail("MIRA_SUBMISSION_CANCEL_INVALID");
    const entry = [...ledger.values()].find((candidate) => candidate.aggregate.browserTurnToken === turnToken);
    if (!entry) return Promise.resolve(Object.freeze({ cancelled: true })); // absent token: idempotent
    if (!bounded(wireId, MAX_WIRE_ID) || entry.intake.wireId !== wireId) throw fail("MIRA_SUBMISSION_CANCEL_MISMATCH");
    return cancelCoordinator(entry.aggregate, reason).then(() => Object.freeze({ cancelled: true }));
  }
  function acknowledge(body) {
    admissionOpen();
    if (!body || typeof body !== "object") throw fail("MIRA_SUBMISSION_ACK_INVALID");
    const result = tombstones.receipt(body);
    if (result.status === 404) throw Object.assign(new Error("MIRA_SUBMISSION_RECEIPT_UNKNOWN"), { code: "MIRA_SUBMISSION_RECEIPT_UNKNOWN", status: 404 });
    if (result.status === 409) throw fail("MIRA_SUBMISSION_RECEIPT_MISMATCH");
    tombstones.commit(body.snapshotId);
    const summary = result.entry?.summary ?? result.summary;
    return Object.freeze({ acknowledged: true, duplicate: Boolean(result.duplicate), ...(summary ? {summary} : {}) });
  }

  // ---- C-R12 exact cross-owner parent resolution ----
  function resolveLiveRun(ref) { return handoff.resolveLiveRun(ref); }
  const { resolveHostRun, resolveProjectRun, resolveSpecialistContext, recordContextReceipt, observeNativeRequest } = createParentRunProjections({
    assertIncarnation, admissionOpen, handoff, liveEntries: () => [...ledger.values()],
  });
  const verifyManagedArtifacts = (ref, artifactRefs) => { const entry = [...ledger.values()].find((item) => item.aggregate.coordinatorId === ref?.turnId); if (!entry || retiring) return; const set = entry.aggregate.verifiedManagedArtifacts ??= new Set(); for (const id of artifactRefs) if (typeof id === "string" && id) set.add(id); };

  // ---- prepared-only invalidation (C-R12) ----
  // R03-H: the Host access currentness check — the exact captured mode/epoch
  // must still hold; a changed capture invalidates the uncommitted aggregate.
  function assertAccessCaptureCurrent(aggregate) {
    const capture = aggregate.accessCapture;
    const current = hostShield.getAccess({ conversationId: aggregate.intake.conversationId });
    if (!capture || capture.mode !== current.mode || capture.epoch !== current.epoch) throw fail("MIRA_SUBMISSION_CONTRIBUTIONS_INVALIDATED", 409);
  }
  // R03-J: the synchronous prepared fence — mark, abort the preparation
  // signal and every open record scope. R30 C3-R29-F01: the ordinary
  // project/persona/source invalidation itself is not cleanup debt — it no
  // longer marks the held target/provider use; a genuine physical release or
  // settlement failure still retains debt through the owner's own paths.
  function preparedFence(aggregate, reason) {
    if (aggregate.committed || aggregate.preparedInvalidated) return;
    aggregate.preparedInvalidated = true;
    for (const record of aggregate.records) { try { record.scope?.abort(reason); } catch { /* retained capability */ } }
    try { aggregate.signalSource.abort(reason); } catch { /* already aborted */ }
  }
  function invalidatePrepared(reason) {
    assertIncarnation();
    for (const { aggregate } of [...ledger.values()]) {
      if (!aggregate.committed) preparedFence(aggregate, Object.assign(fail("MIRA_SUBMISSION_PREPARED_INVALIDATED", 503), { reason }));
    }
  }
  function invalidateProjectContributions(change) {
    assertIncarnation();
    if (!change || !Array.isArray(change.projectIds) || !Array.isArray(change.sourceIds) || !Array.isArray(change.personaIds)) throw fail("MIRA_SUBMISSION_CONTRIBUTIONS_INVALID");
    for (const { aggregate } of [...ledger.values()]) {
      if (aggregate.committed) continue;
      const access = aggregate.projectAccess;
      const intersects = (access?.project?.id && change.projectIds.includes(access.project.id)) ||
        (access?.sources ?? []).some((source) => change.sourceIds.includes(source.id)) ||
        aggregate.records.some((record) => record.personaId !== null && change.personaIds.includes(record.personaId));
      if (intersects) preparedFence(aggregate, Object.assign(fail("MIRA_SUBMISSION_CONTRIBUTIONS_INVALIDATED", 503), { change }));
    }
  }
  // R03-N: the exact captured run law for MIRACLE privacy reads. True only for
  // a current semantic/branch_summary operation on this binding's exact
  // session generation with current project/source and target captures.
  // ---- H-R14 retirement and reporting joins ----
  function beginRetire() {
    if (retiring) return;
    retiring = true;
    for (const [wireId, entry] of [...ledger]) {
      if (!entry.transferred) { releaseLedger(wireId); continue; } // still resource-free: unreserve
      cancelCoordinator(entry.aggregate, "retired");
    }
  }
  async function quiesce() {
    // Join the owner-level submission work first.
    while (ownerPending.size) await Promise.allSettled([...ownerPending]);
    const results = await Promise.allSettled([...ledger.values()].map(({ aggregate }) => aggregate.settledPromise));
    const failed = results.filter((result) => result.status === "rejected").map((result) => result.reason);
    if (failed.length) throw new AggregateError(failed, "MIRA_SUBMISSIONS_CLEANUP_REQUIRED");
    if (retiring) {
      for (const { aggregate } of [...ledger.values()]) if (aggregate.cleanupDebt) throw aggregate.cleanupDebt;
    }
  }

  return Object.freeze({
    initialize, activate,
    validateFresh, discardFresh, submit,
    prepareContinuation, cancel, cancelRun, acknowledge, isCompacting,
    resolveLiveRun, resolveHostRun, resolveProjectRun, resolveSpecialistContext,
    recordContextReceipt, observeNativeRequest, verifyManagedArtifacts,
    invalidatePrepared, invalidateProjectContributions,
    beginRetire, quiesce,
  });
}
