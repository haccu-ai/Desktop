import { publicSpeech } from "./speaking-round.mjs";
import { emptyAnswer, unpublishedAttempt, terminalPartialText, providerFailure, needsModelChoice, personaFailureReason } from "./provider-failure.mjs";
import { rememberConferenceDelta, rememberConferenceTool } from "./conference-rows.mjs";
// S0-A (J4A-E-P1-023): exact projection/publication helpers extracted from
// submissions.mjs (C-R6 segment serialization, C-R8/C-R9 span rows, R02-F/G/H
// segment/row truth, R02-J receipt). No owner state: every owner capture is an
// explicit deps parameter or a plain import; the owner's exact row-message map
// is passed in per owner.
import { randomUUID } from "node:crypto";
import { readTurnProjections } from "./turn-projection.mjs";
import {
  steeringRow, personaHeading, assistantBrowserMessage, browserRow, createRowMinter,
  publishPendingTurn, publishCompletedTurn, assistantDeltaChunks, stockTerminalChunk,
} from "./stream-projection.mjs";

import { projectToolAssistant, observeNativeToolRejection, visibleNativeMessage, hiddenNativeEntry, assertNativeToolRejectionsSettled } from "./native-tool-validation.mjs";

const fail = (code, status = 409) => Object.assign(new Error(code), { code, status });
// Preserve the generic fallback for failed turns. Never persist raw
// diagnostics, provider text, credentials or paths in the public row.
const SAFE_FAILURE_MESSAGE = "The conversation could not be completed.";
function failureMessage(aggregate, record) {
  return aggregate.records.length > 1 && record.persona
    ? "Select just this persona and send your request again to retry its answer."
    : SAFE_FAILURE_MESSAGE;
}
  // C-R6: one stock completion identity per presentation segment; the original
  // submitted model identity is preserved in every projected chunk.
export   function sseStateFor(segment, intake) {
    return {
      segment,
      chunkId: `chatcmpl-${randomUUID()}`,
      created: Math.floor(Date.now() / 1000),
      model: typeof intake.body.model === "string" && intake.body.model ? intake.body.model : intake.body.__mira_target_v1,
      terminal: false,
    };
  }

  // Serialize one composed assistant presentation into the current segment
  // (append before release to readers; a thrown append is debt, not a second
  // response).
export   function appendAssistantSse(aggregate, text, reasoning, toolCalls, deps) {
    const sse = aggregate.sse;
    if (!sse || sse.terminal || aggregate.cancelling) return;
    rememberConferenceDelta(aggregate, text, reasoning, toolCalls);
    for (const bytes of assistantDeltaChunks({ text, reasoning, toolCalls, model: sse.model, chunkId: sse.chunkId, created: sse.created })) {
      deps.continuity.append(sse.segment, bytes);
    }
  }

  // Close the segment with its actual terminal reason plus [DONE]; a terminal
  // (tool_calls) segment is never re-closed.
export   function closeSseSegment(aggregate, finishReason, deps) {
    const sse = aggregate.sse;
    if (!sse || sse.terminal || aggregate.cancelling) return;
    for (const bytes of stockTerminalChunk({ model: sse.model, chunkId: sse.chunkId, created: sse.created, finishReason })) {
      deps.continuity.append(sse.segment, bytes);
    }
    sse.terminal = true;
    deps.continuity.finish(sse.segment);
  }

  // R02-G: the finalized shared browser row truth, built once from the exact
  // ordered visible conversion. For append the browser retains its complete
  // visible prefix exactly; every participating persona then contributes its
  // heading, successful text (or its retained safe error row) in selection
  // order. The request/content digests derive from this one final message.
