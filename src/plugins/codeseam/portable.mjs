// A backup transfers labels and grouping, not authority. Restored references
// are display-only. They must never be looked up in the live location registry.
export function portableMembership(state,ids){
  const selected=new Set(ids),result=new Map();
  const workspaces=new Map(state.workspaces.map(row=>[row.id,row]));
  const tasks=new Map(state.tasks.map(row=>[row.id,row]));
  const label=row=>({id:row.id,name:row.name,...(row.summary?{summary:row.summary}:{}),...(row.filed===false?{filed:false}:{})});
  for(const {conversationId,workspaceId,taskId} of state.seams){
    if(!selected.has(conversationId))continue;
    result.set(conversationId,{version:1,workspace:label(workspaces.get(workspaceId)),
      task:taskId===null?null:label(tasks.get(taskId))});
  }
  return result;
}

// Restore filing, never paths, grants or authority. Even matching names/IDs
// in this profile are unrelated to the source machine's workspace.
export function restoreMembership(state,rows,uuid,validId,fail){
  if(!Array.isArray(rows)||!rows.length||rows.length>10000)fail();
  const linked=new Set(state.seams.map(s=>s.conversationId));
  const roots=new Map();
  const fresh=label=>({id:uuid(),name:label.name,...(label.summary?{summary:label.summary}:{})});
  for(const row of rows){
    const {conversationId,workspace,task}=row??{};
    if(!validId(conversationId)||!validId(workspace?.id)||(task!==null&&!validId(task?.id)))fail();
    if(linked.has(conversationId))continue;
    let root=roots.get(workspace.id);
    if(!root){
      const entry={...fresh(workspace),...(workspace.filed===false?{filed:false}:{})};
      state.workspaces.push(entry);
      root={id:entry.id,tasks:new Map()};
      roots.set(workspace.id,root);
    }
    const workspaceId=root.id;
    if(task&&!root.tasks.has(task.id)){
      const entry={...fresh(task),workspaceId,...(task.filed===false?{filed:false}:{})};
      state.tasks.push(entry);
      root.tasks.set(task.id,entry.id);
    }
    state.seams.push({conversationId,workspaceId,taskId:task?root.tasks.get(task.id):null});
    linked.add(conversationId);
  }
}
