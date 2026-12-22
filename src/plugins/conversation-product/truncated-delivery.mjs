import { browserMessageCorrelationDigests } from "./browser-message.mjs";

// #689: older clients surfaced text from truncated attempts before the safe
// failure. The projection recorded only that failure. Check BOTH exact
// messages on the validated span; never import the browser's text into Pi.
const failure = { role: "assistant", content: "_The conversation could not be completed._" };
const digest = browserMessageCorrelationDigests(failure).requestMessageSha256;

export function matchesTruncatedDelivery(manager, projections, row, message) {
  if (row.requestMessageSha256 !== digest || row.requestMessageIdentitySha256 !== digest ||
      message?.role !== "assistant" || typeof message.content !== "string") return false;
  const projection = projections.find(item => item.entryId === row.projectionEntryId);
  const { data, pending } = projection ?? {};
  if (data?.outcome !== "error" || data.replaces !== null || pending.mode !== "user" ||
      pending.personaId !== null || pending.conference || data.rows.length !== 2 ||
      data.rows[1].id !== row.id || data.ownMessageIds.at(-1) !== row.semanticAnchorId ||
      data.ownMessageIds[0] !== data.rows[0].semanticAnchorId || data.rows[0].kind !== "user") return false;
  let prefix = "";
  for (const id of data.ownMessageIds.slice(1)) {
    const attempt = manager.getEntry(id)?.message;
    if (attempt?.role !== "assistant" || attempt.stopReason !== "length" ||
        !Array.isArray(attempt.content)) return false;
    for (const part of attempt.content) {
      if (part?.type !== "text" || typeof part.text !== "string") return false;
      prefix += part.text;
    }
  }
  return prefix !== "" && browserMessageCorrelationDigests(message).requestMessageSha256 ===
    browserMessageCorrelationDigests({ ...failure, content: prefix + failure.content }).requestMessageSha256;
}
