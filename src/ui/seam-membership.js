import {codingAddHint} from "./workspace-nav.js";
import {membershipMarkup,membershipRows} from "./project-editor.js";

export function isCodingTranscript(metadata){
  const app=metadata?.miraImport?.app;
  if(app==="codex"||app==="claudecode")return true;
  const label=metadata?.miraSeam;
  return app==="mira"&&label?.version===1&&
    (label.app==="codex"||label.app==="claudecode"||typeof label.workspace?.name==="string");
}

// Restore labels as new, unbound groups only. Never pass the transcript,
// source paths or a location grant to the filing owner.
export async function restoreSeamFiling(catalog,records,signal){
  const rows=[];
  for(const item of records){
    const label=item.miraSeam;
    if(item.miraImport?.app==="mira" && label?.version===1 && label.workspace)
      rows.push({conversationId:item.id,workspace:label.workspace,task:label.task??null});
  }
  if(!rows.length)return;
  const current=await catalog.refresh();
  const missing=rows.filter(row=>!catalog.membership(row.conversationId));
  if(missing.length)await catalog.change({kind:"restoreFiling",rows:missing},signal,current.revision);
}

// Undo has already removed these conversations. Never repeat a failed
// mutation against a new revision, or lose the receipt for the other rows.
export async function removeSeamFiling(catalog,removed){
  let state;
  for(const conversationId of removed){
    if(!state){
      try{state=await catalog.refresh()}catch{return}
    }
    if(!state.seams.some(row=>row.conversationId===conversationId))continue;
    try{state=await catalog.change({kind:"unlink",conversationId},undefined,state.revision)}
    catch{state=null}
  }
}

// Filing an existing seam never changes its root or an existing task assignment.
export function taskMembership({panel,task,workspace,catalog,allThreadRecords,uiHtml,done,notify}){
  const title=codingAddHint(workspace);
  panel.innerHTML=membershipMarkup(title,uiHtml("common.cancel"),title);
  const list=panel.querySelector(".local-ui-thread-manager-list");
  const save=panel.querySelector(".local-ui-thread-manager-save");
  const cancel=panel.querySelector(".local-ui-thread-manager-cancel");
  let pending=false,revision;
  const active=()=>panel.isConnected&&!panel.closest("[hidden]");
  const chosen=()=>[...list.querySelectorAll('label input[type="checkbox"]:checked')].map(input=>input.value);
  function eligible(state){
    if(workspace)return state.tasks.filter(t=>t.workspaceId===workspace.id&&t.filed===false);
    const links=new Map(state.seams.map(row=>[row.conversationId,row]));
    return allThreadRecords().filter(({id,hasConversation,metadata})=>{
      if(!hasConversation)return false;
      const link=links.get(id);
      if(link)return link.taskId===null&&link.workspaceId===task.workspaceId;
      // An import may appear in this picker. Never take an assignment,
      // directory, tool decision or permission from the transcript.
      return isCodingTranscript(metadata);
    });
  }
  function sync(){
    cancel.disabled=pending;
    save.disabled=pending||!chosen().length;
  }
  function populate(){
    const state=catalog.current();
    revision=state.revision;
    membershipRows(list,eligible(state),workspace?"No tasks available to add.":"No seams available to add.");
    sync();
  }
  list.onchange=sync;
  cancel.onclick=()=>done(false);
  save.onclick=async()=>{
    const ids=chosen();
    if(!active()||pending||!ids.length)return;
    pending=true;
    sync();
    try{
      let expected=revision;
      if(workspace){
        await catalog.change({kind:"fileTasks",workspaceId:workspace.id,taskIds:ids},undefined,expected);
      }else for(const conversationId of ids){
        if(!active())return;
        const state=catalog.current();
        if(state.revision!==expected||!eligible(state).some(row=>row.id===conversationId))throw Error("MIRA_CODESEAM_STALE");
        await catalog.change({kind:"link",workspaceId:task.workspaceId,taskId:task.id,conversationId},undefined,expected);
        expected++;
      }
      if(active())done(true);
    }catch(error){
      await catalog.refresh().catch(()=>{});
      if(active()){populate();notify(error)}
    }finally{pending=false;sync()}
  };
  return populate;
}
