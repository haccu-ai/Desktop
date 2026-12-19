// A19. Read selected columns from the private copy, never paths in file.path.
import {readFile} from "node:fs/promises";
import {checked} from "./discover.mjs";
import {describeChat} from "../scan.mjs";
import {checkChat,validSourceId} from "../model.mjs";
import {conversation} from "../adapters/openwebui.mjs";

const schema={
  user:"id,name,last_active_at",chat:"id,user_id,title,created_at,updated_at,archived,pinned,folder_id,current_message_id,chat",
  chat_message:"id,chat_id,user_id,parent_id,role,content,output,model_id,files,sources,done,created_at",
  folder:"id,user_id,name,parent_id",file:"id,user_id,filename,data,path",knowledge:"id,user_id,name",
  knowledge_file:"knowledge_id,file_id,user_id",memory:"id,user_id,content"
};
const fail=()=>{throw new Error("program.unreadable");};
function accounts(db) {
  for(const [table,fields] of Object.entries(schema)) {
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) fail();
    db.prepare("SELECT "+fields+" FROM "+table+" LIMIT 0").all();
  }
  const users=db.prepare("SELECT id,name,last_active_at*1000 AS at,(SELECT count(*) FROM chat WHERE chat.user_id=user.id) AS chats FROM user ORDER BY last_active_at DESC,id").all();
  if(!users.length || users.some(u=>!validSourceId(u.id)||typeof u.name!=="string")) fail();
  return users;
}
const parse=value=>value==null?null:JSON.parse(value);
function record(row,entries) {
  const messages=Object.create(null),prefix=row.id+"-";
  if(!validSourceId(row.id)||!Number.isInteger(row.created_at)||!Number.isInteger(row.updated_at)||
    row.updated_at<row.created_at||row.updated_at>253402300799) fail();
  for(const m of entries) {
    if(!m.id.startsWith(prefix)||!Number.isInteger(m.created_at)||m.created_at<row.created_at||m.created_at>row.updated_at) fail();
    const id=m.id.slice(prefix.length);
    const content=parse(m.content),output=parse(m.output);
    if(!validSourceId(id)||messages[id]||(content!=null&&typeof content!=="string")||(output!=null&&!Array.isArray(output))) fail();
    messages[id]={id,role:m.role,parentId:m.parent_id,childrenIds:[],timestamp:m.created_at,model:m.model_id,
      done:m.done==null?undefined:Boolean(m.done),content,output,files:parse(m.files)};
  }
  for(const m of Object.values(messages)) if(m.parentId!=null) messages[m.parentId].childrenIds.push(m.id);
  if(!messages[row.current_message_id]) fail();
  const chat={...parse(row.chat),history:{messages,currentId:row.current_message_id}};
  const value={id:row.id,title:row.title,folder_id:row.folder_id,created_at:row.created_at,updated_at:row.updated_at,chat};
  const converted=checkChat(conversation(value));
  if(converted.messages.some(m=>m.role==="assistant" && !m.text && !m.reasoning)||
    !describeChat(converted,{app:"openwebui",jobId:"preview"}).ok) fail();
  return value;
}
function selected(db,user) {
  const read=table=>db.prepare("SELECT "+schema[table]+" FROM "+table+" WHERE user_id=?").all(user);
  const grouped=new Map();
  for(const m of read("chat_message")) {
    if(!grouped.has(m.chat_id)) grouped.set(m.chat_id,[]);
    grouped.get(m.chat_id).push(m);
  }
  const chats=read("chat").map(row=>record(row,grouped.get(row.id)??[]));
  const knowledge=new Map(read("knowledge").map(({id,name})=>[id,{id,name}]));
  const linked=new Map();
  for(const link of read("knowledge_file")) {
    const group=knowledge.get(link.knowledge_id);
    if(!group) continue;
    if(!linked.has(link.file_id)) linked.set(link.file_id,[]);
    linked.get(link.file_id).push(group);
  }
  return {chats,folders:read("folder"),memory:read("memory"),items:read("file"),linked};
}
async function load(copy,user,job,signal) {
  const rows=checked(copy.path,db=>selected(db,user));
  const files=new Map(),sources=[],missing=[],refused=[],attached=new Set();
  for(const row of rows.chats) for(const m of Object.values(row.chat.history.messages)) {
    if(m.role==="user"&&Array.isArray(m.files)) for(const file of m.files) if(file?.id) attached.add(file.id);
  }
  for(const f of rows.items) if(!validSourceId(f.id)||!f.filename||/[\\/]/u.test(f.id+f.filename)) fail();
  for(const [name,items] of [["chats.json",rows.chats],["folders.json",rows.folders]]) {
    if(items.length) await job.addFile(name,[Buffer.from(JSON.stringify(items))],{signal});
  }
  const inputs=job.files.slice(),identities=[],memory=[];
  async function extra(name,content) {
    if(Buffer.byteLength(content)>job.limits.elementBytes) {refused.push({path:name,reason:"reason.tooLarge"});return null;}
    try {return await job.addFile("content",[Buffer.from(content)],{signal});}
    catch(e) {signal.throwIfAborted();refused.push({path:name,reason:e.reason??"reason.cantRead"});return null;}
  }
  for(const m of rows.memory) if(await extra("memory.txt",m.content)) memory.push({sourceId:m.id,name:"memory.txt",content:m.content});
  const uploads=await copy.uploads(rows.items,signal);
  for(const f of rows.items) {
    signal.throwIfAborted();
    let item=uploads.get(f.id);
    let name=f.filename;
    if(item?.reason) {refused.push({path:name,reason:item.reason});continue;}
    if(!item) {
      let text;
      try {text=parse(f.data)?.content;} catch {refused.push({path:name,reason:"reason.cantRead"});continue;}
      if(typeof text!=="string"||!text) {missing.push(name);continue;}
      if(!/\.txt$/iu.test(name)) name+=".txt";
      item=await extra(name,text);
      if(!item) continue;
    }
    identities.push([f.id,item.sha256]);
    const load=()=>readFile(item.staged);
    files.set(f.id,load);
    if(!attached.has(f.id)||rows.linked.has(f.id)) sources.push({sourceId:f.id,name,load,groups:rows.linked.get(f.id)});
  }
  const lostKnowledge=[...rows.linked.keys()].some(id=>!files.has(id));
  return {files,sources,missing,refused,inputs,identities,memory,lostKnowledge};

}
const spec={selectedUploads:true,name:"webui.db",config:"config.json",database:"data/webui.db",folders:["uploads"],
  resolve:s=>s.dataDir || (s.installDir?s.installDir+"/data":null)};
export const local={
  linux:{...spec,root:".config/Open WebUI",processes:["open-webui"]},
  windows:{...spec,root:"AppData/Roaming/Open WebUI",processes:["open-webui","open webui"]},
  accounts,load,
  lookup(copy,ids) {
    if(copy.accounts.length!==1) return null;
    const rows=checked(copy.path,db=>db.prepare("SELECT id,name,parent_id FROM folder WHERE user_id=?").all(copy.accounts[0].id));
    const found=new Set(rows.map(r=>r.id));
    return [...ids].every(id=>found.has(id))?rows:null;
  }
};
