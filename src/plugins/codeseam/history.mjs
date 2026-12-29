// Private journal. Root handles come from the active Shield binding, not
// from the journal or a transcript. No Git executable, index or hooks.
import {randomUUID, createHash} from "node:crypto";
import {join, posix} from "node:path";
import {mkdir, lstat, readdir, statfs} from "node:fs/promises";
import {readCheckedFile} from "../../lib/checked-read.mjs";
import {atomicReplaceFile, durableUnlink} from "../../lib/atomic-file.mjs";

const fail = reason => { throw Error("MIRA_CODESEAM_"+reason); };
const key = /^[a-zA-Z0-9_-]{1,128}$/;
const digest = bytes => bytes===null ? null : createHash("sha256").update(bytes).digest("hex");
const transactionLimit = 16*1024*1024, quota=256*1024*1024;

function name(path) {
  if (typeof path!=="string" || !path || path.length>4096 || /[\\:\x00-\x1f]/.test(path) ||
      posix.normalize(path)!==path || path.split("/").some(p=>!p || [".","..",".git"].includes(p.toLowerCase())))
    fail("PATH");
  return path;
}
function encode(bytes) {
  if (bytes===null) return null;
  if (!Buffer.isBuffer(bytes) || bytes.includes(0) || bytes.length>4*1024*1024) fail("TEXT_ONLY");
  new TextDecoder("utf8",{fatal:true}).decode(bytes);
  return bytes.toString("base64");
}
const decode = text => text===null ? null : Buffer.from(text,"base64");
const same = (a,b) => a===null ? b===null : b!==null && a.equals(b);
const identity = value => {
  if(typeof value!=="string" || !key.test(value))fail("IDENTITY");
  return value;
};

