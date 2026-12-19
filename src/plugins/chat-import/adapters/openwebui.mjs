// A14. One conversion for browser arrays, NDJSON, signed-in and copied records.
import {extname} from "node:path";
import {createHash} from "node:crypto";
import {ATTACHMENT_FORMATS} from "../../../lib/attachment-formats.mjs";
import ui from "../../../../config/ui-text.json" with {type:"json"};
import {inputResult} from "../job.mjs";
import {validSourceId} from "../model.mjs";

export const manifest=Object.freeze({
  id:"openwebui",label:"Open WebUI",order:4,routes:["file","site","local"],projects:"guided",version:"1",
  getExport:{sourceOrder:4,steps:[1,2,3].map(n=>"owuiFile.step"+n),later:false},menuLabels:{settings:"Settings",controls:"Data controls",export:"Export chats"},
  losses:{folderNames:{panel:"owuiFork"},fileContents:{panel:null},knowledge:{panel:null}},
  guide:{site:true,request:"owuiFile",fork:"owuiFork",map:"owuiFolders",mapSteps:["owuiFolders.step1","owuiFolders.step2"],
    links:{"owuiFile.step1":{label:"open",target:"openwebui-site"},"owuiFolders.step1":{label:"open",target:"openwebui-folders"}}}
});
const object=x=>x!==null && typeof x==="object" && !Array.isArray(x);
const title=x=>typeof x==="string"?x:"";
const stamp=x=>Number.isFinite(x)?Math.trunc(x*1000):null;
const history=r=>r?.chat?.history??r?.history;
const folder=r=>validSourceId(r?.id) && title(r.name).trim() && !history(r);
const json=async e=>{try{return await e.json();}catch{return null;}};
const key=e=>JSON.stringify([e.inputIndex,e.container,e.path]);
export async function acceptsMap(entries) {
  if(!entries.length) return false;
  const ids=new Set();
  for(const e of entries) {
    if(e.kind!=="json-element") return false;
    const row=await json(e);
    if(!folder(row)||ids.has(row.id)) return false;
    ids.add(row.id);
  }
  return true;
}
export async function recognise(entries) {
  const inputs=new Map(),chats=new Set();
  for(const e of entries) {
    if(!["json","json-element","jsonl-line"].includes(e.kind)) continue;
    const k=key(e);
    const r=chats.has(k)?null:await json(e);
    if(!inputs.has(k)) inputs.set(k,[]);
    inputs.get(k).push(e);
    if(object(history(r)?.messages) || (object(r?.chat) && Object.hasOwn(r,"folder_id") && r.id)) chats.add(k);
  }
  if(!chats.size) return [];
  const mine=[];
  for(const [k,rows] of inputs) if(chats.has(k)||await acceptsMap(rows)) for(const e of rows) mine.push(e);
  return mine;
}

