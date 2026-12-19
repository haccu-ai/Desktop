// A17. Independently recognize and read all supplied representations.
import {createHash} from "node:crypto";
import {open} from "node:fs/promises";
import {checkChat} from "../model.mjs";
import {canonicalJson} from "../records.mjs";
import {posix} from "node:path";
import {database,accountList,records} from "../local/anythingllm.mjs";
import {databaseChats,history,transcript,key,combine} from "./anythingllm-chats.mjs";
import {inputResult,checkRelativePath} from "../job.mjs";
export {local} from "../local/anythingllm.mjs";
export const manifest=Object.freeze({
  id:"anythingllm",label:"AnythingLLM",order:5,version:"1",routes:["file","folder","local"],projects:"export",
  getExport:{sourceOrder:3,steps:[1,2,3].map(n=>"anythingFind.step"+n),later:false},
  menuLabels:{settings:"Settings",chats:"Chats",export:"Export",format:"JSON"},losses:{threads:{panel:null},times:{panel:null},memory:{panel:null}},
  guide:{request:"anythingFind",discover:true,links:{},again:"file.anythingAgain",find:"file.findAnything"}
});
const str=x=>typeof x==="string"&&x.trim();
const parent=e=>posix.dirname(e.path);
const label=e=>posix.basename(e.path);
const fileKey=e=>JSON.stringify([e.inputIndex,e.container,e.path]);
const visitor=e=>/^embed-chats(?:[-_. (]|$)/iu.test(label(e));
const stem=e=>/^(?:all|embed)-chats(?:[-_. (]|$)/iu.test(label(e));
const json=async e=>{try{return await e.json();}catch{return null;}};
async function kind(e) {
  if(e.kind==="file"&&e.staged) {
    const f=await open(e.staged,"r");
    const b=Buffer.alloc(1024);
    try {await f.read(b,0,b.length,0);} finally {await f.close();}
    const start=b.toString();
    if(start.startsWith("SQLite format 3\0")&&database(e.staged)) return "database";
    if(stem(e)&&start.startsWith("id,workspace,prompt,response,sent_at,username,rating")) return "other";
    if(/^\*{0,2}Workspace:\*{0,2} .+\r?\n\*{0,2}(?:Thread:.*\r?\n\*{0,2})?Exported:/u.test(start)) return "other";
    if(start.includes("<!DOCTYPE html>")&&e.size<=64*1024**2&&(await e.buffer()).includes("Exported from AnythingLLM")) return "other";
    if(start.startsWith("%PDF-")&&label(e).includes("__")&&e.size<=64*1024**2&&(await e.buffer()).includes("Typst ")) return "other";
    return;
  }
  if(!["json-element","json","jsonl-line"].includes(e.kind)) return;
  const row=await json(e);
  if(!row||typeof row!=="object") return;
  if(e.kind==="json-element"&&str(row.workspace)&&typeof row.prompt==="string"&&typeof row.response==="string"&&row.sent_at) return "whole";
  if(e.kind==="json"&&str(row.workspace)&&Object.hasOwn(row,"thread")&&row.exported&&Array.isArray(row.messages)) return "single";
  if(stem(e)&&["instruction","input","output"].every(k=>typeof row[k]==="string")) return "other";
  if(Array.isArray(row.messages)&&row.messages.length&&row.messages.every(m=>
    ["system","user","assistant"].includes(m?.role)&&Array.isArray(m.content)&&
    m.content.length&&m.content.every(p=>p?.type==="text"&&typeof p.text==="string"))) return "lines";
}
const types=new WeakMap();
export async function recognise(entries) {
  const roots=[],mine=[],possible=[];
  for(const e of entries) {
    const type=await kind(e);
    if(!type) continue;
    types.set(e,type);
    if(type==="lines"&&!stem(e)) possible.push(e);
    else mine.push(e);
    if(type==="database") roots.push(e);
  }
  // A generic messages array is not an app signature on its own.
  if(roots.length||mine.some(e=>types.get(e)==="whole")) mine.push(...possible);
  for(const root of roots) for(const e of entries) {
    const relative=posix.relative(parent(root),e.path);
    if(e.container===root.container&&/^(documents|generated-files)\//u.test(relative)) {
      types.set(e,"companion");mine.push(e);
    }
  }
  return mine;
}
export async function read(entries,report,{resources,signal,previousVersions}={}) {
  const source={app:manifest.id,chats:[],projects:[],files:[],memory:[]};
  const categories=new Map(),excluded=new Set(),whole=new Map(),singles=[],lines=[],dbChats=[];
  function refuse(e,reason="reason.damaged",path=e.path,exclude=true) {
    report.notImported.push(inputResult(e.inputIndex,{path,container:e.container??null,reason}));
    if(exclude) excluded.add(e.inputIndex??e.path);
  }
  for(const row of resources?.extras??[]) report.notImported.push(row);
  const choices=new Map();
  if(!resources?.inputs) for(const e of entries) if(types.get(e)==="database") {
    categories.set(e,"file.anythingRecords");
    let accounts;
    try {accounts=accountList(e.staged);} catch {continue;}
    if(accounts.length>1) for(const user of accounts) {
      const id=key(e.inputHash,fileKey(e),user.id);
      choices.set(id,{entry:e,user:user.id,account:{...user,id}});
    }
  }
  const selected=choices.get(resources?.account);
  if(choices.size&&!selected) return {accounts:[...choices.values()].map(v=>v.account).sort((a,b)=>b.at-a.at),categories};
  const skipped=new Set();
  if(selected) for(const {entry} of choices.values()) if(entry!==selected.entry&&!skipped.has(entry)) {
    skipped.add(entry);
    for(const doc of entries) if(types.get(doc)==="companion"&&entry.container===doc.container&&
      /^(documents|generated-files)\//u.test(posix.relative(parent(entry),doc.path))) skipped.add(doc);
  }
  for(const db of entries) if(types.get(db)==="database"&&!skipped.has(db)) {
    for(const doc of skipped) if(types.get(doc)==="companion"&&doc.container===db.container&&
      /^(documents|generated-files)\//u.test(posix.relative(parent(db),doc.path))) skipped.delete(doc);
  }
  for(const e of entries) {
    signal?.throwIfAborted();
    if(skipped.has(e)) {refuse(e,"select.skip");continue;}
    const type=types.get(e)??await kind(e);
    if(type==="companion") {
      categories.set(e,"file.anythingRecords");
      if(/(^|\/)generated-files\//u.test(e.path)) refuse(e,"reason.unsupported");
      continue;
    }
    if(type==="other") {refuse(e,"reason.cantRead");continue;}
    if((type==="lines"||type==="whole")&&visitor(e)) {refuse(e,"reason.visitorChats");continue;}
    try {
      if(type==="database") {
        categories.set(e,"file.anythingRecords");
        const data=records(e.staged,resources?.inputs?resources.account:selected?.entry===e?selected.user:undefined);
        const {chats,projects}=databaseChats(data,e);
        if(data.visitors) report.notImported.push({path:e.path,reason:"reason.visitorChats"});
        const linked=new Map();
        for(const d of data.documents) {
          const relative="documents/"+d.docpath;
          if(checkRelativePath(relative)!==relative) {refuse(e,"reason.damaged",relative);continue;}
          if(!linked.has(relative)) linked.set(relative,[]);
          linked.get(relative).push(d);
        }
        const found=new Set((resources?.extras??[]).map(row=>row.path));
        for(const doc of entries) {
          if(types.get(doc)!=="companion"||doc.container!==e.container) continue;
          const relative=posix.relative(parent(e),doc.path);
          if(!relative.startsWith("documents/")) continue;
          const links=linked.get(relative)??[];
          if(!links.length&&!data.single) {refuse(doc,"reason.unsupported");continue;}
          found.add(relative);
          if(doc.size>64*1024**2) {refuse(doc,"reason.tooLarge");continue;}
          const value=await json(doc);
          if(!str(value?.pageContent)) {refuse(doc);continue;}
          const name=str(value.title)||posix.basename(relative);
          const item={name,sourceId:key(data.install,relative),content:value.pageContent};
          if(!links.length) source.files.push(item);
          for(const link of links) projects.get(link.workspaceId)?.documents.push(item);
        }
        for(const path of linked.keys()) if(!found.has(path)) report.notImported.push({path,reason:"reason.notFound"});
        source.memory.push(...data.notes??[]);
        source.projects.push(...projects.values());
        dbChats.push(...chats);
        continue;
      }
      const row=await e.json();
      if(type==="whole") {
        if(!Number.isFinite(Date.parse(row.sent_at))) {refuse(e);continue;}
        const id=fileKey(e);
        if(!whole.has(id)) whole.set(id,{input:e,rows:[]});
        whole.get(id).rows.push(row);
      } else if(type==="single"||type==="lines") {
        const chat=transcript(row,e,type);
        if(type==="single"&&!Number.isFinite(Date.parse(row.exported))) {refuse(e);continue;}
        checkChat(chat);
        (type==="single"?singles:lines).push(chat);
      }
      else refuse(e);
    } catch {signal?.throwIfAborted();refuse(e);}
  }
  const main=[...whole.values()].flatMap(({input,rows})=>history(rows,input));
  // An empty chat is not a covered copy. Keep the input usable when
  // the same history file supplies another, nonempty workspace.
  const usable=c=>c.messages.some(m=>m.role!=="system"&&(m.text.trim()||m.reasoning.trim()||m.attachments.length));
  const groups=[main,singles,lines,dbChats];
  const admitted=new Set();
  for(const group of groups) for(const c of group)
    if(c.kind==="database"||usable(c)) admitted.add(c.input.inputIndex??c.input.path);
  for(const group of groups) {
    let n=0;
    for(const c of group) {
      if(usable(c)) group[n++]=c;
      else refuse(c.input,"reason.empty",c.input.path,!admitted.has(c.input.inputIndex??c.input.path));
    }
    group.length=n;
  }
  // A17 JSONL has no install ID. Require corroboration per supplied file,
  // not merely the presence of some database elsewhere in this import.
  const exchanges=new Set();
  if(lines.length) for(const c of [...main,...dbChats]) for(const pair of exchangeKeys(c)) exchanges.add(pair);
  const corroborated=new Set();
  for(const c of lines) if(exchangeKeys(c).some(pair=>exchanges.has(pair))) corroborated.add(fileKey(c.input));
  const supported=lines.filter(c=>corroborated.has(fileKey(c.input)));
  const admittedInputs=new Set([...main,...dbChats,...singles,...supported].map(c=>c.input.inputIndex??c.input.path));
  for(const c of lines) if(!corroborated.has(fileKey(c.input)))
    refuse(c.input,"reason.unsupported",c.input.path,!admittedInputs.has(c.input.inputIndex??c.input.path));
  const prior=previousVersions?.()??new Map();
  const {distinct,disputed,copies,versions}=snapshots(dbChats,prior);
  const {kept,covered,ambiguous}=combine(distinct,main,singles,supported);
  for(const copy of copies) covered.push(copy);
  for(const chat of disputed) ambiguous.add(chat);
  const instructionOrigins=consolidate(source);
  const projects=new Map(),occurrences=new Map(),exports=[];
  for(const chat of kept) {
    if(!chat.sourceId) {
      // Keep the ordinary content identity for the first. Equivalent ambiguous
      // occurrences need disjoint durable IDs, never a path or selection order.
      let canonical;
      try {canonical=checkChat(chat);} catch {refuse(chat.input);continue;}
      const body=canonicalJson({title:canonical.title,messages:canonical.messages});
      const identity=createHash("sha256").update(body).digest("hex");
      const n=1+(occurrences.get(identity)??0);
      occurrences.set(identity,n);
      chat.sourceId=n>1?key("occurrence",key(body),n):identity;
      exports.push(chat);
    }
    if(!chat.projectRef&&chat.workspace) {
      const id=key("export",chat.workspace);
      if(!projects.has(id)) projects.set(id,{sourceId:id,name:chat.workspace});
      chat.projectRef=id;
    }
    source.chats.push(chat);
  }
  source.projects.push(...projects.values());
  if(!source.chats.length&&!source.projects.length) return {none:true};
  bindExportVersions(exports,prior,versions,ambiguous);
  const losses=[];
  if(exports.some(c=>c.kind!=="single")) losses.push("threads");
  if(exports.some(c=>c.kind!=="whole")) losses.push("times");
  if(exports.length&&!distinct.length) losses.push("memory");
  const workspaceCounts=new Map();
  for(const chat of kept) workspaceCounts.set(chat.workspace,(workspaceCounts.get(chat.workspace)??0)+1);
  const coveredItems=covered.map(({title,workspace})=>({title,kind:workspace&&workspaceCounts.get(workspace)===1?"report.itemProjectChat":"report.itemChat"}));
  return {source,losses,categories,excluded,covered:coveredItems,versions,instructionOrigins,recoveryInputs:resources?.account?[key(resources.account)]:[],looseFiles:source.files.length>0,ambiguous};
}

// Keep the ordinary install/row identity for the same version whether
// imported alone or alongside a conflicting snapshot. Other versions use
// deterministic identities bound to that same install and row.
function snapshots(chats,prior) {
  const distinct=[],disputed=[],copies=[],versions=new Map();
  for(const [base,group] of Map.groupBy(chats,c=>c.sourceId)) {
    const variants=new Map();
    // A thread has its own recorded name. Main/API display labels derive
    // from the workspace, so a workspace rename must not fork every chat.
    for(const chat of group.sort((a,b)=>a.workspace<b.workspace?-1:a.workspace>b.workspace?1:0)) {
      const version=key(base,chat.projectRef,chat.recordedTitle??null,chat.messages);
      if(variants.has(version)) copies.push({title:chat.title, workspace:chat.workspace});
      else variants.set(version,chat);
    }
    const keys=[...variants.keys()].sort();
    const primary=variants.has(prior.get(base))?prior.get(base):keys.find(k=>!prior.has(k));
    for(const k of keys) {
      const chat=variants.get(k);
      if(k!==primary) chat.sourceId=k;
      versions.set(chat.sourceId,k);
      if(keys.length>1) disputed.push(chat);
      distinct.push(chat);
    }
  }
  return {distinct,disputed,copies,versions};
}

// One selectable workspace per install and workspace ID. Keep revised
// documents and notes as separate sources, never duplicate equal bytes.
function consolidate(source) {
  const origins=new Map();
  const unique=items=>[...new Map(items.map(item=>{
    const id=key(item.sourceId,item.content);
    return [id,{...item,sourceId:id}];
  })).values()];
  const projects=[];
  for(const group of Map.groupBy(source.projects,p=>p.sourceId).values()) {
    group.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:a.instructions.localeCompare(b.instructions));
    const project=group[0];
    const instructions=[...new Set(group.map(p=>p.instructions).filter(v=>v.trim()))];
    const ids=instructions.map(content=>key(project.sourceId,"instructions",content));
    if(ids.length) origins.set(project.sourceId,ids);
    project.instructions=instructions[0]??"";
    project.documents=unique(group.flatMap(p=>p.documents));
    project.memory=unique(group.flatMap(p=>p.memory));
    for(let i=1;i<ids.length;i++)
      project.documents.push({sourceId:ids[i],name:"instructions.md",content:instructions[i]});
    projects.push(project);
  }
  source.projects=projects;
  source.memory=unique(source.memory);
  source.files=unique(source.files);
  return origins;
}

function exchangeKeys(chat) {
  const pairs=[];
  for(let i=1;i<chat.keys.length;i++) if(chat.messages[i-1].role==="user"&&chat.messages[i].role==="assistant")
    pairs.push(chat.keys[i-1]+chat.keys[i]);
  return pairs;
}

// O26: only completed straight writes enter ledger.versions. Hash whole
// ordered turns (not filenames, dates or a common first prompt). Retain the
// original content identity across Overwrite; undo restores the prior binding.
function bindExportVersions(chats,prior,versions,ambiguous) {
  const starts=new Map(),exact=new Map(),claims=new Map(),candidates=new Map();
  const add=(map,k,v)=>map.set(k,map.has(k)?null:v);
  for(const [id,value] of prior) if(value?.transcript) {
    add(starts,value.transcript,id);
    add(exact,value.content,id);
  }
  // If a batch also contains the original, pre-overwrite export, don't
  // collapse both versions onto its ID. Preserve the ordinary ID tie-break.
  const originals=new Set(chats.map(c=>c.sourceId)),reserved=new Set();
  for(const chat of chats) {
    const content=chat.sourceId;
    let transcript="",candidate;
    for(const m of chat.messages) {
      if(starts.has(transcript)) candidate=candidate===undefined?starts.get(transcript):null;
      transcript=key(transcript,m.role,m.text,m.reasoning);
    }
    let current=prior.has(content)?content:exact.get(content);
    if(current!==content&&originals.has(current)) {
      current=undefined;
      candidate=null;
    }
    if(current) reserved.add(current);
    else if(candidate) add(claims,candidate,chat);
    candidates.set(chat,{current,candidate,version:{content,transcript}});
  }
  for(const [chat,{current,candidate,version}] of candidates) {
    if(current) chat.sourceId=current;
    else if(candidate!==undefined) {
      if(candidate&&!reserved.has(candidate)&&claims.get(candidate)===chat) chat.sourceId=candidate;
      else ambiguous.add(chat);
    }
    versions.set(chat.sourceId,version);
  }
}
