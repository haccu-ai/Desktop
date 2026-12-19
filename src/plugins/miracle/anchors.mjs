import { createHash } from "node:crypto";

const reasons = new Set(["constraint", "correction", "decision", "evidence", "tacit_signal", "exact_wording", "other"]);
const hash = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const lexical = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function textOf(entry) {
  if (entry?.type !== "message" || !["user", "assistant"].includes(entry.message?.role)) return null;
  const content = entry.message.content;
  let text;
  if (typeof content === "string" && entry.message.role === "user") text = content;
  else if (Array.isArray(content) && content.length && content.every((part) => part?.type === "text" && typeof part.text === "string")) text = content.map((part) => part.text).join("\n");
  else return null;
  return text.replace(/\r\n?/g, "\n");
}
function validCandidate(item) {
  return item && typeof item.entryId === "string" && reasons.has(item.reason) && Number.isInteger(item.priority) && item.priority >= 1 && item.priority <= 5;
}

// entries is a current public manager.getBranch() snapshot, oldest first.
export function selectAnchors({ entries, retained = [], candidates = [], tailEntryIds, anchorAllowance, estimateTokens, signal }) {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(anchorAllowance) || anchorAllowance < 0 || anchorAllowance > 16000 || !Array.isArray(entries) || !(tailEntryIds instanceof Set) || typeof estimateTokens !== "function") throw new TypeError("MIRACLE_ANCHOR_DEPENDENCY_INVALID");
  const source = new Map(), duplicate = new Set(), selected = new Map(), changed = new Set();
  entries.forEach((entry, order) => {
    if (source.has(entry.id)) duplicate.add(entry.id);
    source.set(entry.id, { entry, order });
  });
  function materialize(item, retainedItem) {
    signal?.throwIfAborted();
    if (!validCandidate(item) || duplicate.has(item.entryId) || tailEntryIds.has(item.entryId)) return null;
    const found = source.get(item.entryId);
    const text = textOf(found?.entry);
    if (text === null || !text.length) return null;
    const role = found.entry.message.role, contentHash = hash(text);
    if (retainedItem && (item.contentHash !== contentHash || item.role !== role)) {
      changed.add(item.entryId);
      return null;
    }
    const estimatedTokens = estimateTokens({ role: "user", content: text, timestamp: 0 });
    if (!Number.isSafeInteger(estimatedTokens) || estimatedTokens < 0 || estimatedTokens > 4000) return null;
    const reference = Object.freeze({ entryId: item.entryId, role, reason: item.reason, priority: item.priority, contentHash, estimatedTokens });
    return Object.freeze({ reference, text, order: found.order });
  }
  for (const item of retained) { const value = materialize(item, true); if (value) selected.set(item.entryId, value); }
  // Choose duplicate suggestions deterministically, then replace retained intent.
  const proposed = new Map();
  for (const item of candidates) {
    if (!validCandidate(item)) continue;
    const old = proposed.get(item.entryId);
    if (!old || item.priority < old.priority || (item.priority === old.priority && lexical(item.reason, old.reason) < 0)) proposed.set(item.entryId, item);
  }
  for (const item of proposed.values()) {
    if (changed.has(item.entryId)) continue;
    const value = materialize(item, false);
    if (value) selected.set(item.entryId, value);
  }
  for (const id of changed) selected.delete(id);
  const resolved = [...selected.values()].sort((a, b) => a.reference.priority - b.reference.priority || b.order - a.order || lexical(a.reference.entryId, b.reference.entryId));
  signal?.throwIfAborted();
  let remaining = anchorAllowance;
  return Object.freeze(resolved.filter(({ reference }) => {
    if (reference.estimatedTokens > remaining) return false;
    remaining -= reference.estimatedTokens;
    return true;
  }));
}

export function anchorReferences(resolved) { return Object.freeze(resolved.map((item) => item.reference)); }
