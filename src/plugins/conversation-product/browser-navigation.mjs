import { classifyBrowserAction } from "./browser-action.mjs";
import { readCorrelation } from "./correlation.mjs";
import { prepareHistoricalImport } from "./historical-import.mjs";
import { browserMessageIdentitySha256 } from "./browser-message.mjs";
import { projectBrowserBranch } from "./turn-projection.mjs";
const invalid = () => { throw Object.assign(new Error("MIRA_BROWSER_BRANCH_INVALID"), {code:"MIRA_BROWSER_BRANCH_INVALID",status:409}); };
const semantic = (manager,id) => manager.getBranch(id).filter(entry=>entry.type==="message");
// C-R9: a projected browser row is matched against its raw snapshot node by
// anchor, parent and digest; a composite row carries semanticAnchorId, the
// actual vendor navigation ancestor for that logical row.
const matches = (row,node,messages) => row.id===node.id && row.parentId===node.parentId && row.kind===node.role &&
  (row.requestMessageSha256===node.requestMessageSha256 || node.role==="assistant" &&
    row.requestMessageIdentitySha256===browserMessageIdentitySha256(messages[node.requestIndex]));

// No mutation. A plan is valid only for the exact manager/leaf/entry count captured.
export function prepareBrowserNavigation(input) {
  const {manager,body,snapshot,messages,conversationId}=input;
  if(body.messages!==messages) invalid();
  const action=classifyBrowserAction(body,snapshot,conversationId),records=readCorrelation(manager);
  if(action.kind!=="append" && records.some(record=>record.data.browserAnchorId===action.outputAssistantId)) invalid();
  const history=prepareHistoricalImport({...input,intent:action.kind});
  const common={manager,leafId:manager.getLeafId(),entries:manager.getEntries().length,action,history};
  if(action.kind!=="user") return Object.freeze({...common,kind:JSON.parse(history.additionsJson).length?"realize":"navigate",
    targetId:history.ancestor,semanticLeafId:history.ancestor});
  const users=records.filter(record=>record.data.kind==="user" && record.data.browserAnchorId===action.triggerUserId);
  if(!users.length) return Object.freeze({...common,kind:history.requiresRebind || JSON.parse(history.additionsJson).length?"realize":"retain",
    targetId:history.ancestor,semanticLeafId:history.ancestor});
  if(JSON.parse(history.additionsJson).length) invalid();
  const nodes=snapshot.nodes.filter(node=>action.historyNodeIds.includes(node.id));
  const candidates=users.filter(record=>{
    // C-R9: consume the validated composite projection instead of assuming
    // one output row per semantic message.  Match raw browser anchor/digest/
    // parent against the projected rows, then require the trigger row's
    // semanticAnchorId to be the actual vendor navigation ancestor for this
    // candidate; never reconstruct canonical text from a composite row.
    const rows=projectBrowserBranch(manager,record.data.piEntryId);
    return rows.length===nodes.length+1 && rows.slice(0,-1).every((row,index)=>matches(row,nodes[index],messages)) &&
      rows.at(-1).id===action.triggerUserId && rows.at(-1).parentId===(nodes.at(-1)?.id??null) && rows.at(-1).kind==="user" &&
      rows.at(-1).semanticAnchorId===record.data.piEntryId &&
      (semantic(manager,record.data.piEntryId).at(-2)?.id??null)===history.ancestor;
  });
  if(!candidates.length) invalid();
  // Regeneration can make several Pi user siblings for one unchanged browser ID.
  // Their exact retained semantic parent is equal above; always navigate the first
  // original anchor in vendor append order, never select by message text or time.
  const original=candidates[0];
  return Object.freeze({...common,kind:"navigate-user",targetId:original.data.piEntryId,
    correlationEntryId:original.entryId,semanticLeafId:history.ancestor});
}
export async function navigateBrowserPlan(binding,plan,assertCurrent) {
  const manager=plan.manager;
  assertCurrent();
  if(!["navigate","navigate-user"].includes(plan.kind) || binding.session.sessionManager!==manager ||
    manager.getLeafId()!==plan.leafId || manager.getEntries().length!==plan.entries || !plan.targetId) invalid();
  const before=manager.getEntries().filter(entry=>entry.type==="message").length;
  if(plan.kind==="navigate-user" && manager.getLeafId()===plan.targetId) {
    // Pi's public navigateTree returns early at its current leaf. Move first to
    // the exact retained correlation custom entry, then apply user-parent rules.
    const shifted=await binding.navigateTree(plan.correlationEntryId);assertCurrent();if(shifted.cancelled) invalid();
  }
  const result=await binding.navigateTree(plan.targetId);assertCurrent();
  if(result.cancelled || (semantic(manager).at(-1)?.id??null)!==plan.semanticLeafId ||
    manager.getEntries().filter(entry=>entry.type==="message").length!==before) invalid();
  return Object.freeze({semanticLeafId:plan.semanticLeafId});
}
