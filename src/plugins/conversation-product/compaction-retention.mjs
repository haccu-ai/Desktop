import { isDeepStrictEqual } from "node:util";
import { estimateTokens, findCutPoint } from "@earendil-works/pi-coding-agent";

// keepRecentTokens that retains whole recent turns within a quarter of the window
// (at most 20,000), or null where Pi's pressure retention must apply: the newest
// turn alone exceeds the bound, or every turn fits and nothing would be summarised.
export function wholeTurnKeep(messages, windowTokens) {
  const bound = Math.min(20000, Math.floor(windowTokens / 4));
  let total = 0, kept = null;
  for (let index = messages.length - 1; index >= 0 && messages[index].role !== "compactionSummary"; index--) {
    total += estimateTokens(messages[index]) ?? 0;
    if (messages[index].role !== "user") continue;
    if (total > bound) return kept === null ? null : Math.max(1, kept);
    kept = total;
  }
  return null;
}

export const sessionMark = manager => Object.freeze({ leafId: manager.getLeafId(), entries: manager.getEntries().length });

// True only when exactly one compaction entry was appended to the marked leaf and
// the projection and the Pi session's own messages both begin from its summary.
export function savedSummaryVerified(manager, mark, sessionMessages) {
  const entries = manager.getEntries(), leaf = manager.getEntry(manager.getLeafId());
  if (entries.length !== mark.entries + 1 || leaf?.type !== "compaction" || leaf.parentId !== mark.leafId) return false;
  const { messages } = manager.buildSessionContext();
  const lead = leaf.systemMessage ? [leaf.systemMessage] : [], summary = messages[lead.length];
  return isDeepStrictEqual(messages.slice(0, lead.length), lead) && summary?.role === "compactionSummary" && summary.summary === leaf.summary
    && Array.isArray(sessionMessages) && isDeepStrictEqual([...sessionMessages], messages);
}

// Pi 1.11 omits the failed reply during recovery. Ask its public cut helper
// about the effective tail, never raw entries from an earlier compaction.
export function recoveryKeep(messages, configured, toolFallback) {
  const last = messages.at(-1);
  const failed = last?.role === "assistant" && ["length", "error"].includes(last.stopReason);
  const tail = messages.slice(messages.findLastIndex(m => m.role === "compactionSummary") + 1, failed ? -1 : undefined);
  const pending = tail.length - 1;
  if (!tail.length) return;
  const entries = tail.map(message => ({ type: "message", message }));
  const cut = findCutPoint(entries, 0, entries.length, configured).firstKeptEntryIndex;
  const releasesHistory = tail.slice(0, cut).some(m => m.role !== "system");
  // Pi controls splitting an active tool exchange. Only shorten retention
  // if there would otherwise be no history at all for Pi to summarize.
  if (toolFallback !== undefined) return releasesHistory ? undefined : Math.min(configured, toolFallback);
  if (tail[pending].role !== "user" || (cut < pending && releasesHistory)) return;

  // Crossing the unresolved input alone isn't enough when Pi inserted a
  // system update just before it. Reach the preceding Pi-eligible boundary.
  const previous = findCutPoint(entries, 0, pending, 1).firstKeptEntryIndex;
  const start = previous === pending || tail[previous].role === "system" ? previous : previous + 1;
  return tail.slice(start).reduce((n, m) => n + estimateTokens(m), 1);
}
