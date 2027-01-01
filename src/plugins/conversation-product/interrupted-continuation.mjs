import { projectBrowserBranch } from "./turn-projection.mjs";

// Pi retains the unfinished answer on a sibling branch. Never replay a tool
// or invent a completed reply. The normal admission checks still validate
// the browser history against the selected branch.
function restoreAbortedUser(manager, branch, index, pending) {
  const parent = branch[index - 1];
  if (!parent || !pending.basePiEntryId || !pending.baseBrowserAnchorId) return;
  const tail = branch.slice(index + 1);
  if (tail[0]?.type === "message" && tail[0].message?.role === "system") tail.shift();
  if (tail.length !== 2 || tail.some(entry => entry.type !== "message")) return;
  const [user, answer] = tail.map(entry => entry.message);
  if (user?.role !== "user" || answer?.role !== "assistant" || answer.stopReason !== "aborted" ||
      !Array.isArray(answer.content) || answer.content.length !== 0) return;
  // An unprojectable base stays quarantined in this conversation, not at app startup.
  let tip;
  try { tip = projectBrowserBranch(manager, parent.id).at(-1); }
  catch (error) {
    if (error?.code === "MIRA_HISTORY_REALIZATION_INCOMPLETE" || error?.code === "MIRA_CANCELLED_DELIVERY_INVALID") return;
    throw error;
  }
  if (tip?.kind !== "assistant" || tip.id !== pending.baseBrowserAnchorId ||
      tip.semanticAnchorId !== pending.basePiEntryId) return;
  manager.branch(parent.id);
}

export function restoreInterruptedContinuation(manager, projections) {
  if (!projections.some(row => !row.data)) return;
  const branch = manager.getBranch();
  const open = projections.filter(row => !row.data && branch.some(entry => entry.id === row.entryId));
  if (open.length !== 1) return;
  const pending = open[0];
  const index = branch.findIndex(entry => entry.id === pending.entryId);
  if (pending.pending.mode === "user") return restoreAbortedUser(manager, branch, index, pending.pending);
  if (pending.pending.mode !== "next-turn") return;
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
