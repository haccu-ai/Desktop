import {randomBytes} from "node:crypto";
import {lstat,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {readCheckedFile} from "../lib/checked-read.mjs";
import {startPackageHost} from "./auxiliary-supervisor.mjs";

const fail=code=>{throw Error("MIRA_PI_PACKAGE_"+code)};

export function runApprovedPackage(app,job,request){
  if(app.phase!=="ACTIVE" || app.stopping || !app.acquired || !app.lease || !app.auxiliaryAdapter)
    fail("UNAVAILABLE");
  const signal=AbortSignal.any([job.signal,app.signalController.signal]);
  return runPackageHost(app.auxiliaryAdapter,{...job,signal},request);
}

// The parent never imports package code, parses plugin stdout or exposes a
// generic spawn interface. Failure to prove settlement retains the marker.
export async function runPackageHost(adapter,{root,snapshot,signal},request,{timeout=30000}={}){
  const {markerOps,supervisorExecutable}=adapter;
  const {extensions,skills,prompts}=snapshot;
  const input=JSON.stringify({extensions,skills,prompts,request});
  if(Buffer.byteLength(input)>524288)fail("LIMIT");
  await writeFile(join(root,"input.json"),input,{mode:0o600,flag:"wx",signal});
  const joined=AbortSignal.any([signal,AbortSignal.timeout(timeout)]);
  joined.throwIfAborted();
  const marker=await markerOps.create({nonce:randomBytes(32).toString("hex")});
  let record;
  try{
    joined.throwIfAborted();
    record=startPackageHost({supervisorExecutable,marker,root});
  }catch(e){
    await markerOps.removeAfterSettled(marker);
    throw e;
  }
  const stop=()=>record.sendStop();
  joined.addEventListener("abort",stop,{once:true});
  if(joined.aborted)stop();
  const [close,protocol]=await Promise.allSettled([record.waitClose(),record.protocol]);
  joined.removeEventListener("abort",stop);
  if(close.status!=="fulfilled" || close.value.code!==0 || close.value.signal!==null ||
     protocol.status!=="fulfilled")fail("CLEANUP_DEBT");
  await markerOps.removeAfterSettled(marker);
  joined.throwIfAborted();
  if(protocol.value.exitCode!==0 || protocol.value.stopped)fail("HOST");
  const output=join(root,"reply.json"),info=await lstat(output);
  if(info.nlink!==1 || info.size>1048576 || info.uid!==process.getuid() || info.mode&0o077)fail("OUTPUT");
  return JSON.parse(await readCheckedFile(output,info,"utf8",signal));
}