const fill=(pattern,values)=>pattern.replace(/<(\w+)>/gu,(_,k)=>values[k]);
function projectRows(chats,folders,skipMap,allowed) {
  const names=ui.chatImport.name, index=new Map(),latest=new Map(), groups=new Map(),used=new Set();
  if(!skipMap) for(const row of folders) index.set(row.id,index.has(row.id)?null:row);
  function path(id) {
    const seen=new Set(),parts=[];
    while(id!=null) {
      const row=index.get(id);
      if(!row||seen.has(id)||!folder(row)) return null;
      seen.add(id);parts.push(row.name.trim());id=row.parent_id;
    }
    return parts.reverse().reduce((parent,child)=>fill(names.subfolder,{parent,child}));
  }
  for(const chat of chats) {
    const ref=chat.projectRef;
    if(!ref || !validSourceId(ref) || (allowed&&!allowed.has(chat.sourceId))) continue;
    if(!groups.has(ref)||chat.updatedAt>groups.get(ref).updatedAt) groups.set(ref,chat);
  }
  const projects=[];
  for(const [sourceId,chat] of groups) {
    let base=path(sourceId);
    if(!base) {
      latest.set(sourceId,chat.title);
      base=fill(ui.chatImport.select.numbered,{nnn:String(latest.size).padStart(3,"0")});
    }
    let name=base;
    for(let n=2;used.has(name.toLowerCase());n++) name=fill(names.second,{name:base,n});
    used.add(name.toLowerCase());
    projects.push({sourceId,name,documents:[],memory:[]});
  }
  const needsMap=!skipMap && latest.size>0 && !folders.length;
  return {projects,latest,needsMap,map:folders.length&&!skipMap?{counts:{projects:projects.length-latest.size},unusedNames:[],numbered:projects.filter(p=>latest.has(p.sourceId))}:null,losses:needsMap?["folderNames"]:[]};
}
const parts=(items,type)=>items.filter(x=>x?.type===type).flatMap(x=>Array.isArray(x.content)?x.content.map(p=>title(p?.text)):[]).filter(Boolean).join("\n");
export function conversation(row) {
  const h=history(row),nodes=h?.messages;
  const chat={sourceId:row.id,title:title(row.title)||title(row.chat?.title),createdAt:stamp(row.created_at),updatedAt:stamp(row.updated_at),
    systemPrompt:title((row.chat??row).options?.system),projectRef:row.folder_id??null,currentLeaf:h?.currentId??null};
  if(!object(nodes)) return chat;
  const queue=[],messages=[],seen=new Set();
  for(const [id,m] of Object.entries(nodes)) {
    if(!object(m)||m.id!==id||!Array.isArray(m.childrenIds)) return chat;
    if(m.parentId==null) queue.push(id);
  }
  for(const id of queue) {
    if(seen.has(id)||!Object.hasOwn(nodes,id)) return chat;
    seen.add(id);
    const m=nodes[id],output=Array.isArray(m.output)?m.output:[];
    for(const child of m.childrenIds) {
      if(typeof child!=="string"||nodes[child]?.parentId!==id) return chat;
      queue.push(child);
    }
    if(m.role==="assistant" && m.done===false && !m.content && !output.length && !m.childrenIds.length) {
      if(chat.currentLeaf===id) chat.currentLeaf=m.parentId;
      continue;
    }
    const attachments=[];
    if(m.role==="user" && Array.isArray(m.files)) for(const f of m.files) {
      if(title(f?.name)) attachments.push({kind:"file",name:f.name,missing:true,...(Number.isSafeInteger(f.size)?{size:f.size}:{})});
    }
    messages.push({sourceId:id,parentSourceId:m.parentId,role:m.role,model:title(m.model),time:stamp(m.timestamp),
      text:title(m.content)||parts(output,"message"),reasoning:parts(output,"reasoning"),attachments});
  }
  if(seen.size===Object.keys(nodes).length) chat.messages=messages;
  return chat;
}
export async function read(entries,report,{skipMap=false,signal,resources,adapter,extractAttachment}={}) {
  const categories=new Map(),chats=[],folders=[],raw=new Map();
  for(const e of entries) {
    signal?.throwIfAborted();
    const r=await json(e);
    if(folder(r)&&e.kind==="json-element" && !object(r?.chat)) {folders.push(r);categories.set(e,"owuiFolders.added");continue;}
    // The generic chat label also supplies the single-input chat count.
    if(!object(history(r)?.messages)||!validSourceId(r.id)||raw.has(r.id)) {
      report.notImported.push(inputResult(e.inputIndex,{path:e.path,container:e.container??null,reason:"reason.damaged"}));continue;
    }
    raw.set(r.id,r);chats.push(conversation(r));
  }
  if(!chats.length) return {none:true};
  const ids=new Set(chats.map(c=>c.projectRef).filter(validSourceId));
  if(!skipMap && ids.size && !folders.length && resources?.lookup) {
    const found=await resources.lookup(adapter,ids,signal);
    if(found) for(const f of found) folders.push(f);
  }
  const rows=projectRows(chats,folders,skipMap);
  const source={app:manifest.id,chats,projects:rows.projects,files:[],memory:[]};
  const groups=new Map();
  let lostKnowledge=resources?.lostKnowledge??false,lostFiles=lostKnowledge;
  if(resources?.files) {
    source.memory=resources.memory??[];
    for(const item of resources.refused??[]) report.notImported.push(item);
    for(const name of resources.missing) report.notImported.push({path:name,reason:"reason.notFound"});
    if(resources.missing.length||resources.refused?.length) lostFiles=true;
    for(const {sourceId,name,load,groups:links} of resources.sources) {
      signal.throwIfAborted();
      let bytes;
      try {bytes=await load();} catch {signal.throwIfAborted();report.notImported.push({path:name,reason:"reason.cantRead"});lostFiles=true;if(links?.length) lostKnowledge=true;continue;}
      if(!bytes.length||!ATTACHMENT_FORMATS.has(extname(name).toLowerCase())) {
        report.notImported.push({path:name,reason:bytes.length?"reason.unsupported":"reason.empty"});lostFiles=true;if(links?.length) lostKnowledge=true;continue;
      }
      const key=validSourceId(sourceId)?sourceId:createHash("sha256").update(sourceId).digest("hex");
      source.files.push({sourceId:key,name,bytes});
      for(const group of links??[]) if(validSourceId(group.id)&&title(group.name).trim()) {
        if(!groups.has(group.id)) groups.set(group.id,{id:group.id,name:group.name,files:[]});
        groups.get(group.id).files.push(key);
      }
    }
    for(const chat of chats) for(const message of chat.messages??[]) {
      const files=history(raw.get(chat.sourceId)).messages[message.sourceId].files;
      if(!Array.isArray(files)||message.role!=="user") continue;
      const named=files.filter(f=>title(f?.name));
      for(const [i,item] of message.attachments.entries()) {
        const load=resources.files.get(named[i]?.id);
        if(!load) {
          if(!report.notImported.some(r=>r.path===item.name)) report.notImported.push({path:item.name,reason:"reason.notFound"});
          lostFiles=true;continue;
        }
        const name=item.name,format=ATTACHMENT_FORMATS.get(extname(name).toLowerCase());
        if(!format) continue;
        signal.throwIfAborted();
        try {
          const body=await load();
          if(format.startsWith("image/")) message.attachments[i]={kind:"image",name,dataUrl:"data:"+format+";base64,"+body.toString("base64")};
          else if(format.startsWith("audio/")) message.attachments[i]={kind:"audio",name,mimeType:format,data:body.toString("base64")};
          else {
            const {text}=await extractAttachment({name,body},signal);
            if(text?.trim()) message.attachments[i]={kind:"text",name,content:text};
          }
        } catch {signal.throwIfAborted();report.notImported.push({path:name,reason:"reason.cantRead"});lostFiles=true;}
      }
    }
  }
  lostFiles ||= chats.some(c=>c.messages?.some(m=>m.attachments.some(a=>a.missing)));
  // Offer an independent account file under its own name. It remains a file,
  // not a library. Never assign a second row to an existing group member.
  const grouped=new Set([...groups.values()].flatMap(g=>g.files));
  for(const f of source.files) if(!grouped.has(f.sourceId)) {
    let id="file:"+createHash("sha256").update(f.sourceId).digest("hex");
    while(groups.has(id)) id+="_";
    groups.set(id,{id,name:f.name,files:[f.sourceId]});
  }
  const recoveryInputs=[];
  if(resources?.files) {
    const hash=createHash("sha256").update(JSON.stringify([source.memory,resources.identities,resources.missing,resources.refused,[...groups.values()]]));
    for(const file of source.files) hash.update(JSON.stringify([file.sourceId,file.name,file.bytes.length])).update(file.bytes);
    recoveryInputs.push(hash.digest("hex"));
  }
  const admittedProjects=valid=>{
    const allowed=projectRows(chats,folders,skipMap,valid);
    return {...allowed,losses:[...allowed.losses,...losses()]};
  };
  const losses=()=>[...(lostFiles?["fileContents"]:[]),...(lostKnowledge?["knowledge"]:[])];
  return {...rows,losses:[...rows.losses,...losses()],admittedProjects,categories,source,recoveryInputs,groups:[...groups.values()]};
}

export {local} from "../local/openwebui.mjs";
export {site} from "../remote/openwebui.mjs";
