// The browser has one row per streamed segment. Each Pi session anchors the
// same public rows to its own preceding semantic message.
import { assistantBrowserMessage, browserRow } from "./stream-projection.mjs";

export function startConferenceRows(aggregate) {
  if (aggregate.intake.requestedMode === "user" && aggregate.records.length > 1) {
    aggregate.conferenceRows = { segments: new Map(), tools: new Map() };
  }
}
export function rememberConferenceDelta(aggregate, text, reasoning, calls) {
  const state = aggregate.conferenceRows;
  if (!state) return;
  const segment = aggregate.currentSegment;
  let message = state.segments.get(segment);
  if (!message) state.segments.set(segment, message = {role:"assistant",content:""});
  message.content += text || "";
  if (reasoning) message.reasoning_content = (message.reasoning_content || "") + reasoning;
  if (calls?.length) message.tool_calls = assistantBrowserMessage({role:"assistant",content:calls}).tool_calls;
}
export function rememberConferenceTool(aggregate, record, entry, deps) {
  const tool = aggregate.currentSegment.tools.find(row => row.toolCallId === entry.message.toolCallId);
  const message = deps.handoff.resolveBrowserToolMessage(record.runRef, {
    groupId:record.group.groupId, toolCallId:entry.message.toolCallId,
  })?.browserMessage;
  if (!tool || !message) throw new Error("MIRA_STREAM_ROW_INVALID");
  aggregate.conferenceRows.tools.set(tool.id, {message, entryId:entry.id, record});
}
export function conferenceRowsFor(aggregate, record, own, deps) {
  const state = aggregate.conferenceRows;
  if (!state || (!state.tools.size && !aggregate.discuss)) return null;
  const {intake} = aggregate;
  const user = intake.snapshot.nodes.find(node => node.id === intake.action.triggerUserId);
  let parentId = record.pendingBaseBrowserAnchorId;
  let anchor = own.find(entry => entry.role === "user")?.id ?? null;
  const rows = [];
  function append(message,id,snapshotId) {
    const row = browserRow({message,id,parentId,kind:message.role,snapshotId,semanticAnchorId:anchor});
    deps.rowMessages.set(row,{message});
    rows.push(row);
    parentId = id;
  }
  append(intake.messages[user.requestIndex],user.id,intake.snapshot.snapshotId);
  for (const [segment,message] of state.segments) {
    for (const tool of segment.tools) {
      const observed = state.tools.get(tool.id);
      if (observed.record === record) anchor = observed.entryId;
      append(observed.message,tool.id,segment.snapshotId);
    }
    const callId = message.tool_calls?.[0]?.id;
    const called = callId && own.find(entry => entry.role === "assistant" && entry.message.content.some(part => part.type === "toolCall" && part.id === callId));
    if (called) anchor = called.id;
    if (segment === aggregate.currentSegment) anchor = own.at(-1)?.id ?? anchor;
    append(message,segment.outputAssistantId,segment.snapshotId);
  }
  return rows;
}