export   function compositeSpanMessage(aggregate, deps) {
    const { intake } = aggregate;
    let content = "";
    let reasoning = "";
    if (intake.requestedMode === "append") {
      // C-R9: the browser retains its complete visible prefix exactly.
      const previous = previousBrowserAssistant(aggregate.intake);
      content += previous.content;
      if (typeof previous.reasoning_content === "string") reasoning += previous.reasoning_content;
    }
    for (const record of aggregate.records) {
      if (record.observer) continue;
      const heading = speakerHeading(aggregate, record);
      // The composite is the exact ordered visible conversion: every assistant
      // text actually streamed (with its exact streamed heading) in dispatch
      // order, then each failed persona's retained safe error text.
      const assistant = record.settled.filter((item) => item.role === "assistant").at(-1);
      if (assistant?.message && record.outcome === "success") {
        const message = assistantBrowserMessage(assistant.message, assistant.id === record.headingAssistantId ? heading : "");
        content += record.publicReplies?.has(assistant.id) ? (assistant.id === record.headingAssistantId ? heading : "") + record.publicReplies.get(assistant.id) : message.content;
        if (typeof message.reasoning_content === "string") reasoning += message.reasoning_content;
      } else if (record.outcome === "success") {
        content += heading;
      }
      if (record.outcome !== "success") {
        const message = deps.rowMessages.get(record.errorRows[0])?.message
          ?? Object.freeze({ role: "assistant", content: heading + `_This persona could not respond: ${failureMessage(aggregate, record)}_` });
        content += message.content;
        if (typeof message.reasoning_content === "string") reasoning += message.reasoning_content;
      }
    }
    return Object.freeze({ role: "assistant", content, ...(reasoning ? { reasoning_content: reasoning } : {}) });
  }

  // R02-F: the persisted-bridge handler advances the per-segment spans. Each
  // assistant is serialized into the current SSE segment once; a tool group
  // publishes against the current segment's assistant row; a complete group
  // result boundary closes the current span and opens the next segment's
  // pending before the vendor appends the next assistant.
export   function onMessagePersisted(aggregate, record, inventory, entry, deps) {
    // Pi still persists its actual aborted terminal message; cancellation
    // forbids publishing further text or activating a newly completed tool group.
    if (entry.role === "toolResult" && observeNativeToolRejection(record, entry)) return;
    if (entry.role === "assistant") {
      // Pi owns retries and retains failed attempts. They are not separate
      // browser answers; final failure is projected once after settlement.
      if (unpublishedAttempt(entry.message, record.hasTools)) {
        // Pi emits an error result for every truncated call, even valid-looking ones.
        if (entry.message?.stopReason === "length") projectToolAssistant(record, entry, inventory.definitions);
        return;
      }
      const projected = projectToolAssistant(record, entry, inventory.definitions,
        (definitions, calls) => deps.toolProjection.validateGroupArguments(definitions, calls));
      // Do not offer a browser execution for a call Pi rejects natively.
      // The native loop persists its own error and can correct the arguments.
      if (aggregate.cancelling || projected.hidden) return;
      const { calls } = projected;
      // C-R6: serialize this composed assistant row once into the current
      // segment, before any release to readers (headings are projection).
      try {
        const streamedHeading = record.headingEmitted ? "" : speakerHeading(aggregate, record);
        const composed = assistantBrowserMessage(projected.message);
        const speech = publicSpeech(aggregate, record,entry.id,composed.content);
        record.headingEmitted = true;
        if (streamedHeading) record.headingAssistantId = entry.id;
        appendAssistantSse(aggregate, streamedHeading + speech, composed.reasoning_content, calls, deps);
      } catch (cause) { try { record.operation?.markCleanupDebt(cause); } catch { /* retained */ } }
      if (!calls.length) {
        // No tool calls: with no tool round yet the span completes in phase 2;
        // after a tool round this assistant is the final segment's assistant
        // and completes the span now, before the next vendor step.
        if (record.hasTools && !aggregate.conferenceRows) completeSpan(aggregate, record, true, deps);
        return undefined;
      }
      // T13 claim-integrity residual: the public Pi validator must accept
      // each complete ordinary argument object unchanged before the group is
      // published (a changed/coerced result is malformed).
      try {
        deps.handoff.activateRun?.(record.runRef);
      } catch (cause) {
        throw cause;
      }
      // R02-F: the group links the current segment's assistant row — the
      // accepted continuation's fresh output row after the first round, never
      // a row captured from the original segment.
      let published;
      try {
        published = deps.handoff.publishGroup?.(record.runRef, { assistantEntryId: aggregate.currentSegment?.outputAssistantId ?? record.segmentOutputRowId ?? entry.id, calls });
      } catch (cause) {
        throw cause;
      }
      record.hasTools = true;
      // R25: the exact group identity returned by publishGroup is retained on
      // the record; the span completion consumes it, never a derived index.
      record.group = { groupId: published?.groupId ?? null, callIds: calls.map((call) => call.id), count: 0 };
      // tool_calls terminates only the presentation segment; the semantic
      // wait belongs to the T02 handoff group deadline.
      try { closeSseSegment(aggregate, "tool_calls", deps); }
      catch (cause) { try { record.operation?.markCleanupDebt(cause); } catch { /* retained */ } }
      return published;
    }
    if (aggregate.cancelling) return;
    if (entry.role === "toolResult" && record.group && record.group.callIds.includes(entry.message.toolCallId)) {
      if (aggregate.conferenceRows) rememberConferenceTool(aggregate, record, entry, deps);
      record.group.count += 1;
      if (record.group.count === record.group.callIds.length) {
        const closedGroupId = record.group.groupId ?? null;
        record.group = null;
        // R25: carry the exact group identity into the span completion the
        // boundary is constructing (its tool rows read their presentation
        // from the handoff's accepted group record under this identity).
        record.groupId = closedGroupId;
        // The complete result boundary closes the current span and opens the
        // next segment's pending from the accepted continuation's exact
        // identity (already current on the aggregate before any result cell
        // resumed the Pi operation).
        if (aggregate.conferenceRows) record.headingEmitted = false;
        else completeSpan(aggregate, record, false, deps);
      }
    }
    return undefined;
  }

  // R02-F: complete the current span under its still-held admission and, for a
  // non-final span, advance the record to the next segment's pending. The
  // final span's outcome is the final assistant's actual stop reason; a
  // non-success final outcome retains its safe error row (R02-H). The
  // completion and the next pending publish synchronously inside the boundary
  // job, before the vendor appends the next assistant.
