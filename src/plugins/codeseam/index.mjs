import {portableMembership,restoreMembership} from "./portable.mjs";
import {codingBindings,names} from "./tool-bindings.mjs";
import {createReviews} from "./reviews.mjs";
import {createDelegation} from "../../lib/local-delegation.mjs";
import {createWorkspaceOperations} from "./workspace.mjs";
import { randomUUID } from "node:crypto";
import { lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { readCheckedFile } from "../../lib/checked-read.mjs";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";

export const descriptor = Object.freeze({
  product_contract_refs:["CodeSeam: optional tasks; conversation identity without implicit file grants"],
  provides_capabilities:["coding-workspace-membership","scoped-workspace-effects","local-readonly-jobs","explicit-readonly-reviews"],
  requires_capabilities:["existing conversation IDs"],
  required_pi_api:["createEditToolDefinition","createAgentSession","truncateTail"],
  required_vendor_refs:["Node.js@22.24.0"],
  allowed_mira_shims:["S-UI-HOST/1"],
  owned_side_effect_families:["coding-workspace-membership","private-checkpoints","coding-job-records"],
  durable_state_owner:"CodeSeam owns associations, not conversations or permission grants",
  durable_namespaces:["codeseam/"],
  instance_scope:"HYBRID",
  cardinality_key:"MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode:"one membership per conversation within an incarnation",
  pi_providers_registered:[],pi_tools_registered:names,pi_hooks_registered:[],
  browser_surface_contributions:["Workspace, Task and Seam associations"],
  startup:"lazy checked read, no filesystem scan",
  failure_degraded_behavior:"refuse stale and corrupt metadata without changing ordinary conversations",
  shutdown_cleanup:"retire admission and drain writes",
  migration_version_law:"membership version 1; never rewrite unknown versions",
  security_trust_class:"controlled-first-party; membership confers no authority",
  plugin_id:"codeseam",plugin_contract_version:"1.0.0-phase4",
});

const fail = (code="INVALID") => { throw Object.assign(new Error("MIRA_CODESEAM_"+code),{code:"MIRA_CODESEAM_"+code}); };
const id = value => typeof value==="string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const nameLimit=200, summaryLimit=1000;
const label = s => typeof s==="string" && s.trim() && s.length<=nameLimit && !/[\u0000-\u001f]/u.test(s);
const empty = () => ({version:1,revision:0,workspaces:[],tasks:[],seams:[]});
function exact(row, fields, metadata=false) {
  if(metadata && Object.hasOwn(row??{},"summary")){
    if(typeof row.summary!=="string" || !row.summary.trim() || row.summary.length>summaryLimit || row.summary.includes("\0"))fail();
    fields=[...fields,"summary"];
  }
  if (!row || typeof row!=="object" || Array.isArray(row) ||
      Object.keys(row).length!==fields.length || !fields.every(key=>Object.hasOwn(row,key))) fail();
}
function validate(state) {
  exact(state,Object.keys(empty()));
  if (state.version!==1 || !Number.isSafeInteger(state.revision) || state.revision<0) fail();
  const workspaces=new Set(), tasks=new Map(), seams=new Set();
  for (const rows of [state.workspaces,state.tasks,state.seams]) if (!Array.isArray(rows)) fail();
  for (const row of state.workspaces) {
    const fields=row?.locationId===undefined?["id","name"]:["id","name","locationId","rootId"];
    if(row?.filed===false)fields.push("filed");
    exact(row,fields,true);
    if(row.locationId!==undefined && (!id(row.locationId) || !/^[a-f0-9]{64}$/.test(row.rootId)))fail();
    if (!id(row.id) || workspaces.has(row.id) || !label(row.name)) fail();
    workspaces.add(row.id);
  }
  for (const row of state.tasks) {
    exact(row,["id","name","workspaceId",...(row?.filed===false?["filed"]:[])],true);
    if (!id(row.id) || tasks.has(row.id) || !label(row.name) || !workspaces.has(row.workspaceId)) fail();
    tasks.set(row.id,row.workspaceId);
  }
  for (const row of state.seams) {
    exact(row,["conversationId","workspaceId","taskId"]);
    if (!id(row.conversationId) || seams.has(row.conversationId) || !workspaces.has(row.workspaceId) ||
        (row.taskId!==null && tasks.get(row.taskId)!==row.workspaceId)) fail();
    seams.add(row.conversationId);
  }
  return state;
}

function apply(state,change) {
  const {kind,name,workspaceId,taskId,conversationId}=change;
  const description=change.summary===undefined?{}:{summary:change.summary};
  if(kind==="restoreFiling") restoreMembership(state,change.rows,randomUUID,id,fail);
  else if(kind==="workspace") state.workspaces.push({id:randomUUID(),name,...description});
  else if(kind==="location"){
    const workspace=state.workspaces.find(w=>w.id===workspaceId);
    if(!workspace || (change.locationId!==null && !id(change.locationId)))fail();
    if(change.locationId===null){delete workspace.locationId;delete workspace.rootId}
    else {workspace.locationId=change.locationId;workspace.rootId=change.rootId}
  }
  else if(kind==="task") {
    const {conversationIds=[],filed=true}=change;
    if(!Array.isArray(conversationIds)||typeof filed!=="boolean")fail();
    const pending=new Set(conversationIds);
    if(pending.size!==conversationIds.length)fail();
    if(!description.summary || (taskId!==undefined && !/^[a-f0-9-]{36}$/.test(taskId)))fail();
    if(state.tasks.some(t=>t.workspaceId===workspaceId&&t.name===name))fail("STALE");
    const task={id:taskId??randomUUID(),workspaceId,name,...description,...(filed?{}:{filed:false})};
    for(const seam of state.seams){
      if(seam.workspaceId===workspaceId && seam.taskId===null && pending.delete(seam.conversationId))
        seam.taskId=task.id;
    }
    if(pending.size)fail();
    state.tasks.push(task);
  }
  else if(kind==="fileSeams"){
    const ids=change.conversationIds;
    if(!Array.isArray(ids)||!ids.length||ids.length>10000||!state.tasks.some(t=>t.id===taskId&&t.workspaceId===workspaceId))fail();
    const linked=new Set(state.seams.map(row=>row.conversationId));
    for(const conversationId of ids){
      if(linked.has(conversationId))fail("STALE");
      linked.add(conversationId);
      state.seams.push({conversationId,workspaceId,taskId});
    }
  }
  else if(kind==="fileTasks"){
    // Filing changes visibility only. Never move the backing root or inherit a grant.
    if(!Array.isArray(change.taskIds)||!change.taskIds.length)fail();
    const pending=new Set(change.taskIds);
    if(pending.size!==change.taskIds.length)fail();
    for(const task of state.tasks){
      if(task.workspaceId===workspaceId && task.filed===false && pending.delete(task.id))delete task.filed;
    }
    if(pending.size)fail();
  }
  else if(kind==="removeWorkspace"){
    if(!state.workspaces.some(w=>w.id===workspaceId && w.filed!==false))fail();
    state.workspaces=state.workspaces.filter(w=>w.id!==workspaceId);
    // Keep the coding boundary for surviving tasks and seams. Never inherit
    // a folder, merge with another workspace or change a conversation ID.
    const children=[...state.tasks,...state.seams].filter(row=>row.workspaceId===workspaceId);
    if(children.length){
      const id=randomUUID();
      state.workspaces.push({id,name:"Unfiled",filed:false});
      for(const row of children)row.workspaceId=id;
    }
  }
  else if(kind==="removeTask") {
    if (!state.tasks.some(t=>t.id===taskId && t.workspaceId===workspaceId)) fail();
    state.tasks=state.tasks.filter(t=>t.id!==taskId);
    for (const seam of state.seams) if (seam.taskId===taskId) seam.taskId=null;
  } else if(kind==="link" || kind==="unlink") {
    state.seams=state.seams.filter(s=>s.conversationId!==conversationId);
    if(kind==="link") state.seams.push({conversationId,workspaceId,taskId:taskId??null});
    else if(!id(conversationId)) fail();
  } else fail();
  state.revision++;
  return validate(state);
}

// The profile lease serializes processes. Two windows still need optimistic
// revision checks inside a single write queue. Never reset unreadable state.
export function createCodeSeam({dataRoot,getLocal,getPi,delegation,resolveParent,executeWorkspace,completeReview}) {
  const root=join(dataRoot,"codeseam"), path=join(root,"membership.json"), limit=8*1024*1024;
  const operate=createWorkspaceOperations(dataRoot);
  const children=delegation??createDelegation({dataRoot,getPi,getLocal});
  const reviews=createReviews({dataRoot,complete:completeReview,enqueue,read,fail});
  // An admitted turn survives unrelated filings. Never carry the exception
  // across a move (even away and back), root change, or process restart.
  const captures=new Map();
  function identity(link,workspace){
    return JSON.stringify([link.workspaceId,link.taskId,workspace.locationId,workspace.rootId]);
  }
  function bind(state,link,workspace){
    const key=identity(link,workspace),held=captures.get(link.conversationId);
    if(held?.key===key)return held;
    held?.controller.abort();
    const current={key,since:state.revision,controller:new AbortController()};
    captures.set(link.conversationId,current);
    return current;
  }
  function reconcile(state){
    const links=new Map(state.seams.map(row=>[row.conversationId,row]));
    const roots=new Map(state.workspaces.map(row=>[row.id,row]));
    for(const [id,held] of captures){
      const link=links.get(id);
      if(link && held.key===identity(link,roots.get(link.workspaceId)))continue;
      captures.delete(id);
      held.controller.abort();
    }
  }
  function check(state,id,revision){
    const link=state.seams.find(row=>row.conversationId===id);
    if(!link)fail("UNBOUND");
    const workspace=state.workspaces.find(row=>row.id===link.workspaceId);
    if(revision!==state.revision){
      const held=captures.get(id);
      if(!held || held.key!==identity(link,workspace) || !Number.isSafeInteger(revision) ||
         revision<held.since || revision>state.revision)fail("UNBOUND");
    }
    return {link,workspace};
  }
  let tail=Promise.resolve(), lastWrite=tail, retired=false;
  function enqueue(operation,mode) {
    if(retired) return Promise.reject(new Error("MIRA_CODESEAM_RETIRED"));
    // Host admission needs the latest membership, not the result of a long
    // command. Later writes and quiescence still wait for every such read.
    const admission=mode==="admission";
    const pending=(admission?lastWrite:tail).then(operation);
    const settled=pending.catch(()=>{});
    tail=admission ? Promise.all([tail,settled]).then(()=>{}) : settled;
    if(mode==="write")lastWrite=tail;
    return pending;
  }
  async function read() {
    try {
      const info=await lstat(root);
      if(!info.isDirectory() || info.uid!==process.getuid() || (info.mode&0o077))fail();
      const stat=await lstat(path);
      if(stat.size>limit || stat.nlink!==1) fail();
      const text=await readCheckedFile(path,stat,"utf8");
      try{return validate(JSON.parse(text));}
      catch(error){if(error instanceof SyntaxError)fail();throw error;}
    } catch(error) {
      if(error.code==="ENOENT") return empty();
      throw error;
    }
  }
  return Object.freeze({
    list:()=>enqueue(read,"admission"),
    portable:ids=>enqueue(async()=>portableMembership(await read(),ids),"admission"),
    bindings(){return codingBindings(this)},
    isLinked:conversationId=>enqueue(async()=>(await read()).seams.some(row=>row.conversationId===conversationId),"admission"),
    capture(conversationId,mode) {
      return enqueue(async()=>{
        if(mode!=="full")return null;
        const state=await read();
        const link=state.seams.find(item=>item.conversationId===conversationId);
        const workspace=state.workspaces.find(item=>item.id===link?.workspaceId);
        if(!workspace?.locationId)return null;
        bind(state,link,workspace);
        const worker=children.capture();
        return Object.freeze({conversationId,revision:state.revision,workspaceId:workspace.id,worker});
      },"admission");
    },
    review:reviews.run,
    // Only a resolved, current coordinator can delegate. A job cannot carry
    // a provider credential, a working directory, or a different parent.
    async delegate(ref,request,signal) {
      const {workspaceId,revision,role,jobId,identity,evidence,purpose,maxTokens,timeout}=request;
      const parent=await resolveParent(ref);
      parent.assertCurrent();
      const captured=await enqueue(async()=>{
        const state=await read();
        const {link,workspace}=check(state,parent.conversationId,revision);
        if(workspace.id!==workspaceId)fail("UNBOUND");
        return bind(state,link,workspace).controller.signal;
      },"admission");
      // Join only after checking whether an identical delivery is running.
      parent.assertCurrent();
      const pending=role==="status"?children.status(identity):children.run({parent:parent.operationId,jobId,role,identity,evidence,purpose,
        revision:String(revision),signal:captured,parentSignal:parent.signal,requestSignal:signal,maxTokens,timeout,
        assertCurrent(){parent.assertCurrent();}});
      parent.trackEffect(pending);
      return pending;
    },
    execute(ref,request,signal,onOutput) {
      if(retired || !executeWorkspace)fail("UNAVAILABLE");
      return executeWorkspace(ref,structuredClone(request),signal,onOutput);
    },
    withWorkspace(conversationId,request,open){
      const input=structuredClone(request);
      return enqueue(async()=>{
        const state=await read();
        check(state,conversationId,input.revision);
        return operate(state,conversationId,{...input,revision:state.revision},open);
      },["read","list"].includes(input.kind)?"admission":undefined);
    },
    update(change) {
      const input=structuredClone(change);
      return enqueue(async()=>{
        const state=await read();
        if(input.revision!==state.revision) fail("STALE");
        if ((typeof input.name==="string" && input.name.length>nameLimit) ||
            (typeof input.summary==="string" && input.summary.length>summaryLimit)) fail("TOO_LARGE");
        const next=apply(state,input);
        const bytes=JSON.stringify(next)+"\n";
        if(Buffer.byteLength(bytes)>limit) fail("LIMIT");
        await mkdir(root,{recursive:true,mode:0o700});
        if(!(await lstat(root)).isDirectory()) fail();
        await atomicReplaceFile(path,bytes);
        reviews.reconcile(next.seams);
        reconcile(next);
        return next;
      },"write");
    },
    beginRetire(){ retired=true; reviews.retire(); if (!delegation) children.retire(); },
    quiesce:async()=>{await tail;await reviews.quiesce();if (!delegation) await children.quiesce()},
  });
}
