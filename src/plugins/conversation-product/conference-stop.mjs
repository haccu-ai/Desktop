// Pi stores an observation of the shared browser segment when Stop interrupts
// a conference. An uncalled participant can then import the public transcript
// normally, even when the browser received only a prefix of the last answer.
const type = "mira.conference.stopped-segment.v1";

export function rememberConferenceStop(aggregate) {
  if (!aggregate.signal.aborted || !aggregate.conferenceRows) return;
  const {snapshot} = aggregate.intake;
  const user = snapshot.nodes.find(row => row.id === snapshot.triggerUserId);
  const segment = aggregate.currentSegment;
  const message = aggregate.conferenceRows.segments.get(segment) ?? {role:"assistant",content:""};
  if (message.tool_calls) return;
  const data = {conversationId:snapshot.conversationId, snapshotId:snapshot.snapshotId,
    triggerUserId:user.id, userSha256:user.requestMessageSha256, outputAssistantId:segment.outputAssistantId,
    content:message.content, reasoning:message.reasoning_content ?? ""};
  for (const record of aggregate.records) {
    record.manager.appendCustomEntry(type, {...data, projection:record.completedEntryId, skipped:!record.pendingEntryId});
  }
}

export function stoppedConferenceSegment(manager, match) {
  return manager.getBranch().findLast(entry => entry.customType === type && match(entry.data))?.data;
}

// Use the recorded stop on this Pi branch as authority, regardless of which
// provider supplied the terminal abort message.
export function projectedConferenceStop(manager, projection) {
  if (!projection.pending.conference) return;
  return stoppedConferenceSegment(manager, data =>
    data.projection === projection.entryId && data.conversationId === projection.pending.conversationId &&
    data.snapshotId === projection.pending.snapshotId &&
    projection.data.rows.some(row => row.kind === "assistant" && row.id === data.outputAssistantId));
}

export function receivedConferencePrefix(segment, message) {
  return message?.role === "assistant" && typeof message.content === "string" &&
    segment.content.startsWith(message.content) && !message.tool_calls &&
    (message.reasoning_content === undefined || typeof message.reasoning_content === "string" &&
      segment.reasoning.startsWith(message.reasoning_content));
}
