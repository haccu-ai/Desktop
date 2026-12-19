import { isDeepStrictEqual } from "node:util";

export function evidenceRole(entry) {
  if (entry?.type !== "message" || !["user", "assistant"].includes(entry.message?.role)) return null;
  const { role, content } = entry.message;
  return (role === "user" && typeof content === "string") ||
    (Array.isArray(content) && content.length > 0 && content.every((part) => part?.type === "text" && typeof part.text === "string")) ? role : null;
}
// Ambiguous equal messages never acquire a guessed canonical ID.
export function matchingEntryIds(messages, entries) {
  const ids = new Set();
  for (const message of messages) {
    for (const entry of entries) if (entry.type === "message" && isDeepStrictEqual(entry.message, message)) ids.add(entry.id);
  }
  return ids;
}
export function captureSources(preparation, entries, convertToLlm) {
  const span = [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages];
  const messages = [], entryIds = [];
  for (const message of span) {
    const converted = convertToLlm([message]);
    const matches = entries.filter((entry) => evidenceRole(entry) && isDeepStrictEqual(entry.message, message));
    if (converted.length === 1 && matches.length === 1) entryIds.push({ messageIndex: messages.length, entryId: matches[0].id, role: matches[0].message.role });
    messages.push(...converted);
  }
  return structuredClone({ messages, entryIds });
}
export function previousEvidence(predecessor, entries) {
  if (!predecessor) return [];
  const ids = new Set(predecessor.data.anchors.map((item) => item.entryId));
  for (const [key, value] of Object.entries(predecessor.data.canonicalState)) {
    for (const item of key === "objective" ? (value ? [value] : []) : value) {
      for (const id of item.evidenceEntryIds ?? []) ids.add(id);
    }
  }
  return [...ids].sort().flatMap((entryId) => {
    const found = entries.filter((entry) => entry.id === entryId);
    const role = found.length === 1 ? evidenceRole(found[0]) : null;
    return role ? [{ entryId, role }] : [];
  });
}
export function completeUsage(usage) {
  const keys = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"];
  if (!usage || !keys.every((key) => Number.isSafeInteger(usage[key]) && usage[key] >= 0)) return undefined;
  return Object.fromEntries(keys.map((key) => [key, usage[key]]));
}