export function createHistory(dataRoot) {
  // One queue across roots including aliases. File preconditions must also
  // be checked by the writer: an external editor is not part of this queue.
  let tail=Promise.resolve();
  function serial(fn) {
    const work=tail.then(fn);
    tail=work.catch(()=>{});
    return work;
  }
  async function folder(workspaceId) {
    let dir=dataRoot;
    for (const segment of ["codeseam","history",identity(workspaceId)]) {
      dir=join(dir,segment);
      await mkdir(dir,{mode:0o700}).catch(e=>{if(e.code!=="EEXIST")throw e});
      const metadata=await lstat(dir);
      if(!metadata.isDirectory() || (metadata.mode & 0o077) || metadata.uid!==process.getuid())fail("HISTORY");
    }
    return dir;
  }
  async function load(dir,id) {
    const file=join(dir,identity(id)+".json");
    const stat=await lstat(file);
    if(!stat.isFile() || stat.uid!==process.getuid() || (stat.mode&0o077) || stat.size>transactionLimit || stat.nlink!==1)fail("HISTORY");
    const row=JSON.parse(await readCheckedFile(file,stat,"utf8"));
    if(row.version!==1 || row.id!==id || !Array.isArray(row.changes) ||
        !["pending","partial","complete"].includes(row.state))fail("HISTORY");
    identity(row.rootId);
    if(row.conversationId!==undefined)identity(row.conversationId);
    if (row.undoOf!==null) identity(row.undoOf);
    if (!Number.isSafeInteger(row.at) || row.at<0 || !row.changes.length || row.changes.length>128)fail("HISTORY");
    if(row.state==="partial" && (!Array.isArray(row.skipped) || !row.skipped.length ||
        row.skipped.length+row.changes.length>128))fail("HISTORY");
    const seen=new Set((row.skipped??[]).map(name));
    for(const c of row.changes) {
      name(c.path);
      identity(c.stage);
      if(c.target!==undefined)identity(c.target);
      if(c.mode!==undefined && (!Number.isInteger(c.mode) || c.mode<0 || c.mode>0o777 ||
        (c.before===null)===(c.after===null)))fail("HISTORY");
      if(seen.has(c.path) || c.before===c.after)fail("HISTORY");
      seen.add(c.path);
      for(const k of ["before","after"]) if(encode(decode(c[k]))!==c[k])fail("HISTORY");
    }
    return row;
  }
  // A small durable pointer precedes each pending journal. Look only at
  // outstanding transactions, not the full history of every workspace.
  const pointer=(dir,workspace,id)=>join(dir,"..",workspace+"."+id+".pending");
  async function reserve(dir,workspace,row) {
    const targets=new Set(row.changes.map(c=>c.target));
    for(const file of await readdir(join(dir,".."))) {
      if(!file.endsWith(".pending"))continue;
      const [other,id,suffix,...extra]=file.split(".");
      if(suffix!=="pending" || extra.length)fail("HISTORY");
      const source=await folder(other);
      let prior;
      try {prior=await load(source,id)}
      catch(error){if(error.code!=="ENOENT")throw error}
      // Interrupted before publishing the journal or after settling it.
      if(prior?.state!=="pending")await durableUnlink(join(dir,"..",file));
      else if(prior.changes.some(c=>targets.has(c.target)))fail("RECOVERY_REQUIRED");
    }
    await atomicReplaceFile(pointer(dir,workspace,row.id),"");
  }
  async function prepare(binding,changes,undoOf,id) {
    const {workspaceId,rootId,signal}=binding;
    const dir=await folder(workspaceId);
    const row={version:1,id:identity(id),rootId:identity(rootId),at:Date.now(),state:"pending",undoOf,changes:[]};
    if(binding.conversationId!==undefined)row.conversationId=identity(binding.conversationId);
    if (!Array.isArray(changes) || !changes.length || changes.length>128) fail("LIMIT");
    let total=0;
    const seen=new Set();
    for(const change of changes) {
      signal?.throwIfAborted();
      const path=name(change.path);
      if(seen.has(path))fail("DUPLICATE");
      seen.add(path);
      const deleting=change.content===null && binding.snapshot;
      const snap=deleting?await binding.snapshot(path):null;
      const current=deleting?snap?.bytes??null:await binding.read(path);
      // Keep access bits on delete for a later restore. A fresh file may
      // only inherit them from a validated undo, not a caller's proposal.
      const mode=deleting?snap?.mode:undoOf && current===null?change.restoreMode:undefined;
      if(digest(current)!==change.expected)fail("CHANGED");
      const before=encode(current), after=encode(change.content);
      total+=(before?.length??0)+(after?.length??0);
      if(total>transactionLimit)fail("LIMIT");
      if(before!==after)row.changes.push({path,before,after,stage:randomUUID(),mode});
    }
    if(!row.changes.length)return null;
    if(binding.targetKey)for(const c of row.changes)c.target=await binding.targetKey(c.path);
    const record=join(dir,row.id+".json");
    const bytes=JSON.stringify(row);
    const space=await statfs(dir,{bigint:true});
    if(Buffer.byteLength(bytes)+64>transactionLimit || space.bavail*space.bsize<BigInt(3*Buffer.byteLength(bytes)+1048576))fail("LIMIT");
    const prior=[];
    // Count the new checkpoint and its undo source, but never evict the
    // source of this undo or an unsettled transaction.
    let retained=1,used=Buffer.byteLength(bytes)+64;
    for(const entry of await readdir(dir)) {
      if(!entry.endsWith(".json"))continue;
      const id=entry.slice(0,-5), old=await load(dir,id);
      if(old.id===row.id)fail("DUPLICATE");
      if(old.state==="pending" && old.rootId===rootId)fail("RECOVERY_REQUIRED");
      const size=(await lstat(join(dir,entry))).size;
      used+=size;
      if(old.state==="pending")continue;
      retained++;
      if(id!==undoOf)prior.push({id,at:old.at,size});
    }
    prior.sort((a,b)=>a.at-b.at);
    const prune=[];
    while(used>quota || retained>100) {
      const old=prior.shift();
      if(!old)fail("LIMIT");
      prune.push(old.id);
      retained--;
      used-=old.size;
    }
    signal?.throwIfAborted();
    if(binding.targetKey)await reserve(dir,workspaceId,row);
    return {row,dir,record,bytes,prune};
  }
  async function commit(binding,changes,undoOf=null,id=randomUUID(),onRefusal) {
    const {signal,workspaceId}=binding;
    let ready;
    try {ready=await prepare(binding,changes,undoOf,id)}
    catch(error){
      signal?.throwIfAborted();
      if(onRefusal && (/^MIRA_CODESEAM_(CHANGED|LIMIT|PATH|TEXT_ONLY|RECOVERY_REQUIRED)$/.test(error.message) ||
          ["HOST_PARENT_MISSING","HOST_TEXT_ONLY","HOST_FILE_CHANGED","ERR_ENCODING_INVALID_ENCODED_DATA"].includes(error.code)))return onRefusal();
      throw error;
    }
    if(!ready)return null;
    // Once a journal write starts, only reconciliation can settle the result.
    const {row,dir,record,bytes,prune}=ready;
    await atomicReplaceFile(record,bytes);
    for (const c of row.changes) {
      signal?.throwIfAborted();
      await binding.replace(c.path,decode(c.before),decode(c.after),c.stage,c.mode);
    }
    row.state="complete";
    await atomicReplaceFile(record,JSON.stringify(row));
    if(binding.targetKey)await durableUnlink(pointer(dir,workspaceId,row.id));
    for (const id of prune) await durableUnlink(join(dir,id+".json"));
    return row.id;
  }
  async function inspect(binding,id) {
    const dir=await folder(binding.workspaceId);
    const row=await load(dir,id);
    if(row.rootId!==binding.rootId)fail("UNBOUND");
    return {dir,row};
  }
  return Object.freeze({
    commit:(binding,changes,id,onRefusal)=>serial(()=>commit(binding,changes,null,id,onRefusal)),
    checkpoint:(binding,id)=>serial(async()=>{
      try{return (await inspect(binding,id)).row.state}
      catch(error){if(error.code==="ENOENT")return null;throw error}
    }),
    list:binding=>serial(async()=>{
      const dir=await folder(binding.workspaceId), items=[];
      for(const file of await readdir(dir)) {
        if(!file.endsWith(".json"))continue;
        const {id,at,state,changes,rootId,undoOf,skipped,conversationId}=await load(dir,file.slice(0,-5));
        if(rootId!==binding.rootId)continue;
        // A legacy or neighbouring seam's edit is not a file suggestion.
        const resumePath=state==="complete" && conversationId && conversationId===binding.conversationId
          ?changes.findLast(c=>c.after!==null)?.path:undefined;
        const deleted=changes.filter(c=>c.after===null).map(c=>c.path);
        items.push({id,at,state,undoOf,...(deleted.length?{deleted}:{}),...(resumePath?{resumePath}:{}),...(skipped?{skipped}:{}),paths:changes.map(c=>c.path)});
      }
      return items.sort((a,b)=>b.at-a.at);
    }),
    undo:(binding,id,paths)=>serial(async()=>{
      const {row}=await inspect(binding,id);
      if(row.state==="pending")fail("RECOVERY_REQUIRED");
      if(paths!==undefined && (!Array.isArray(paths) || !paths.length || new Set(paths).size!==paths.length))fail("PATH");
      const selected=row.changes.filter(c=>!paths || paths.includes(c.path));
      if(paths && selected.length!==paths.length)fail("PATH");
      return commit(binding,selected.map(c=>({path:c.path,expected:digest(decode(c.after)),content:decode(c.before),restoreMode:c.mode})),id);
    }),
    reconcile:(binding,id)=>serial(async()=>{
      const {row,dir}=await inspect(binding,id);
      if(row.state!=="pending")return;
      const written=[],skipped=[];
      for(const c of row.changes) {
        if(c.target && c.target!==await binding.targetKey?.(c.path))fail("UNBOUND");
        await binding.recover?.(c.path,decode(c.before),decode(c.after),c.stage);
        const after=decode(c.after);
        const matches=binding.matchesPublished?await binding.matchesPublished(c.path,after):same(after,await binding.read(c.path));
        if(matches)written.push(c);
        // A later IDE save is not our change to undo. Do not touch it or
        // strand unrelated files after the host has cleared its staging.
        else skipped.push(c.path);
      }
      const file=join(dir,row.id+".json");
      if(!written.length)await durableUnlink(file);
      else await atomicReplaceFile(file,JSON.stringify({...row,...(skipped.length?{state:"partial",skipped}:{state:"complete"}),changes:written}));
      if(row.changes.some(c=>c.target))await durableUnlink(pointer(dir,binding.workspaceId,row.id));
    }),
    quiesce:()=>tail
  });
}
