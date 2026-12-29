import { assistanceEnabled } from "./local-assistance.js";
// Mirrors membership for presentation only. Shield and the server's exact
// revision check remain authoritative even if another window moved a seam.
export function createSeamCatalog(api) {
  let snapshot, starting;
  const overrides=new Map();
  const workerEnabled=id=>overrides.get(id) ?? assistanceEnabled("codeSeam");
  const uncertain=new Map();
  const listeners=new Set();
  const membership=id=>snapshot?.seams.find(row=>row.conversationId===id);
  function subscribe(listener){
    listeners.add(listener);
    return ()=>listeners.delete(listener);
  }
  const send=(body,signal)=>api("/_runtime/codeseam",{
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),signal
  });
  function accept(value) {
    if(!snapshot || value.revision>=snapshot.revision){
      const changed=value.revision!==snapshot?.revision;
      snapshot=value;
      for(const [id,target] of uncertain){
        const row=membership(id);
        if(row?.workspaceId===target.workspaceId&&row.taskId===target.taskId)uncertain.delete(id);
      }
      if(!changed)return snapshot;
      for(const listener of listeners)queueMicrotask(()=>{if(listeners.has(listener))listener(snapshot)});
    }
    return snapshot;
  }
  function refresh(){
    return send({kind:"list"}).then(accept);
  }
  async function change(value,signal,expected){
    const state=snapshot??await refresh();
    if(expected!==undefined && state.revision!==expected)throw Error("MIRA_CODESEAM_STALE");
    try{
      const reply=await send({...value,revision:state.revision},signal);
      const next=accept(reply);
      if(value.kind==="link"){
        const row=membership(value.conversationId);
        if(row?.workspaceId===value.workspaceId && row.taskId===(value.taskId??null))
          uncertain.delete(value.conversationId);
      }
      return ["workspace","task"].includes(value.kind)?reply:next;
    }
    catch(error){
      if(error.status===409)await refresh();
      throw error;
    }
  }
  // Stock navigates before create() resolves. Install the barrier before
  // requesting that navigation, including for direct Enter submissions.
  async function start({workspaceId,taskId=null,revision},create){
    if(starting)throw Error("MIRA_CODESEAM_BUSY");
    const barrier=Promise.withResolvers();
    starting=barrier.promise;
    try{
      const current=await refresh();
      if(revision!==undefined&&revision!==current.revision)throw Error("MIRA_CODESEAM_STALE");
      if(!current.workspaces.some(row=>row.id===workspaceId&&row.locationId)||
        (taskId!==null&&!current.tasks.some(row=>row.id===taskId&&row.workspaceId===workspaceId)))
        throw Error("MIRA_CODESEAM_UNBOUND");
      const conversationId=await create();
      if(typeof conversationId!=="string"||!conversationId||membership(conversationId))
        throw Error("MIRA_CODESEAM_INVALID");
      uncertain.set(conversationId,{workspaceId,taskId});
      const linked=()=>{
        const row=membership(conversationId);
        return row?.workspaceId===workspaceId&&row.taskId===taskId;
      };
      try{
        accept(await send({kind:"link",conversationId,workspaceId,taskId,revision:current.revision}));
      }catch(error){
        // A lost reply is not permission to replay a membership edit.
        await refresh();
        if(!linked())throw error;
      }
      if(!linked())throw Error("MIRA_CODESEAM_UNBOUND");
      return conversationId;
    }finally{starting=null;barrier.resolve()}
  }
  async function turn(conversationId,signal){
    const solo=!workerEnabled(conversationId);
    if(starting)await starting;
    signal?.throwIfAborted();
    const previous=membership(conversationId);
    let current=snapshot;
    if(!current||previous||uncertain.has(conversationId)){
      try{current=await refresh()}
      catch(error){
        signal?.throwIfAborted();
        if(!conversationId||previous||membership(conversationId)||uncertain.has(conversationId))throw error;
        // Unknown membership: allow chat, never raw host or workspace tools.
        return {conversationId,bound:false};
      }
    }
    if(uncertain.has(conversationId))throw Error("MIRA_CODESEAM_UNBOUND");
    if(previous && previous.workspaceId!==membership(conversationId)?.workspaceId)
      throw Error("MIRA_CODESEAM_STALE");
    signal?.throwIfAborted();
    const seam=current.seams.find(row=>row.conversationId===conversationId);
    if(!seam)return null;
    const workspace=current.workspaces.find(row=>row.id===seam.workspaceId);
    return {...(solo?{coordinatorOnly:true}:{}),conversationId,workspaceId:seam.workspaceId,revision:current.revision,bound:Boolean(workspace?.locationId)};
  }
  return Object.freeze({refresh,change,turn,start,subscribe,membership,
    workerEnabled, toggleWorker(id){overrides.set(id,!workerEnabled(id));return workerEnabled(id)},
    current:()=>snapshot,
    canReuse:id=>Boolean(snapshot)&&!starting&&!uncertain.has(id)&&!membership(id)});
}
