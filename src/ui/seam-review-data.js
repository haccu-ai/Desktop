import {reportPassages} from "./report-builder.js";
import {entityItem} from "./annotation-hosts.js";
import {addNoteItems} from "./project-review-data.js";

// Match Portfolio's membership boundary: its Tasks are not an implicit
// invitation to read all their conversations or scan a working directory.
export function createSeamReviewData({catalog,readThreadSnapshot,allThreadRecords,passagesFor=reportPassages}){
  return async function loadItems(kind,record,signal,section){
    signal.throwIfAborted();
    const state=await catalog.refresh();
    signal.throwIfAborted();
    const workspace=kind==="workspaces";
    const current=workspace?state.workspaces.find(w=>w.id===record.id):
      kind==="tasks"&&state.tasks.find(t=>t.id===record.id&&t.workspaceId===record.workspaceId);
    if(!current)throw Error("MIRA_CODESEAM_UNBOUND");
    const items=[entityItem(workspace?"workspace":"task",current)];
    if(workspace){
      for(const task of state.tasks)if(task.workspaceId===current.id&&task.filed!==false)
        items.push({...entityItem("task",task),record:task});
    }else{
      const ids=new Set(state.seams.filter(s=>s.workspaceId===current.workspaceId&&s.taskId===current.id)
        .map(s=>s.conversationId));
      if(ids.size){
        const snapshot=await readThreadSnapshot();
        signal.throwIfAborted();
        const records=allThreadRecords(snapshot.records).filter(r=>ids.has(r.id));
        const byId=new Map(records.map(r=>[r.id,r]));
        for(const thread of records)items.push({...entityItem("thread",thread),record:thread});
        for(const p of passagesFor(snapshot,records))
          if(byId.has(p.threadId))items.push({...p,record:byId.get(p.threadId)});
      }
    }
    for(const item of items){item.ownerKind=kind;item.ownerId=current.id}
    if(section==="tags")await addNoteItems(items,signal);
    signal.throwIfAborted();
    if((await catalog.refresh()).revision!==state.revision)throw Error("MIRA_CODESEAM_STALE");
    signal.throwIfAborted();
    return items;
  };
}
