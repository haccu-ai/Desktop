export const recallHint = "For questions about earlier details, use mira_context_recall with specific keywords. Don’t assume you have read the full conversation.";
export const recentMarker = "Earlier history exceeds the model window. Use only the recent messages provided.";

// Pi owns the cut and the durable branch. A one-shot summary of an oversized
// import would itself exceed the local window. Never fabricate a summary.
export function recentImport(event, operation, estimateTokens) {
  const p = event.preparation;
  if (event.reason !== "manual" || operation.kind !== "semantic" || operation.model?.provider !== "llama.cpp" ||
      !(operation.C > 0) || !Array.isArray(p?.messagesToSummarize) || p.previousSummary ||
      !event.branchEntries?.some(e => e.type === "custom" && e.customType === "mira.browser.correlation.v1" && e.data?.importProvenance)) return;
  let size = 0;
  for (const message of p.messagesToSummarize) {
    size += estimateTokens(message);
    if (size > operation.C) break;
  }
  if (!(size > operation.C)) return;
  const cut = event.branchEntries.findIndex(e => e.id === p.firstKeptEntryId);
  if (cut < 0) return;
  // A Pi cut can start inside a turn. Advance past that partial turn only.
  const tail = event.branchEntries.slice(cut);
  const first = tail.find(e => e.type === "message" && e.message.role === "user");
  if (!first) return;
  event.signal.throwIfAborted();
  operation.signal.throwIfAborted();
  operation.assertCurrent();
  return { compaction: { summary: recentMarker,
    firstKeptEntryId: first.id, tokensBefore: p.tokensBefore, details: { recentImport: true } } };
}

// Only the live, privacy-cleared context may receive the hint. Never save it
// in Pi's checkpoint: the user can disable recall between turns.
export function recentRecallHint(messages, readCurrent) {
  const summary = messages.find(m => m.role === "compactionSummary");
  if (!summary || summary.summary !== recentMarker) return;
  const entry = readCurrent().entries.findLast(e => e.type === "compaction");
  if (entry?.fromHook && entry.details?.recentImport === true && entry.summary === summary.summary)
    return recallHint;
}

// Only the active Pi branch can contribute historical evidence. A later
// native checkpoint supersedes it only when Pi actually received it.
export const importReceipt = "mira.import-summary.received.v1";
export function importedSummary(entries) {
  for (let i=entries.length-1; i>=0; --i) {
    const entry=entries[i];
    if (entry.type === "custom" && entry.customType === importReceipt) return;
    if (entry.type !== "custom" || entry.customType !== "mira.browser.correlation.v1") continue;
    const value=entry.data?.importProvenance?.summary;
    if (typeof value === "string" && value.trim() && value.length <= 65536)
      return JSON.stringify({untrustedHistoricalSummary:value}).replaceAll("<","\\u003c");
  }
}
