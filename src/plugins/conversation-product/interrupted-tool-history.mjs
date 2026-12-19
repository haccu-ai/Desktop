// The browser can persist tool-error placeholders after MIRA has already
// settled a cancelled round. They identify what was displayed, not effects.
import { browserMessageIdentitySha256 } from "./browser-message.mjs";
import { validateCompletedProjection } from "./turn-projection-schema.mjs";

const observation = "mira.browser.interrupted-tools.v1";
export function interruptedGroups(nodes, messages) {
  const groups = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const assistant = nodes[i];
    if (assistant.role !== "assistant") continue;
    const message = messages[assistant.requestIndex];
    const calls = message?.tool_calls;
    if (!Array.isArray(calls) || calls.length < 2) continue;
    let end = i + 1;
    while (nodes[end]?.role === "tool") end++;
    const tail = nodes.slice(i + 1, end);
    if (!tail.length || tail.length >= calls.length || nodes[end]?.role !== "user") continue;
    if (tail.every((node, index) => {
      const item = messages[node.requestIndex];
      return item?.role === "tool" && (item.name === undefined || item.name === calls[index]?.function?.name) &&
        item.tool_call_id === calls[index]?.id && typeof calls[index]?.id === "string" &&
        ["The local model tool could not be completed.", "[object Object]"].includes(item.content);
    })) groups.set(assistant.id, {message, tail});
  }
  return groups;
}

export function observeInterruptedTools(manager, projections, groups, intake, projectBranch) {
  const branch = new Set(manager.getBranch().map(entry => entry.id));
  for (const projection of projections) {
    if (!projection.data || !branch.has(projection.entryId)) continue;
    const anchor = projection.data.rows.at(-1);
    const group = groups.get(anchor?.id);
    if (!group || anchor.kind !== "assistant" || !anchor.semanticAnchorId ||
        anchor.requestMessageIdentitySha256 !== browserMessageIdentitySha256(group.message)) continue;
    const prefix = projectBranch(manager,projection.entryId);
    const nodes = intake.snapshot.nodes.filter(node=>node.requestIndex !== null && node.role !== "system");
    if (!prefix.every((row,index)=>{
      const node=nodes[index];
      return node && row.id===node.id && row.parentId===node.parentId && row.kind===node.role &&
        (row.requestMessageSha256===node.requestMessageSha256 || row.kind==="assistant" &&
          row.requestMessageIdentitySha256===browserMessageIdentitySha256(intake.messages[node.requestIndex]));
    })) continue;
    const rows = group.tail.map(node => ({
      id:node.id, parentId:node.parentId, kind:"tool", requestMessageSha256:node.requestMessageSha256,
      requestMessageIdentitySha256:null, semanticAnchorId:anchor.semanticAnchorId, snapshotId:anchor.snapshotId,
    }));
    validateCompletedProjection({...projection.data, rows:[...projection.data.rows,...rows]});
    manager.appendCustomEntry(observation, {projectionId:projection.entryId,rows});
  }
}

export function withInterruptedTools(manager, records) {
  for (const entry of manager.getEntries()) {
    if (entry.customType !== observation) continue;
    const index = records.findIndex(record => record.entryId === entry.data?.projectionId && record.data);
    const record = records[index], anchor = record?.data.rows.at(-1), rows = entry.data?.rows;
    if (!anchor || anchor.kind !== "assistant" || !Array.isArray(rows) || !rows.length ||
        !manager.getBranch(entry.id).some(parent => parent.id === record.entryId) ||
        !rows.every(row=>row.kind==="tool" && row.semanticAnchorId===anchor.semanticAnchorId && row.snapshotId===anchor.snapshotId))
      throw Object.assign(Error("Invalid interrupted tool history"),{code:"MIRA_HISTORY_REALIZATION_INCOMPLETE",status:409});
    records[index] = {...record, data:validateCompletedProjection({...record.data,rows:[...record.data.rows,...rows]})};
  }
  return records;
}
