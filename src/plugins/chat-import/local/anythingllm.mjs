// A17. Only the private SQLite snapshot is queried; no database-supplied path is opened.
import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {checked} from "./discover.mjs";
import {checkRelativePath} from "../job.mjs";

const spec={database:"storage/anythingllm.db",name:"anythingllm.db",selectedUploads:true,folders:["documents","generated-files"]};
const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const has=(db,name)=>Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'").get(name));
export function database(path) {
  try {return checked(path,db=>["workspaces","workspace_threads","workspace_chats"].every(t=>has(db,t)));}
  catch {return false;}
}
const rows=(db,table,fields,filter="",args=[])=>has(db,table)?db.prepare("SELECT "+fields+" FROM "+table+filter).all(...args):[];
function accounts(db) {
  const users=rows(db,"users","id,username");
  const counts=rows(db,"workspace_chats","user_id,workspaceId,thread_id,api_session_id,MAX(createdAt) AS at",
    " WHERE include=1 GROUP BY user_id,workspaceId,thread_id,api_session_id");
  if(!users.length) return [{id:"single",chats:counts.length,workspaces:db.prepare("SELECT count(*) AS n FROM workspaces").get().n}];
  return users.map(u=>{
    const own=counts.filter(c=>c.user_id===u.id);
    return {id:String(u.id),name:u.username,chats:own.length,at:own.reduce((a,r)=>Math.max(a,Number(r.at)),0),
      workspaces:new Set(own.map(r=>r.workspaceId)).size};
  }).sort((a,b)=>b.at-a.at);
}
export function accountList(path) {return checked(path,accounts);}
export function records(path,account) {
  return checked(path,db=>{
    const users=accounts(db),user=account??(users.length===1?users[0].id:null);
    if(!users.some(u=>u.id===user)) throw new Error("program.unreadable");
    const single=user==="single";
    const workspaces=rows(db,"workspaces","id,slug,createdAt,name,openAiPrompt,chatModel"," ORDER BY id");
    const install=rows(db,"system_settings","value"," WHERE label='telemetry_id'")[0]?.value||
      hash(workspaces.map(w=>[w.id,w.slug,w.createdAt]));
    const chats=rows(db,"workspace_chats","id,workspaceId,thread_id,prompt,response,createdAt,api_session_id",
      " WHERE include=1"+(single?"":" AND user_id=?")+" ORDER BY createdAt,id",single?[]:[Number(user)]);
    const owned=new Set(chats.map(r=>r.workspaceId));
    if(!single) for(const m of rows(db,"workspace_users","workspace_id"," WHERE user_id=?",[Number(user)])) owned.add(m.workspace_id);
    const allowed=id=>single||owned.has(id);
    const documents=rows(db,"workspace_documents","workspaceId,docpath,docId,filename").filter(d=>allowed(d.workspaceId));
    const memory=rows(db,"memories","id,workspace_id,content,scope"," WHERE "+(single?"user_id IS NULL":"user_id=?"),single?[]:[Number(user)])
      .filter(m=>m.workspace_id==null||allowed(m.workspace_id));
    return {install,workspaces:workspaces.filter(w=>allowed(w.id)),chats,documents,memory,single,account:single?null:user,
      threads:rows(db,"workspace_threads","id,name,workspace_id,user_id").filter(t=>single||t.user_id===Number(user)||t.user_id==null),
      visitors:has(db,"embed_chats")&&Boolean(db.prepare("SELECT 1 FROM embed_chats LIMIT 1").get())};
  });
}
async function load(copy,user,job,signal) {
  const data=records(copy.path,user);
  const db=await job.addFile(spec.database,createReadStream(copy.path),{signal});
  const wanted=new Set(data.documents.map(d=>"documents/"+d.docpath));
  const items=await copy.inventory(signal);
  const extras=[];
  for(const name of items.keys()) {
    if(name.startsWith("documents/")&&data.single) wanted.add(name);
    if(name.startsWith("generated-files/")&&data.single) extras.push({path:name,reason:"reason.unsupported"});
  }
  const names=[...wanted].filter(n=>checkRelativePath(n)===n&&items.has(n));
  const files=await copy.uploads(names.map(name=>({id:name,relative:name})),signal);
  const inputs=[db];
  for(const [name,file] of files) {
    if(file.reason) extras.push({path:name,reason:file.reason});
    else inputs.push(file);
  }
  return {inputs,account:user,extras};
}
export const local={
  linux:{...spec,root:".config/anythingllm-desktop",processes:["anythingllm-desktop"]},
  windows:{...spec,root:"AppData/Roaming/anythingllm-desktop",processes:["anythingllm"]},
  accounts,load,
  summary:path=>checked(path,db=>({
    workspaces:db.prepare("SELECT count(*) AS n FROM workspaces").get().n,
    chats:db.prepare("SELECT count(*) AS n FROM (SELECT 1 FROM workspace_chats WHERE include=1 GROUP BY user_id,workspaceId,thread_id,api_session_id)").get().n
  }))
};
