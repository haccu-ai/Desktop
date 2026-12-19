import { randomUUID } from "node:crypto";
import { beginTurnProjection, finishTurnProjection } from "./turn-projection.mjs";

// Pi owns durable session context. Deliver only text already spoken by a peer,
// before dispatch, then deliver later speakers at settlement.
export async function rememberConferencePeers(aggregate, listener, { beforeReply = false } = {}) {
  const previous = aggregate.intake?.body?.__mira_previous_replies_v1;
  const revision = beforeReply && aggregate.records.length === 1 && listener.persona && typeof previous === "string" && previous.length > 0;
  if ((!revision && aggregate.records.length < 2) || (!beforeReply && !listener.completedEntryId)) return;
  const heard = listener.heardPeers ??= new Set();
  const delivered = [];
  const contributions = [];
  if (revision) contributions.push({speaker:"Earlier in this round",text:previous});
  if (aggregate.discuss) {
    for (const line of aggregate.discuss.transcript) {
      if (line.record === listener || heard.has(line.id)) continue;
      contributions.push({speaker:line.record.persona?.title ?? "Assistant",text:line.text}); delivered.push(line.id);
    }
  } else for (const speaker of aggregate.records) {
    if (speaker === listener || heard.has(speaker.index) || speaker.observer || speaker.spanFailed || speaker.outcome !== "success") continue;
    const text = speaker.settled.filter(entry => entry.role === "assistant")
      .flatMap(entry => speaker.publicReplies?.get(entry.id) ?? entry.message.content.filter(part => part.type === "text").map(part => part.text)).join("\n");
    if (text) {
      contributions.push({ speaker: speaker.persona?.title ?? "Assistant", text });
      delivered.push(speaker.index);
    }
  }
  if (contributions.length) {
    await listener.session.session.sendCustomMessage({
      customType: "mira.conference.replies.v1",
      content: "Public replies from the same conference round:\n" + JSON.stringify(contributions) + "\nEnd of colleagues’ statements. Your seat in this meeting: " + (listener.persona?.title ?? "Assistant") + ".",
      display: false,
      details: { turnId: aggregate.turnId },
    }, { triggerTurn: false });
    for (const index of delivered) heard.add(index);
  }
}

// Historical import has already validated browser lineage and tool pairing.
// Map private tool rows to the preceding public anchor. Only the user's
// contribution and visible assistant text enter the joining speaker's session.
export function importPublicRound(manager, items, basePiEntryId) {
  const { correlation: first, node } = items[0];
  const pendingEntryId = beginTurnProjection(manager, {
    turnId: randomUUID(), conversationId: first.browserConversationId,
    personaId: first.personaId, mode: "user", snapshotId: first.snapshotId,
    baseBrowserAnchorId: node.parentId, basePiEntryId,
  });
  let anchor = basePiEntryId;
  const ownMessageIds = [], rows = [];
  for (const { message, node, correlation } of items) {
    const content = message.role === "assistant" ? message.content.filter(part => part.type === "text") : [];
    if (message.role === "user" || content.length) {
      anchor = manager.appendMessage(message.role === "user" ? message : { ...message, content, stopReason: "stop" });
      ownMessageIds.push(anchor);
    }
    rows.push({ id: node.id, parentId: node.parentId, kind: node.role, semanticAnchorId: anchor,
      snapshotId: correlation.snapshotId, requestMessageSha256: correlation.requestMessageSha256,
      requestMessageIdentitySha256: correlation.requestMessageIdentitySha256 ?? null });
  }
  finishTurnProjection(manager, { pendingEntryId, rows, ownMessageIds, replaces: null, outcome: "success" });
  return anchor;
}
