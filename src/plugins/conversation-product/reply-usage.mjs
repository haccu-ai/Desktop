import { decodeTargetIdentity } from "../../lib/model-target-identity.mjs";
import { readTurnProjections } from "./turn-projection.mjs";

// Read-only presentation over Pi's active branch and MIRA's existing mapping.
// Never modify a vendor message or carry cost forward from a session total.
export function replyUsage(entries, chatId, browserId) {
  const speakers = [];
  for (const [key, {manager}] of entries) {
    const [conversationId, personaId] = JSON.parse(key);
    if (conversationId !== chatId) continue;
    const branch = manager.getBranch();
    const active = new Set(branch.map(entry => entry.id));
    const own = new Set(), subscription = new Set();
    for (const span of readTurnProjections(manager)) {
      if (!span.data || !active.has(span.entryId)) continue;
      // A visible answer may include several tool calls and provider replies.
      // Attribute only its interval, not the whole session or a sibling row.
      const ids = span.data.ownMessageIds;
      let start = 0;
      for (const row of span.data.rows) {
        const end = ids.indexOf(row.semanticAnchorId);
        if (end < start) continue;
        if (row.kind === "assistant" && row.id === browserId) {
          for (const id of ids.slice(start, end + 1)) {
            own.add(id);
            if (decodeTargetIdentity(span.pending.targetIdentity)?.p === "openai-chatgpt") subscription.add(id);
          }
        }
        if (row.kind === "assistant" || row.kind === "user") start = end + 1;
      }
    }
    if (!own.size) continue;
    const costs = [];
    let lastAssistant, direct;
    for (const entry of branch) {
      const message = entry.message;
      if (entry.type === "message") {
        lastAssistant = message.role === "assistant" && own.has(entry.id) ? message : null;
        direct = subscription.has(entry.id);
        if (lastAssistant) costs.push(price(message, false, direct));
      } else if (entry.type === "usage" && entry.kind === "cache_warm" && lastAssistant &&
        entry.provider === lastAssistant.provider && [lastAssistant.model,lastAssistant.responseModel].includes(entry.model)) {
        costs.push(price(entry, true, direct));
      } else if (entry.type === "compaction" || entry.type === "model_change") lastAssistant = null;
    }
    if (costs.length) speakers.push({personaId,costs});
  }
  return speakers;
}

function price(entry, warm, direct) {
  const cost = entry.usage?.cost;
  if (direct || ["llama.cpp","openai-codex","browser-import"].includes(entry.provider) ||
      !Number.isFinite(cost?.total) || cost.total < 0 || (!cost.totalFromProvider && cost.total === 0))
    return {kind:"unavailable", warm};
  return {kind:cost.totalFromProvider ? "reported" : "estimate", usd:cost.total, warm};
}
