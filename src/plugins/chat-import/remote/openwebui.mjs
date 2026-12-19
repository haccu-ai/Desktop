// O24. Origin-only requests. Credentials never pass into staging or host errors.
import {readFile} from "node:fs/promises";
import {createReader} from "../reader.mjs";

const invalid=()=>{throw Object.assign(new Error("MIRA_CHAT_IMPORT_INPUT"),{code:"MIRA_CHAT_IMPORT_INPUT"});};
function local(host) {
  if(host==="localhost"||host==="[::1]"||/^\[f[cd][\da-f]{2}:/u.test(host)) return true;
  if(!/^\d+\.\d+\.\d+\.\d+$/u.test(host)) return false;
  const [a,b]=host.split(".").map(Number);
  return a===10||a===127||a===192&&b===168||a===172&&b>=16&&b<=31||a===169&&b===254;
}
function address(origin) {
  if(typeof origin!=="string"||!/^https?:\/\/[^\s\\/?#@]+\/?$/iu.test(origin)) invalid();
  try {return new URL(origin);} catch {invalid();}
}
async function request(ctx,path,token,credentials) {
  const url=address(ctx.origin);
  if(url.protocol!=="https:"&&!local(url.hostname)) invalid();
  try {
    const headers=token?{Authorization:"Bearer "+token}:{};
    if(credentials) headers["Content-Type"]="application/json";
    const response=await ctx.fetchFn(url.origin+path,{headers,redirect:"error",credentials:"omit",signal:ctx.signal,
      ...(credentials?{method:"POST",body:JSON.stringify(credentials)}:{})});
    if(response.redirected || (response.url && new URL(response.url).origin!==url.origin)) invalid();
    return response;
  } catch {invalid();}
}
async function small(response,limit) {
  if(!response.ok||!response.body) invalid();
  const chunks=[];let size=0;
  for await (const part of response.body) {
    size+=part.length;if(size>limit) invalid();
    chunks.push(part);
  }
  try {return JSON.parse(Buffer.concat(chunks).toString());} catch {invalid();}
}
async function probe(ctx) {
  const url=address(ctx.origin);
  if(url.protocol==="http:"&&!local(url.hostname)) return {reason:"site.secureOnly"};
  try {
    const r=await small(await request(ctx,"/api/config"),ctx.job.limits.elementBytes);
    if(typeof r.name!=="string"||!r.name||typeof r.version!=="string"||!r.oauth||
       typeof r.features?.enable_login_form!=="boolean") invalid();
    return {software:"openwebui",name:r.name,signIn:r.features.enable_login_form && r.features.enable_password_auth!==false};
  } catch {ctx.signal.throwIfAborted();return {reason:"site.notOpenWebUI"};}
}
async function signIn(ctx,email,password) {
  const response=await request(ctx,"/api/v1/auths/signin",null,{email,password});
  if(!response.ok) {await response.body?.cancel();return null;}
  const r=await small(response,ctx.job.limits.elementBytes);
  return typeof r.token==="string"&&r.token?r.token:null;
}
const segment=id=>{
  if(typeof id!=="string"||!id||id==="."||id===".."||/[\\/]/u.test(id)) invalid();
  return encodeURIComponent(id);
};
async function fetchAll(ctx,token) {
  const {job,resolvePublic,signal}=ctx;
  const get=path=>request(ctx,"/api/v1/"+path,token);
  const files=new Map(),sources=[],missing=[],refused=[],identities=[];
  let records="auto";
  async function stage(path,name,item) {
    const label=item?.name||name;
    let response;
    try {response=await get(path);}
    catch(e) {
      signal.throwIfAborted();
      if(!item) throw e;
      refused.push({path:label,reason:"reason.cantRead"});return null;
    }
    if(!response.ok) {
      await response.body?.cancel();
      if(!item||response.status===401) invalid();
      if(response.status===404) missing.push(label);
      else refused.push({path:label,reason:"reason.cantRead"});
      return null;
    }
    // A14 /chats/all explicitly declares NDJSON. A damaged first record
    // must not override the declared framing. Also accept array exports.
    if(path==="chats/all"&&/^application\/(?:x-)?ndjson(?:;|$)/iu.test(response.headers.get("content-type"))) records="ndjson";
    if(!item) return job.addFile(name,response.body,{signal});
    const over=new Error("reason.tooLarge");
    async function* bounded() {
      let bytes=0;
      for await(const chunk of response.body) {
        if((bytes+=chunk.length)>job.limits.elementBytes) throw over;
        yield chunk;
      }
    }
    try {
      const file=await job.addFile(name,name==="attachment"?bounded():response.body,{signal});
      identities.push([name,item.id,file.sha256]);
      return file;
    } catch(e) {
      signal.throwIfAborted();
      refused.push({path:label,reason:e===over?over.message:e.reason??"reason.cantRead"});
      return null;
    }
  }
  // Two required exports; optional attachments and collections are discovered afterwards.
  ctx.onProgress?.({file:1,total:2});
  const chats=await stage("chats/all","chats.ndjson");
  ctx.onProgress?.({file:2,total:2});
  await stage("folders/","folders.json");
  ctx.onProgress?.({preparing:true});
  // The server supplies independent records. Cache good lines and named refusals together.
  const reader=createReader({job,resolvePublic,records});
  const {entries}=await reader.readFiles([chats],{signal});
  for(const e of entries) {
    const row=await e.json();
    for(const m of Object.values((row?.chat??row)?.history?.messages??{})) {
      if(!Array.isArray(m?.files)) continue;
      for(const f of m.files) if(f && !files.has(f.id)) {
        let id;
        try {id=segment(f.id);}
        catch {refused.push({path:typeof f.name==="string"?f.name:chats.path,reason:"reason.damaged"});continue;}
        const file=await stage("files/"+id+"/content","attachment",f);
        files.set(f.id,file?()=>readFile(file.staged):null);
      }
    }
  }
  const beforeKnowledge=missing.length+refused.length;
  const seen=new Set();
  const archive=createReader({job,resolvePublic,adapters:[{payloadPaths:paths=>paths}]});
  for(let page=1;;page++) {
    const batch=await small(await get("knowledge/"+(page===1?"":"?page="+page)),job.limits.jsonBytes);
    const list=Array.isArray(batch)?batch:batch.items;
    if(!Array.isArray(list)) invalid();
    for(const item of list) {
      const {id,name}=item??{};
      let key;
      try {key=segment(id);}
      catch {refused.push({path:typeof name==="string"?name:"knowledge.zip",reason:"reason.damaged"});continue;}
      if(seen.has(id)) invalid();
      seen.add(id);
      const zip=await stage("knowledge/"+key+"/export","knowledge.zip",{id,name});
      if(!zip) continue;
      const result=await archive.readFiles([zip],{signal});
      for(const row of result.refused) refused.push({path:row.path,reason:row.reason});
      for(const e of result.entries) {
        if(!e.member) invalid();
        if(e.size>job.limits.elementBytes) {refused.push({path:e.path,reason:"reason.tooLarge"});continue;}
        sources.push({groups:[{id,name}],sourceId:id+":"+e.path,name:e.path.split("/").at(-1),load:e.buffer});
      }
    }
    if(!list.length||!Number.isInteger(batch.total)||seen.size>=batch.total) break;
  }
  return {files,sources,missing,refused,identities,lostKnowledge:missing.length+refused.length>beforeKnowledge,inputs:job.files.slice(0,2)};
}
export const site=Object.freeze({probe,signIn,fetch:fetchAll});