export   function completeSpan(aggregate, record, final, deps) {
    if (final) assertNativeToolRejectionsSettled(record);
    const own = record.bridge.persisted.slice(record.spanMessageStart);
    let outcome = "success";
    if (final) {
      const lastAssistant = record.bridge.persisted.filter((item) => item.role === "assistant").at(-1);
      const stopReason = lastAssistant ? record.manager.getEntries().find((entry) => entry.id === lastAssistant.id)?.message?.stopReason : null;
      if (stopReason !== "stop") outcome = "error";
    }
    if (outcome === "error" && !record.errorRows.length) {
      record.errorRows = [errorRowFor(aggregate, record, record.pendingBaseBrowserAnchorId, deps)];
      const rowMessage = deps.rowMessages.get(record.errorRows[0])?.message;
      try {
        appendAssistantSse(aggregate, rowMessage?.content ?? "", rowMessage?.reasoning_content, [], deps);
      } catch (cause) { try { record.operation?.markCleanupDebt(cause); } catch { /* retained */ } }
    }
    record.pendingCompleted = true;
    if (outcome === "success") record.terminalAssistantRowId = record.segmentOutputRowId;
    record.completedEntryId = publishCompletedTurn({ operation: record.operation, session: record.admission, manager: record.manager,
      completed: { pendingEntryId: record.pendingEntryId, ownMessageIds: Object.freeze(own.map((item) => item.id)),
        rows: Object.freeze(buildSpanRows(aggregate, record, own, outcome, null, deps)),
        outcome, replaces: record.spanIndex === 0 ? (record.replaces ?? null) : null } });
    if (record.spanIndex === 0) record.replaces = null; // the replaces law binds the first span only
    record.spanOpen = !final;
    if (record.spanOpen) record.groupId = null; // R25: consumed; the next span must not reuse the previous group's message map
    if (final) return;
    record.headingEmitted = false;
    // Advance the span to the accepted continuation's exact segment identity
    // and open the next segment's pending under the result boundary.
    const cont = aggregate.currentSegment;
    record.spanIndex += 1;
    // Steering belongs to the span being opened; the span just completed above
    // was built before this capture and never sees it.
    record.spanSteering = cont.steering ?? null;
    record.spanMessageStart = record.bridge.persisted.length;
    record.segmentSnapshotId = cont.snapshotId;
    record.segmentOutputRowId = cont.outputAssistantId;
    record.spanAssistantParentId = cont.tools.length ? cont.tools.at(-1).id : record.spanAssistantParentId;
    record.pendingBaseBrowserAnchorId = record.spanAssistantParentId;
    record.baseBrowserAnchorId = record.spanAssistantParentId;
    record.pendingEntryId = publishPendingTurn({ operation: record.operation, session: record.admission, manager: record.manager,
      pending: { targetIdentity: record.route.target.identity, turnId: randomUUID(), conversationId: aggregate.intake.conversationId, personaId: record.personaId, mode: "next-turn",
        snapshotId: cont.snapshotId, basePiEntryId: own.at(-1).id, baseBrowserAnchorId: record.pendingBaseBrowserAnchorId } });
    if (record.spanSteering) record.session.steer(record.operation, record.spanSteering.text);
  }

  // Row chains advance monotonically from the pending base anchor; the
  // rank-0 (unanchored) error row therefore precedes anchored rows (C-R9).
  // R02-F: one span's rows are built from its own persisted messages — the
  // assistant row takes the span's segment output row id (the accepted
  // continuation's fresh row after the first round), tool rows take the
  // admitted continuation's browser row ids in call order, and every row
  // carries the span's segment snapshot id. Phase-2 spans reference the
  // finalized shared row truth (R02-G); mid-loop spans carry their own.
