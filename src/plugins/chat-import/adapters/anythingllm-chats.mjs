// Appendix B: resolve overlap by ordered text evidence, never by title.
import {createHash} from "node:crypto";
import ui from "../../../../config/ui-text.json" with {type:"json"};
const words=ui.chatImport;
export const key=(...parts)=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const text=x=>typeof x==="string"?x:"";
const content=x=>Array.isArray(x)?x.filter(p=>p.type==="text").map(p=>p.text).join("\n"):text(x);
function message(role,value,time,reasoning="",attachments=[]) {
  let body=content(value);
  if(role==="assistant") body=body.replace(/<think>([\s\S]*?)<\/think>/giu,(_,part)=>{
    reasoning=[reasoning,part.trim()].filter(Boolean).join("\n");return "";
  }).trim();
  const images=(Array.isArray(attachments)?attachments:[]).flatMap(a=>{
    const dataUrl=a?.content??a?.dataUrl;
    return typeof dataUrl==="string"&&dataUrl.startsWith("data:image/")?[{kind:"image",name:a.name,dataUrl}]:[];
  });
  return {role,text:body,reasoning:text(reasoning),time,attachments:images};
}
function append(chat,m) {
  if(!m.text&&!m.reasoning&&!m.attachments.length) return;
  chat.keys.push(key(m.role,m.text.trim(),m.reasoning.trim()));
  chat.messages.push(m);
}
function make(title,workspace,input,kind) {
  return {title,workspace,input,kind,keys:[],messages:[]};
}
const time=x=>typeof x==="number"?x:Date.parse(x);
export function databaseChats(data,input) {
  const chats=new Map(),projects=new Map(),threads=new Map(data.threads.map(t=>[t.id,t]));
  for(const w of data.workspaces) projects.set(w.id,{sourceId:key(data.install,w.id),name:w.name,instructions:w.openAiPrompt??"",
    model:w.chatModel??"",documents:[],memory:[]});
  for(const r of data.chats) {
    const w=projects.get(r.workspaceId),thread=threads.get(r.thread_id);
    if(!w||r.thread_id!=null&&thread?.workspace_id!==r.workspaceId) throw new Error("program.unreadable");
    const api=r.api_session_id;
    // Each row was filtered by user, including shared threads and API sessions.
    const scope=api!=null?["api",r.workspaceId,api]:thread?["thread",thread.id]:["main",r.workspaceId];
    const id=key(data.install,...scope,...(data.account==null?[]:["account",data.account]));
    const title=api!=null?words.name.apiChat.replace("<workspace>",()=>w.name):thread?.name??w.name;
    if(!chats.has(id)) chats.set(id,{...make(title,w.name,input,"database"),sourceId:id,projectRef:w.sourceId,recordedTitle:api==null?thread?.name:null});
    const chat=chats.get(id),reply=JSON.parse(r.response),at=time(r.createdAt);
    const user=message("user",r.prompt,at,"",reply.attachments),assistant=message("assistant",reply.text,at);
    for(const m of [user,assistant]) {
      m.model=w.model;m.sourceId=key(data.install,r.id,m.role);m.parentSourceId=chat.messages.at(-1)?.sourceId??null;
      append(chat,m);
    }
    const titles=(reply.sources??[]).map(s=>text(s?.title)).filter(Boolean);
    if(titles.length&&chat.messages.at(-1)===assistant) assistant.text+=[words.chat.sources,...titles].join("\n").replace(/^/u,"\n\n");
  }
  for(const m of data.memory) {
    const note={sourceId:key(data.install,m.id),name:"memory.txt",content:m.content};
    if(m.workspace_id==null) (data.notes??=[]).push(note);
    else projects.get(m.workspace_id)?.memory.push(note);
  }
  return {projects,chats:[...chats.values()]};
}
export function transcript(r,input,kind="single") {
  const chat=make(r.thread||r.workspace||input.path,r.workspace,input,kind);
  for(const m of r.messages) {
    if(m.role==="system"&&kind==="lines") {chat.systemPrompt=content(m.content);continue;}
    append(chat,message(m.role,m.content,r.exported?time(r.exported):null,m.reasoning));
  }
  return chat;
}
export function history(rows,input) {
  const chats=new Map();
  for(const r of rows.sort((a,b)=>time(a.sent_at)-time(b.sent_at))) {
    if(!chats.has(r.workspace)) chats.set(r.workspace,make(r.workspace,r.workspace,input,"whole"));
    const chat=chats.get(r.workspace),at=time(r.sent_at);
    append(chat,message("user",r.prompt,at,"",r.attachments));append(chat,message("assistant",r.response,at));
  }
  return [...chats.values()];
}
// Earliest and latest embeddings must agree at every position.
export function match(needle,haystack) {
  if(!needle.length) return null;
  let i=0;
  const found=[];
  for(const k of needle) {
    i=haystack.indexOf(k,i);
    if(i<0) return null;
    found.push(i++);
  }
  i=haystack.length;
  for(let n=needle.length-1;n>=0;n--) {
    i=haystack.lastIndexOf(needle[n],i-1);
    if(i!==found[n]) return false;
  }
  return found;
}
function sameInput(a,b) {
  const x=a.input,y=b.input;
  return x===y||x?.path!=null&&x.path===y?.path&&x.inputIndex===y.inputIndex&&x.container===y.container;
}
function unique(chat,candidates) {
  let result=null;
  for(const other of candidates) {
    if(sameInput(chat,other)) continue;
    const indexes=match(chat.keys,other.keys);
    if(indexes===null) continue;
    if(result||!indexes) return false;
    result={other,indexes};
  }
  return result;
}
export function combine(database,whole,singles,lines) {
  const covered=[],ambiguous=new Set(),kept=[...database];
  const hidden=chat=>covered.push({title:chat.title, workspace:chat.workspace});
  // Census before moving any rows. A later candidate must be able to veto
  // a seemingly unique earlier match, even if that candidate is itself covered.
  const all=[...database,...whole,...singles,...lines];
  const matches=new Map(all.slice(database.length).map(c=>[c,unique(c,all)]));
  // A whole export interleaves workspace threads. Establish equivalence
  // against the untouched workspace, not just the common excerpt.
  const represents=(main,db)=>{
    if(main.workspace!==db.workspace) return false;
    const at=match(db.keys,main.keys);
    return Boolean(at&&at.every((i,n)=>main.messages[i].time===db.messages[n].time));
  };
  const joins=new Map();
  for(const c of singles) {
    const hit=unique(c,whole);
    const db=unique(c,database);
    if(!hit||unique(c,singles)!==null||db===false||db&&!represents(hit.other,db.other)) continue;
    const line=unique(c,lines);
    if(line===false||line&&unique(line.other,whole)?.other!==hit.other) continue;
    if(!joins.has(hit.other)) joins.set(hit.other,[]);
    joins.get(hit.other).push({c,indexes:hit.indexes});
  }
  // A proposed match is evidence only if no other thread takes any of it.
  for(const [main,parts] of joins) {
    const counts=new Map();
    for(const {indexes} of parts) for(const i of indexes) counts.set(i,(counts.get(i)??0)+1);
    joins.set(main,parts.filter(({indexes})=>indexes.every(i=>counts.get(i)===1)));
  }
  // A workspace JSONL transcript may cover several threads. Compare before splitting.
  const additional=[];
  for(const c of lines) {
    const hit=unique(c,whole);
    const db=unique(c,database);
    // Whole and JSONL can describe the very same complete database transcript.
    const same=db&&hit&&represents(hit.other,db.other);
    const transcript=unique(c,singles);
    const joined=hit&&transcript&&joins.get(hit.other)?.some(part=>part.c===transcript.other);
    if(hit&&unique(c,lines)===null&&(db===null||same)&&(transcript===null||joined)) hidden(c);
    else additional.push(c);
  }
  for(const [main,parts] of joins) {
    const used=new Set();
    for(const {c,indexes} of parts) {
      indexes.forEach((i,n)=>{
        const original=main.messages[i];
        c.messages[n].time=original.time;
        c.messages[n].attachments=original.attachments;
        used.add(i);
      });
    }
    main.messages=main.messages.filter((_,i)=>!used.has(i));
    main.keys=main.keys.filter((_,i)=>!used.has(i));
    if(!main.messages.length) hidden(main);
  }
  const remaining=[...whole,...singles,...additional].filter(c=>c.keys.length);
  const priority=(a,b)=>b.keys.length-a.keys.length||key(a.workspace,a.title,a.messages).localeCompare(key(b.workspace,b.title,b.messages));
  remaining.sort(priority);
  for(const c of remaining) {
    if(!c.keys.length) continue;
    const hit=unique(c,kept);
    // A joined transcript can be represented by the richer database chat.
    // A second independent candidate or repeated run prevents suppression.
    const db=unique(c,database);
    const alternatives=unique(c,remaining);
    if(hit&&((db&&alternatives===null)||
      (matches.get(c)!==false&&alternatives!==false&&db===null))) {
      const carries=c.messages.every((m,n)=>m.attachments.every(a=>
        hit.other.messages[hit.indexes[n]].attachments.some(b=>b.dataUrl===a.dataUrl)));
      if(carries) {hidden(c);continue;}
    }
    const keys=new Set(c.keys);
    for(const other of kept) if(!sameInput(c,other)&&other.keys.some(k=>keys.has(k))) {
      ambiguous.add(other);ambiguous.add(c);
    }
    kept.push(c);
  }
  for(const c of kept) {
    c.createdAt=c.messages[0]?.time??null;c.updatedAt=c.messages.at(-1)?.time??null;
  }
  return {kept,covered,ambiguous};
}
