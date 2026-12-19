// Recover the former split recording: one participant stored the tool chain
// while the others stored the combined final reply at the pre-tool position.
import { browserMessageIdentitySha256 } from "./browser-message.mjs";
import { readTurnProjections } from "./turn-projection.mjs";

export const correctionType = "mira.browser.conference-row-correction.v1";
export function reconcileConferenceRows({records, intake}) {
  if (records.length < 2 || intake.requestedMode !== "user") return;
  if (!records.some(({manager}) => manager.getBranch().some(e => e.customType === "mira.browser.turn.projection.v1" &&
      e.data?.rows?.some(r => r.kind === "tool") && !manager.getEntry(e.data.pendingEntryId)?.data?.conference))) return;
  const participants = records.map(({manager}) => {
    const branch = new Set(manager.getBranch().map(e => e.id));
    return {manager, spans:readTurnProjections(manager).filter(span => branch.has(span.entryId) &&
      span.pending.conversationId === intake.conversationId && span.data?.outcome === "success")};
  });
  const nodes = intake.snapshot.nodes;
  for (const owner of participants) for (const start of owner.spans) {
    if (start.pending.conference || start.pending.mode !== "user" || !start.data.rows.some(row => row.kind === "tool")) continue;
    const chain = [...start.data.rows];
    let final;
    while (chain.at(-1).kind === "tool") {
      const candidates = owner.spans.filter(s => s.pending.mode === "next-turn" && s.pending.baseBrowserAnchorId === chain.at(-1).id);
      if (candidates.length !== 1 || !candidates[0].data.rows.length) break;
      const [next] = candidates;
      if (chain.some(row => row.id === next.data.rows[0].id)) break;
      chain.push(...next.data.rows);
      final = next;
    }
    if (!final || chain.at(-1).kind !== "assistant") continue;
    const peers = participants.filter(p=>p !== owner).flatMap(p => p.spans.filter(s =>
      s.pending.turnId === start.pending.turnId && s.pending.snapshotId === start.pending.snapshotId &&
      s.data.rows.length === 2 && s.data.rows[0].id === chain[0].id && s.data.rows[1].id === chain[1].id
    ).map(span => ({manager:p.manager,span})));
    if (!peers.length) continue;
    const shared = peers[0].span.data.rows[1];
    if (peers.some(p => p.span.data.rows[1].requestMessageIdentitySha256 !== shared.requestMessageIdentitySha256)) continue;
    const terminal = {...chain.at(-1), requestMessageSha256:shared.requestMessageSha256,
      requestMessageIdentitySha256:shared.requestMessageIdentitySha256};
    chain[chain.length-1] = terminal;
    const from = nodes.findIndex(n => n.id === chain[0].id);
    if (from < 0 || !chain.every((row,i) => {
      const node = nodes[from+i];
      return node && node.id === row.id && node.parentId === row.parentId && node.role === row.kind && node.requestIndex !== null &&
        (node.requestMessageSha256 === row.requestMessageSha256 || row.kind === "assistant" &&
         browserMessageIdentitySha256(intake.messages[node.requestIndex]) === row.requestMessageIdentitySha256);
    })) continue;
    const oldTail = final.data.rows.at(-1);
    if (oldTail.requestMessageSha256 !== terminal.requestMessageSha256)
      owner.manager.appendCustomEntry(correctionType,{entryId:final.entryId,rows:[...final.data.rows.slice(0,-1),terminal]});
    for (const {manager,span} of peers) {
      const rows = chain.map((r,i) => ({...r, snapshotId:span.pending.snapshotId,
        semanticAnchorId:span.data.ownMessageIds[i === chain.length-1 ? 1 : 0]}));
      manager.appendCustomEntry(correctionType,{entryId:span.entryId,rows});
    }
  }
}