export   function buildSpanRows(aggregate, record, own, outcome, compositeMessage, deps) {
    if (record.outcome != null) assertNativeToolRejectionsSettled(record);
    const minter = aggregate.minter ?? createRowMinter(aggregate.intake.snapshot);
    const { intake } = aggregate;
    const entryMessage = (id) => id ? record.manager.getEntries().find((entry) => entry.id === id && entry.type === "message")?.message : undefined;
    const rows = [];
    let parentId = record.pendingBaseBrowserAnchorId;
    if (intake.requestedMode === "user" && record.spanIndex === 0) {
      const userItem = own.find((item) => item.role === "user");
      // R25: the user row digests the exact wire user message — the trigger
      // snapshot node's validated requestIndex into intake.messages (the Pi
      // entry form is the semantic anchor, never a digest source).
      const triggerNode = intake.snapshot.nodes.find((entry) => entry.id === intake.action.triggerUserId);
      const userIndex = Number.isSafeInteger(triggerNode?.requestIndex) && triggerNode.requestIndex >= 0 ? triggerNode.requestIndex : intake.messages.length - 1;
      const userMessage = intake.messages[userIndex];
      if (!userMessage || userMessage.role !== "user") throw fail("MIRA_STREAM_ROW_INVALID");
      const userRow = browserRow({ message: userMessage, id: intake.action.triggerUserId,
        parentId: record.baseBrowserAnchorId, kind: "user", snapshotId: record.segmentSnapshotId, semanticAnchorId: userItem?.id ?? null });
      deps.rowMessages.set(userRow, { message: userMessage });
      rows.push(userRow);
      parentId = userRow.id;
    }
    if (record.spanSteering) {
      const row = steeringRow(record, own, parentId, entryMessage, deps.rowMessages);
      rows.push(row);
      parentId = row.id;
    }
    for (const item of own) {
      if (hiddenNativeEntry(record, item.id)) continue;
      if (item.role === "user" && (record.spanSteering || intake.requestedMode === "user" && record.spanIndex === 0)) continue;
      if (item.role === "assistant") {
        const source = visibleNativeMessage(record, item.id, entryMessage(item.id));
        if (unpublishedAttempt(source, record.hasTools)) continue;
        // The row carries exactly the heading actually streamed for this
        // assistant (the persona's heading on the first streamed assistant;
        // continuation assistants stream none).
        const heading = item.id === record.headingAssistantId ? speakerHeading(aggregate, record) : "";
        const visibleSource = record.publicReplies?.has(item.id) && source ? {...source,content:[...source.content.filter(part=>part.type!=="text"),{type:"text",text:record.publicReplies.get(item.id)}]} : source;
        const message = compositeMessage ?? (visibleSource ? assistantBrowserMessage(visibleSource, heading) : Object.freeze({ role: "assistant", content: heading }));
        const row = browserRow({ message, id: record.segmentOutputRowId, parentId,
          kind: "assistant", snapshotId: record.segmentSnapshotId, semanticAnchorId: item.id });
        deps.rowMessages.set(row, { message });
        rows.push(row);
        parentId = row.id;
      } else if (item.role === "toolResult") {
        const resultMessage = entryMessage(item.id);
        const callId = resultMessage?.toolCallId ?? "";
        // A cancelled, still-unaccepted group has native error results but
        // no browser tool rows. Preserve its Pi entries in ownMessageIds; do
        // not invent a browser result that was never delivered.
        if (aggregate.cancelling && record.group?.callIds.includes(callId) &&
          !(aggregate.currentSegment?.tools ?? []).some(tool => tool.toolCallId === callId)) continue;
        // R25: the exact post-format browser message is read from the
        // handoff's accepted group record by (groupId, callId); Pi
        // toolContent/rawResult are never a presentation source (no
        // recreation, no fallback) — a missing record fails the span closed.
        const groupId = record.groupId ?? record.group?.groupId ?? null;
        const lookup = deps.handoff?.resolveBrowserToolMessage;
        if (typeof lookup !== "function" || !groupId || !callId) throw fail("MIRA_STREAM_ROW_INVALID");
        const toolMessage = lookup(record.runRef, { groupId, toolCallId: callId })?.browserMessage;
        if (!toolMessage || toolMessage.role !== "tool" || toolMessage.tool_call_id !== callId) throw fail("MIRA_STREAM_ROW_INVALID");
        const admitted = (aggregate.currentSegment?.tools ?? []).find((tool) => tool.toolCallId === callId);
        const row = browserRow({ message: toolMessage, id: admitted?.id ?? minter(), parentId,
          kind: "tool", snapshotId: record.segmentSnapshotId, semanticAnchorId: item.id });
        deps.rowMessages.set(row, { message: toolMessage });
        rows.push(row);
        parentId = row.id;
      }
    }
    if (outcome === "error" && record.errorRows.length) {
      // The frozen browser created one output row, not an extra error node.
      // All failed Pi attempts remain covered by ownMessageIds; only the
      // final native entry anchors the one visible safe failure.
      const message = compositeMessage ?? rowMessageFor(record.errorRows[0], deps);
      const retained = rows.filter(row => row.id !== record.segmentOutputRowId);
      const row = browserRow({ message, id: record.segmentOutputRowId,
        parentId: retained.at(-1)?.id ?? record.pendingBaseBrowserAnchorId,
        kind: "assistant", snapshotId: record.segmentSnapshotId,
        semanticAnchorId: own.at(-1)?.id ?? null });
      deps.rowMessages.set(row, { message });
      return [...retained, row];
    }
    return rows;
  }

