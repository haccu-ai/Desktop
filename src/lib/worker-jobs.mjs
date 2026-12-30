// A restart cannot resume an in-memory child. Keep a small tombstone even
// for completed requests; never resubmit or store the source or answer here.
import {join} from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {lstat,mkdir} from "node:fs/promises";
import {atomicReplaceFile} from "./atomic-file.mjs";
import {readCheckedFile} from "./checked-read.mjs";

const key=id=>createHash("sha256").update(id).digest("hex");
const fail=()=>{throw Error("MIRA_WORKER_STATE")};
const valid=s=>typeof s==="string" && !!s.trim() && s.length<=512;
export function createJobLog(dataRoot) {
  const live=new Set();
  async function fileFor(id) {
    if(!valid(id))fail();
    let dir=dataRoot;
    for(const part of ["codeseam","jobs"]){
      dir=join(dir,part);
      await mkdir(dir,{mode:0o700}).catch(e=>{if(e.code!=="EEXIST")throw e});
      const info=await lstat(dir);
      if(!info.isDirectory() || info.uid!==process.getuid() || (info.mode&0o077))fail();
    }
    return join(dir,key(id)+".json");
  }
  async function load(path){
    const info=await lstat(path).catch(e=>{if(e.code!=="ENOENT")throw e;return null});
    if(!info)return null;
    if(!info.isFile() || info.nlink!==1 || info.size>32768 || (info.mode&0o077) || info.uid!==process.getuid())fail();
    return JSON.parse(await readCheckedFile(path,info,"utf8"));
  }
  async function read(id){
    const row=await load(await fileFor(id));
    if(!row)return null;
    if(row.jobId!==id || row.version!==1 || !["running","complete","failed","cancelled"].includes(row.status))fail();
    if(row.status==="running" && !live.has(id))row.status="interrupted";
    return row;
  }
  async function record({parent,jobId,identity,revision,role,purpose,input,maxTokens,timeout,scope,testedDigest,apply},signal,execute){
    if(![parent,jobId,identity,revision].every(valid) || !["worker","reviewer","command"].includes(role))fail();
    if(live.has(jobId))throw Error("MIRA_WORKER_DUPLICATE");
    live.add(jobId);
    try{
      if(await read(jobId))throw Error("MIRA_WORKER_DUPLICATE");
      const path=await fileFor(jobId);
      const row={version:1,parent,jobId,identity,revision,role,purposeDigest:key(purpose),input,
        tools:[],paths:[],maxTokens,timeout,started:Date.now(),status:"running"};
      if(role==="command")Object.assign(row,{scope,testedDigest});
      // A command can reach the journal before its final job receipt is durable.
      // A reservation does not prove publication; pending journals need reconciliation.
      if(role==="command" && apply)row.reservedCheckpoint=randomUUID();
      await atomicReplaceFile(path,JSON.stringify(row));
      try{
        signal.throwIfAborted();
        const result=role==="command"?await execute(row.reservedCheckpoint):await execute();
        signal.throwIfAborted();
        if(role==="command"){
          row.outputDigest=key(JSON.stringify([result.result.stdout,result.result.stderr]));
          row.changedDigest=key(JSON.stringify(result.paths));
          row.changedCount=result.paths.length;
          row.commandExitCode=result.result.commandExitCode;
          row.checkpoint=result.id;
          if(result.publicationRejected)row.publicationRejected=true;
          delete row.reservedCheckpoint;
          row.status=result.result.outcome==="completed"?"complete":"failed";
          if(result.stale)row.stale=true;
        }else{
          row.outputDigest=key(result.answer);
          row.status="complete";
        }
        return result;
      }catch(error){
        row.status=signal.aborted?"cancelled":"failed";
        // Persist only Pi's normalised stop category and measured count, never
        // arbitrary provider diagnostics, tool arguments or partial answers.
        if(role!=="command" && error?.message==="MIRA_WORKER_INCOMPLETE"){
          if(["pending","stop","length","toolUse","error","aborted","deferred"].includes(error.stopReason))
            row.stopReason=error.stopReason;
          if(Number.isSafeInteger(error.outputTokens)&&error.outputTokens>=0)row.outputTokens=error.outputTokens;
        }
        throw error;
      }finally{
        row.finished=Date.now();
        await atomicReplaceFile(path,JSON.stringify(row));
      }
    }finally{live.delete(jobId);}
  }
  // One active local delegation. Derived statistics must never veto a job,
  // replay an inference, or disclose another thread's text or identifiers.
  async function totals(identity,role,metrics) {
    if(!["worker","reviewer"].includes(role))fail();
    const path=(await fileFor(identity)).replace(/\.json$/, "."+role+".stats");
    const fields=["complete","failed","cancelled","completedMs"];
    const tokens=["input","output","reasoning","cacheRead","cacheWrite"];
    const stored=await load(path);
    const counts=Object.fromEntries(fields.map(k=>[k,stored?.[k]??0]));
    for(const k of tokens) if(stored?.[k]!==undefined)counts[k]=stored[k];
    if(Object.values(counts).some(n=>!Number.isSafeInteger(n)||n<0))fail();
    if(metrics){
      for(const k of ["complete","failed","cancelled"]) counts[k]+=metrics[k]??0;
      if(metrics.complete)counts.completedMs+=metrics.elapsedMs;
      for(const k of tokens)if(metrics[k]!==undefined)counts[k]=(counts[k]??0)+metrics[k];
      await atomicReplaceFile(path,JSON.stringify(counts));
    }
    return counts;
  }
  return Object.freeze({read,record,totals});
}
