// Pi retains the unfinished answer on a sibling branch. Resume only after a
// verified tool result, and never replay a tool or invent a completed reply.
export function restoreInterruptedContinuation(manager, projections) {
  if (!projections.some(row => !row.data)) return;
  const branch = manager.getBranch();
  const open = projections.filter(row => !row.data && branch.some(entry => entry.id === row.entryId));
  if (open.length !== 1 || open[0].pending.mode !== "next-turn") return;
  const pending = open[0];
  const index = branch.findIndex(entry => entry.id === pending.entryId);
  const parent = branch[index - 1];
  const committed = projections.find(row => row.entryId === parent?.id && row.data);
  const tip = committed?.data.rows.at(-1);
  if (committed?.data.outcome !== "success" || tip?.kind !== "tool" ||
      tip.id !== pending.pending.baseBrowserAnchorId || tip.semanticAnchorId !== pending.pending.basePiEntryId ||
      committed.pending.conversationId !== pending.pending.conversationId ||
      committed.pending.personaId !== pending.pending.personaId) return;
  const tail = branch.slice(index + 1);
  if (tail.length > 1 || tail.some(entry => entry.type !== "message" ||
      entry.message?.role !== "assistant" || entry.message.stopReason !== "aborted" ||
      !Array.isArray(entry.message.content) || entry.message.content.some(part => part.type !== "text" && part.type !== "thinking"))) return;
  manager.branch(parent.id);
}