export   const rowMessageFor = (row, deps) => deps.rowMessages.get(row)?.message ?? { role: row.kind === "user" ? "user" : row.kind === "tool" ? "tool" : "assistant", content: "" };

export   function markSpanIncomplete(aggregate, record, error) {
    if (!record.spanFailed) {
      record.spanFailed = true;
      if (!aggregate.failures.length) aggregate.failures.push(error);
    }
    // R29 C4-F02: single-owner invariant — once a span settles incomplete,
    // no earlier completed success remains current for this record. The
    // terminal stop/receipt predicates read exactly this cleared identity,
    // so a stale earlier span cannot satisfy final successful publication
    // after a later failed append.
    record.completedEntryId = null;
    try { record.admission.markIncomplete(); } catch { /* already fenced */ }
  }

  // R02-H: the retained row carries public-safe wording only, shared by
  // streaming and history. Provider diagnostics stay private.
export   function errorRowFor(aggregate, record, parentId, deps) {
    const minter = aggregate.minter ?? createRowMinter(aggregate.intake.snapshot);
    const heading = record.headingEmitted ? "" : speakerHeading(aggregate, record);
    record.headingEmitted = true;
    const failure = providerFailure(record, aggregate.projectAccess?.contributions);
    // A failed answer does not invalidate the current selection. Only
    // settings and account problems require a choice outside the thread.
    const needsChoice = needsModelChoice(failure);
    if (needsChoice && !record.failurePublished && aggregate.sse && !aggregate.sse.terminal && !aggregate.cancelling) {
      try {
        const event = JSON.stringify({choices: [], mira_provider_failure: failure});
        deps.continuity.append(aggregate.sse.segment, new TextEncoder().encode(`data: ${event}\n\n`));
        record.failurePublished = true;
      } catch { /* Presentation cannot interrupt the saved reply. */ }
    }
    const reason = personaFailureReason(record, failure);
    const text = reason ? "This persona could not respond. " + reason : needsChoice ? "Your request could not be completed." :
      failure && emptyAnswer(record.terminalProviderReply, record.hasTools) ? failure.message :
      record.persona ? "This persona could not respond: " + failureMessage(aggregate, record) : failureMessage(aggregate, record);
    const message = Object.freeze({role:"assistant", content:heading + terminalPartialText(record) + `_${text}_`});
    const row = browserRow({ message, id: minter(), parentId: parentId ?? record.baseBrowserAnchorId, kind: "assistant",
      snapshotId: record.segmentSnapshotId ?? aggregate.intake.snapshot.snapshotId, semanticAnchorId: null });
    deps.rowMessages.set(row, { message });
    return row;
  }

