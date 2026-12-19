// A20 / Appendix B. Only content admits a conversation; companions belong
// to the archive with that conversation, not to arbitrary adjacent uploads.
import { inputResult, JOB_LIMITS } from "../job.mjs";
import { validSourceId } from "../model.mjs";
import { projectNames, parseNames } from "./chatgpt-names.mjs";
import { attachFiles } from "./chatgpt-files.mjs";

export const manifest=Object.freeze({
  id:"chatgpt", label:"ChatGPT", order:3, routes:["file"], projects:"guided", version:"1",
  getExport:{sourceOrder:1,steps:[1,2,3,4].map(n=>"chatgptRequest.step"+n),later:true},menuLabels:{controls:"Data controls",data:"Export data",export:"Export",download:"Download data export"},
  losses:{projectLinks:{panel:"chatgptFork"}},
  guide:{request:"chatgptRequest",fork:"chatgptFork",map:"chatgptNames",copy:"chatgptNames",
    mapSteps:["chatgptNames.step1","chatgptNames.step2","chatgptNames.step3"],
    links:{"chatgptRequest.step1":{label:"open",target:"chatgpt-settings"},
      "chatgptNames.step1":{label:"open",target:"chatgpt"},"chatgptNames.step2":{label:"copy"}}}
});
const object=value=>value && typeof value==="object" && !Array.isArray(value);
const json=async entry=>{try{return await entry.json();}catch{return null;}};
const archive=entry=>entry.inputIndex??entry.container;
// Only controls framing; recognition still requires a real conversation.
export function payloadPaths(paths) {
  return paths.some(path=>/^conversations(?:-\d+)?\.json$/iu.test(path)) &&
    paths.some(path=>["library_files.json","conversation_asset_file_names.json"].includes(path))
    ? paths.filter(path=>/^[^/]+\.dat$/iu.test(path)) : [];
}
const chatPart=entry=>entry.kind==="json-element" && (!entry.container || /^conversations(?:-\d+)?\.json$/iu.test(entry.path));
const isChat=value=>object(value) && object(value.mapping) && Object.hasOwn(value,"current_node");
async function names(entry) {
  if (entry.container || entry.kind!=="file" || entry.size>JOB_LIMITS.elementBytes) return null;
  try {return parseNames(await entry.text());} catch {return null;}
}
export async function acceptsMap(entries) {return entries.length===1 && Boolean(await names(entries[0]));}
export async function recognise(entries) {
  const mine=new Set(), containers=new Set();
  for (const entry of entries) {
    if (chatPart(entry) && isChat(await json(entry))) {
      mine.add(entry);
      if(entry.container) containers.add(archive(entry));
    } else if (await names(entry)) mine.add(entry);
  }
  for (const entry of entries) if(entry.container && containers.has(archive(entry))) mine.add(entry);
  return [...mine];
}

const ms=value=>Number.isFinite(value)?Math.trunc(value*1000):null;
const string=value=>typeof value==="string"?value:"";
function message(id,node,{refs,named},entry) {
  const raw=node?.message, role=raw?.author?.role, body=raw?.content??{};
  const parts=Array.isArray(body.parts)?body.parts:[];
  const result={sourceId:id,parentSourceId:node?.parent??null,role:!raw || role==="system"?"system":role==="user"?"user":"assistant",
    model:string(raw?.metadata?.model_slug),time:ms(raw?.create_time),attachments:[]};
  if (!raw) return result;
  if (body.content_type==="thoughts" && Array.isArray(body.thoughts))
    result.reasoning=body.thoughts.map(t=>[string(t?.summary),string(t?.content)].filter(Boolean).join("\n")).join("\n");
  else if (body.content_type==="reasoning_recap") result.reasoning=string(body.content);
  else if (["text","multimodal_text"].includes(body.content_type) && ["assistant","user"].includes(role))
    result.text=parts.map(p=>typeof p==="string"?p:p?.content_type==="audio_transcription"?string(p.text):"").filter(Boolean).join("\n");
  else result.toolText=string(body.text) || (role==="tool"?parts.map(p=>string(p)||string(p?.text)).filter(Boolean).join("\n"):"") || JSON.stringify(body);
  const assets=Array.isArray(raw.metadata?.attachments)?raw.metadata.attachments:[];
  for (const asset of assets) if (string(asset?.name)) named.push({asset,message:result,entry});
  for (const key of new Set([...assets.map(a=>a?.id),...parts.map(a=>string(a?.asset_pointer).split("//").at(-1))])) {
    if (!key || typeof key!=="string") continue;
    if (!refs.has(key)) refs.set(key,[]);
    refs.get(key).push(result);
  }
  return result;
}
// A20 is parent-only. Public exports also declare ordered children.
// An inconsistent declaration invalidates just that chat (O4).
function ordered(mapping) {
  const children=new Map(), queue=[];
  for(const [id,node] of Object.entries(mapping)) {
    if (!object(node) || (node.id!==undefined && node.id!==id)) return;
    if (node.parent==null) queue.push(id);
    else {
      if(!children.has(node.parent)) children.set(node.parent,[]);
      children.get(node.parent).push(id);
    }
  }
  for(const id of queue) {
    const actual=children.get(id)??[], declared=mapping[id].children;
    if (declared!==undefined && (!Array.isArray(declared) || declared.length!==actual.length ||
        new Set(declared).size!==actual.length || declared.some(k=>typeof k!=="string" || mapping[k]?.parent!==id))) return;
    for(const k of declared??actual) queue.push(k);
  }
  if (queue.length===Object.keys(mapping).length) return queue;
}

