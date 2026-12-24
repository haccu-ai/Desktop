// Return only identities admitted by this restore. Message copies use the
// same stable ID function as records.mjs; never match by title or filename.
import { stableId } from "../records.mjs";

export function reportLinks(records,restored,transfer) {
  const ids=restored?.reportMaps;
  const chats=new Map(), copies=new Set();
  for (const batch of transfer.batches) for (const entry of batch.entries) {
    chats.set(entry.key,entry.conversationId);
    if (entry.copy) copies.add(entry.key);
  }
  for (const row of transfer.recoverable) chats.set(row.key,row.id);
  const messages=[];
  function passage(id) {
    if (typeof id!=="string") return;
    try {
      let parts=JSON.parse(id);
      if (parts?.[0]==="note" && parts.length===2) parts=JSON.parse(parts[1]);
      if (Array.isArray(parts) && parts.length===3 && copies.has(parts[0]) && typeof parts[1]==="string")
        messages.push([JSON.stringify(parts),stableId("mira","message",parts[0],parts[1],transfer.ledgerId)]);
    } catch { /* not a passage */ }
  }
  if (copies.size) for (const [key,raw] of Object.entries(records)) {
    if (key.startsWith("mira.report.passage.")) passage(key.slice("mira.report.passage.".length));
    else if (key.startsWith("mira.report.draft.")) {
      try {
        const data=JSON.parse(raw);
        for (const row of Array.isArray(data?.drafts)?data.drafts:[data])
          if (Array.isArray(row?.refs)) for (const ref of row.refs) passage(ref?.id);
      } catch { /* malformed draft is skipped by its owner */ }
    }
  }
  return {records,ids:{...ids,chats:[...chats],messages}};
}