function speakerHeading(aggregate, record) {
  const target = record.route?.target;
  const modelName = target?.displayName || target?.model?.name || target?.model?.id;
  const attribution = target?.connectionName && modelName ? target.connectionName + " / " + modelName : "";
  return personaHeading(record.speechIndex ?? record.index, personaTitle(aggregate, record), record.personaId, attribution);
}

export   const personaTitle = (aggregate, record) => {
    const persona = (aggregate.projectAccess?.personas ?? []).find((entry) => entry.id === record.personaId);
    if (record.personaId === null) return null;
    const title = persona?.title ?? record.personaId;
    return title;
  };

  // R02-D: the previous assistant's browser message under the exact admitted
  // intake (the browser-validated anchor's retained visible prefix); the
  // explicit intake parameter keeps the aggregate out of the closure.
export   function previousBrowserAssistant(intake) {
    const { snapshot, messages, action } = intake;
    const node = snapshot.nodes.find((entry) => entry.id === action.anchorBrowserId);
    const index = node?.requestIndex ?? messages.length - 1;
    const previous = messages[index];
    if (previous?.role !== "assistant" || typeof previous.content !== "string") throw fail("MIRA_STREAM_ROW_INVALID");
    return Object.freeze({ role: "assistant", content: previous.content,
      ...(typeof previous.reasoning_content === "string" ? { reasoning_content: previous.reasoning_content } : {}) });
  }

  // R02-D: the previous turn's completed span final assistant row for this
  // exact persona (id, digests, parent); the replaced row's parent is
  // remembered on the record for the span row chain.
export   function previousAssistantRow(aggregate, record, deps) {
    const { conversationId } = aggregate.intake;
    const projections = readTurnProjections(record.manager);
    for (let index = projections.length - 1; index >= 0; index -= 1) {
      const { data, pending } = projections[index];
      if (data === null) continue;
      if (pending?.personaId !== record.personaId || pending?.conversationId !== conversationId) continue;
      const row = data.rows.filter((candidate) => candidate.kind === "assistant").at(-1);
      if (row) {
        record.replacesPreviousParentId = row.parentId;
        return { row, message: rowMessageFor(row, deps) };
      }
    }
    throw fail("MIRA_SUBMISSION_NO_PREVIOUS_TURN");
  }

export   const toolContent = (message) => (Array.isArray(message?.content) ? message.content.map((block) => block?.text ?? "").join("") : String(message?.content ?? ""));