function conversation(raw,group,entry) {
  const order=ordered(raw.mapping);
  // Even a broken graph can name a missing file. Never treat its edges
  // as usable attachment destinations.
  if (!order) for (const node of Object.values(raw.mapping)) {
    const assets=node?.message?.metadata?.attachments;
    if (Array.isArray(assets)) for(const asset of assets)
      if(string(asset?.name)) group.named.push({asset,entry});
  }
  const sourceId=raw.conversation_id??raw.id;
  const ref=string(raw.conversation_template_id);
  return {sourceId,title:string(raw.title),createdAt:ms(raw.create_time),updatedAt:ms(raw.update_time),
    projectRef:/^g-p-[0-9a-f]+$/iu.test(ref)?ref:null,currentLeaf:raw.current_node,
    messages:order?.map(id=>message(id,raw.mapping[id],group,entry))};
}

export async function read(entries,report,{skipMap=false,signal,extractAttachment}={}) {
  const categories=new Map(), groups=new Map(), chats=[], files=[], lists=[], ids=new Set();
  const refuse=(entry,reason,path=entry.path)=>report.notImported.push(inputResult(entry.inputIndex,{path,container:entry.container??null,reason}));
  const totals={library:0,additional:0,thread:0,unfiled:0};
  for (const entry of entries) {
    signal?.throwIfAborted();
    const list=await names(entry);
    categories.set(entry,list?"chatgptNames.added":"file.chatgptExport");
    if (list) {lists.push(...list);continue;}
    const key=archive(entry);
    if(!groups.has(key)) groups.set(key,{refs:new Map(),named:[],threads:new Map(),library:[],aliases:new Map(),members:new Map()});
    const group=groups.get(key);
    if (/\.dat$/iu.test(entry.path) && entry.container) {
      group.members.set(entry.path,entry.member??entry);
    } else if (chatPart(entry)) {
      const raw=await json(entry), id=raw?.conversation_id??raw?.id;
      if (!isChat(raw) || typeof id!=="string" || !id || ids.has(id)) {refuse(entry,"reason.damaged");continue;}
      const chat=conversation(raw,group,entry);
      ids.add(id);chats.push(chat);
      group.threads.set(id,new Map((chat.messages??[]).map(m=>[m.sourceId,m])));
    } else if (entry.path==="library_files.json" && entry.kind==="json-element") {
      const item=await json(entry);
      if (typeof item?.file_id==="string" && item.file_id) group.library.push({item,entry});
      else refuse(entry,"reason.damaged");
    } else if (entry.path==="conversation_asset_file_names.json" && entry.kind==="json") {
      group.aliasEntry=entry;
      const value=await json(entry);
      if (!object(value)) refuse(entry,"reason.damaged");
      else for (const [name,label] of Object.entries(value)) if (typeof label==="string") group.aliases.set(name,label);
    } else refuse(entry,"reason.unsupported");
  }
  if (!chats.length) {
    for(const entry of entries) refuse(entry,"reason.notChat");
    return {none:true};
  }
  // Keep malformed references on the chat for isolated rejection, never in the project inventory.
  const rows=projectNames(chats.filter(c=>!c.projectRef || validSourceId(c.projectRef)),lists.length?lists:null,skipMap);
  const owners=[];
  const projects=new Set(rows.projects.map(p=>p.sourceId));
  for(const group of groups.values()) await attachFiles(group,{files,projects,owners,refuse,signal,extractAttachment,totals});
  // There is no independent project inventory in A20. Recompute only
  // if final admission rejected a chat (including size and tree failures).
  const admittedProjects=valid=>{
    const evidenced=new Set(files.map(file=>file.projectRef).filter(Boolean)), messages=new Set();
    for(const chat of chats) if(valid.has(chat.sourceId)) {
      if(chat.projectRef) evidenced.add(chat.projectRef);
      for(const message of chat.messages) messages.add(message);
    }
    for(const {entry,name,threadId,recipients,aliasOnly,missing} of owners) {
      if(threadId?valid.has(threadId):recipients.some(m=>messages.has(m))) continue;
      if(missing) {refuse(entry,"reason.notFound",name);continue;}
      refuse(entry,"reason.damaged",name);
      totals[aliasOnly?"additional":"library"]--;
      if(threadId) totals.thread--;
    }
    return projectNames(chats,lists.length?lists:null,skipMap,evidenced);
  };
  return {...rows,admittedProjects,categories,chatCategory:"file.chatgptExport",totals,source:{app:manifest.id,chats,projects:rows.projects,files,memory:[]}};
}
