// Codex compaction blocks can be opaque to Pi. Project only the visible,
// verified imported prefix for this request. Never rewrite the Pi branch.
import { isDeepStrictEqual } from "node:util";
import { evidenceRole, recallText } from "./session-evidence.mjs";
import { recallHistory } from "./recall.mjs";

export function importWindow(messages, operation, readCurrent, estimateTokens, signal, settings, exceedsBudget, canFit) {
  if (!settings?.enabled || !Number.isSafeInteger(settings.keepRecentTokens) || operation.kind !== "semantic" || messages[0]?.role !== "user" ||
      messages[1]?.provider !== "browser-import" ||
      messages.some(m => m.role === "compactionSummary" || m.role === "branchSummary")) return;
  const current = readCurrent();
  if (!current.enabled || !current.privacyAllowed || current.entries.some(e => e.type === "compaction")) return;

  // Only plain, fully matched user/assistant pairs. A tool, attachment,
  // branch mismatch or different projection must follow ordinary Pi rules.
  const imported = new Set(current.entries.filter(e => e.type === "custom" &&
    e.customType === "mira.browser.correlation.v1" && e.data?.importProvenance).map(e => e.data.piEntryId));
  const pairs = [], byId = new Map();
  let count = 0;
  for (const entry of current.entries) {
    if (entry.type !== "message" || entry.message.role === "system") continue;
    if (!imported.has(entry.id)) break;
    const message = messages[count];
    if (!isDeepStrictEqual(entry.message, message) ||
        evidenceRole(entry) !== (count % 2 ? "assistant" : "user")) return;
    const tokens = estimateTokens(message);
    if (!Number.isFinite(tokens) || tokens < 0) return;
    if (count % 2 === 0) pairs.push(0);
    byId.set(entry.id, pairs.length - 1);
    pairs[pairs.length - 1] += tokens;
    count++;
  }
  // Retention only sizes optional history. Capacity includes the live tail,
  // mandatory prompt and output floor, and is owned by the session policy.
  const budget = Math.min(settings.keepRecentTokens, Math.floor(operation.C / 4));
  if (!(budget > 0) || pairs.length < 3 || count !== imported.size || count % 2 ||
      messages[count]?.role !== "user" || !exceedsBudget()) return;
  const last = pairs.length - 1;
  const keep = new Set([0, last]);
  let room = budget - pairs[0] - pairs[last];
  const mandatoryOnly = room <= 0;
  for (let i = last - 1; i > 0 && pairs[i] <= room; --i) {
    keep.add(i);
    room -= pairs[i];
  }

  // Reuse HACCU's branch-local recall ranking. Include whole exchanges
  // rather than turning untrusted quotations into instructions.
  const query = recallText({type:"message", message:messages.findLast(m => m.role === "user")})?.trim();
  if (query && !mandatoryOnly) {
    const { results } = recallHistory({
      input: { query: Array.from(query.slice(0,2048)).slice(0,1024).join(""), maxResults: 10 },
      readCurrent, signal,
      includeEntry: id => byId.has(id) && !keep.has(byId.get(id)),
    });
    let extra = Math.floor(budget / 4);
    for (const result of results) {
      const i = byId.get(result.entryId);
      if (i === undefined || keep.has(i) || pairs[i] > extra) continue;
      keep.add(i);
      extra -= pairs[i];
    }
  }
  // If overhead leaves too little room, try only the two boundary
  // exchanges and live tail. Never split them to force a fit.
  const project = () => {
    const selected = messages.filter((_,i) => i >= count || keep.has(Math.floor(i/2)));
    if (canFit(selected)) return {branchId:current.branchId, messages:selected};
  };
  const chosen = keep.size < pairs.length ? project() : undefined;
  if (chosen || keep.size === 2) return chosen;
  keep.clear();
  keep.add(0);
  keep.add(last);
  return project();
}