export   function userContentText(intake) {
    const node = intake.snapshot.nodes.find((entry) => entry.id === intake.action.triggerUserId);
    const index = node?.requestIndex ?? intake.messages.length - 1;
    const message = intake.messages[index];
    return typeof message?.content === "string" ? message.content : JSON.stringify(message?.content ?? "");
  }

export   function admissionTail(record) {
    return record.manager.getBranch().filter((entry) => entry.type === "message").at(-1)?.id ?? null;
  }

  // C-R9: the append replaces field carries the previous turn's completed
  // projection entry, the replaced browser assistant row and its hash —
  // resolved for this exact persona under the admitted aggregate (R02-D);
  // the replaced row's parent is remembered for the span row chain.
export   function pendingReplaces(aggregate, record, action) {
    const { conversationId } = aggregate.intake;
    const projections = readTurnProjections(record.manager);
    for (let index = projections.length - 1; index >= 0; index -= 1) {
      const { entryId, data, pending } = projections[index];
      if (data === null) continue;
      if (pending?.personaId !== record.personaId || pending?.conversationId !== conversationId) continue;
      const row = data.rows.filter((candidate) => candidate.kind === "assistant").at(-1);
      if (!row) continue;
      record.replacesPreviousParentId = row.parentId;
      return Object.freeze({ projectionEntryId: entryId, browserAnchorId: action.anchorBrowserId,
        previousRequestMessageSha256: row.requestMessageSha256 });
    }
    throw fail("MIRA_SUBMISSION_NO_PREVIOUS_TURN");
  }

export   function selectOutcome(settled, afterTools = false) {
    // An error, length or aborted outcome is not promoted to success by EOF.
    const last = settled.filter((entry) => entry.role === "assistant").at(-1);
    return last?.message?.stopReason === "stop" && !emptyAnswer(last.message, afterTools) ? "success" : "error";
  }

  // R02-F/J: the final completion tombstone/receipt uses the current final
  // segment's exact identity — the accepted continuation chain's snapshot id,
  // output assistant id and receipt parent (the intake snapshot only when no
  // tool round advanced it). One durable completed-span witness per
  // successful persona; the unchanged observer and failed personas are not
  // successful receipt evidence.
export   function publishReceipt(aggregate, deps) {
    const { conversationId, action } = aggregate.intake;
    const segment = aggregate.currentSegment;
    deps.tombstones.create({
      coordinatorId: aggregate.coordinatorId, snapshotId: segment.snapshotId, conversationId,
      triggerUserId: action.triggerUserId, outputAssistantId: segment.outputAssistantId,
      receiptParentId: segment.receiptParentId,
    }, terminalPersonaWitnesses(aggregate), Date.now());
  }

export   function terminalPersonaWitnesses(aggregate) {
    return aggregate.records
      .filter((record) => record.outcome === "success")
      .map((record) => ({ manager: record.manager, projectionEntryId: record.completedEntryId, personaId: record.personaId }));
  }



  // R02-E (moved under R27/R07 from submission-admission): the endpoint-exact
  // historical next-turn classification, resolved in the pre-mutation plan
  // phase against the exact current browser boundary. A persona is an
  // unchanged observer only when the exact correlated turn already has a
  // successful completed assistant endpoint for that persona committed into
  // the current snapshot; a persona whose exact mapped endpoint is a
  // complete own tool-result boundary is an actual continuing persona;
  // a newly selected persona follows ordinary validated historical
  // realization and then its own actual continuation boundary. Failed,
  // ambiguous or incompatible endpoint mapping rejects before any persona
  // dispatch, and at least one actual continuing persona is required.
