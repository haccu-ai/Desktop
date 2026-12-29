import {replyTokens} from "./reply-tokens.mjs";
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
    // Stock renders assistant → tool(s) → assistant as one reply, even
    // across continuation projections. Follow only that active parent chain.
    let group = [], previous, matched = false;
    spans: for (const span of readTurnProjections(manager)) {
      if (!span.data || !active.has(span.entryId)) continue;
      const ids = span.data.ownMessageIds;
      const direct = decodeTargetIdentity(span.pending.targetIdentity)?.p === "openai-chatgpt";
      let start = 0;
      for (const row of span.data.rows) {
        const end = ids.indexOf(row.semanticAnchorId);
        if (end < start) continue;
        if (row.parentId !== previous?.id || row.kind === "user" ||
            (row.kind === "assistant" && previous?.kind !== "tool")) {
          if (matched) break spans;
          group = [];
        }
        if (row.kind !== "user") {
          for (const id of ids.slice(start,end+1)) group.push({id,direct});
          if (row.kind === "assistant" && row.id === browserId) matched = true;
        }
        previous = row;
        start = end+1;
      }
    }
    if (matched) for (const {id,direct} of group) {
      own.add(id);
      if (direct) subscription.add(id);
    }
    if (!own.size) continue;
    const costs = [], warm = new Set();
    let lastAssistant, direct;
    for (const entry of branch) {
      const message = entry.message;
      if (entry.type === "message") {
        lastAssistant = message.role === "assistant" && own.has(entry.id) ? message : null;
        direct = subscription.has(entry.id);
        if (lastAssistant) costs.push(price(message, false, direct));
      } else if (entry.type === "usage" && entry.kind === "cache_warm" && lastAssistant &&
        entry.provider === lastAssistant.provider && [lastAssistant.model,lastAssistant.responseModel].includes(entry.model)) {
        warm.add(entry.id);
        costs.push(price(entry, true, direct));
      } else if (entry.type === "compaction" || entry.type === "model_change") lastAssistant = null;
    }
    if (costs.length) speakers.push({personaId,costs,usage:replyTokens(branch,own,warm)});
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