export function classifyNextTurn(aggregate, planFor) {
    const { conversationId, snapshot } = aggregate.intake;
    const state = aggregate.records.map((record) => {
      const tailEntry = record.manager.getBranch().filter((entry) => entry.type === "message").at(-1) ?? null;
      const tail = tailEntry?.id ?? null;
      const tailRole = tailEntry?.message?.role ?? null;
      let correlations = [];
      try { correlations = readCorrelation(record.manager); } catch { correlations = []; }
      let projections = [];
      try { projections = readTurnProjections(record.manager); } catch { projections = []; }
      const completed = projections.filter((entry) => entry.data !== null);
      // The exact mapping at the semantic tail: completed-span rows plus
      // correlations anchored there. authenticateBegin re-enforces the
      // exactly-one law at pending publication; the classification rejects
      // missing/ambiguous mapping before dispatch.
      const tailSpanRows = [];
      for (const entry of completed) {
        if (entry.pending.conversationId !== conversationId) continue;
        for (const row of entry.data.rows) if (tail !== null && row.semanticAnchorId === tail) tailSpanRows.push({ row, turnId: entry.pending.turnId, targetIdentity: entry.pending.targetIdentity });
      }
      const tailCorrelations = correlations.filter(({ data }) => tail !== null && data.piEntryId === tail);
      const tailMapped = tailSpanRows.length + tailCorrelations.length;
      // The persona's successful completed assistant endpoint anchored at the
      // semantic tail (its own terminal assistant, latest span wins).
      let endpoint = null;
      for (let index = completed.length - 1; index >= 0; index -= 1) {
        const { data, pending } = completed[index];
        if (pending.conversationId !== conversationId || data.outcome !== "success") continue;
        const row = data.rows.filter((candidate) => candidate.kind === "assistant" && candidate.semanticAnchorId === tail).at(-1);
        if (row) { endpoint = { row, turnId: pending.turnId }; break; }
      }
      // The endpoint must be committed into the current snapshot as a browser
      // assistant row (a post-boundary generated row is not this turn's
      // endpoint; an uncommitted endpoint follows ordinary realization).
      const endpointCommitted = Boolean(endpoint && snapshot.nodes.some((node) => node.id === endpoint.row.id && node.role === "assistant" && node.requestIndex !== null));
      return { record, tail, tailRole, tailMapped, tailSpanRows, boundaryTarget: tailSpanRows[0]?.targetIdentity ?? tailCorrelations[0]?.data.targetIdentity, endpoint, endpointCommitted };
    });
    // Actual continuing personas: exact mapped endpoint is a complete own
    // tool-result boundary (one span row or one correlation, never both).
    const continuing = state.filter((entry) => entry.tailRole === "toolResult" && entry.tailMapped === 1);
    if (!continuing.length) throw fail("MIRA_SUBMISSION_OBSERVER_ENDPOINT");
    // The correlated turn is the one that produced the boundary: the turn id
    // of a continuing persona's boundary span row (correlation-only
    // boundaries carry no turn id and skip the correlation check).
    const correlatedTurnId = continuing.map((entry) => entry.tailSpanRows[0]?.turnId ?? null).find((value) => value !== null) ?? null;
    for (const entry of state) {
      const { record } = entry;
      if (entry.tailRole === "toolResult" && entry.tailMapped === 1) {
        if (entry.boundaryTarget && entry.boundaryTarget !== record.route.target.identity)
          throw Object.assign(new Error("Restore this participant’s original model to continue its tool request."), { code: "MIRA_PERSONA_MODEL_CHANGED", status: 409 });
        record.classification = "continuing";
        record.plan = planFor(record);
        continue;
      }
      if (entry.endpoint && entry.endpointCommitted
        && (correlatedTurnId === null || entry.endpoint.turnId === correlatedTurnId)) {
        // The unchanged observer: zero semantic scope, zero dispatch. Its
        // plan is synthetic — prepareBrowserNavigation's own result (which
        // may propose realization of post-boundary rows) is never executed.
        record.classification = "observer";
        record.observerBase = { anchorEntryId: entry.tail, anchorRowId: entry.endpoint.row.id };
        record.plan = Object.freeze({ kind: "retain" });
        continue;
      }
      // Newly selected (or otherwise incompatible): ordinary validated
      // historical realization, then its own actual continuation boundary.
      const plan = planFor(record);
      if (!["realize", "navigate"].includes(plan.kind)) throw fail("MIRA_SUBMISSION_OBSERVER_ENDPOINT");
      record.classification = "newly-selected";
      record.plan = plan;
    }
  }
