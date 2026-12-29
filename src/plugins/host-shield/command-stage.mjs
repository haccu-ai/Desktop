import {privateStage} from "../../lib/private-stage.mjs";
// The only files exposed writable to a coding command are disposable copies.
// This module owns staging. Only the existing S-APP runner launches a process.
import {join,dirname,posix} from "node:path";
import {mkdir,writeFile,opendir,lstat,open,realpath} from "node:fs/promises";
import {constants} from "node:fs";
import {createHash} from "node:crypto";
import {LOCATION_MARKER} from "./location-registry.mjs";
const fail=()=>{throw Object.assign(Error("HOST_STAGE_INVALID"),{code:"HOST_STAGE_INVALID"})};
const digest=bytes=>bytes===null?null:createHash("sha256").update(bytes).digest("hex");
const limit=16*1024*1024;
const active=new WeakMap();
export async function verifyStage(ticket, settled=false) {
  const stage=active.get(ticket);
  if(!stage)fail();
  const current=await lstat(stage.root,{bigint:true});
  if(!current.isDirectory() || current.ino!==stage.info.ino || current.dev!==stage.info.dev ||
    current.uid!==BigInt(process.getuid()) || (!settled && (current.mode&0o077n)) || await realpath(stage.root)!==stage.root)fail();
  return {canonicalPath:stage.root,stat:current};
}
function valid(name){
  if(typeof name!=="string" || !name || name.length>4096 || name!==posix.normalize(name) ||
    /[\\:\x00-\x1f]/.test(name) || name.split("/").length>32 ||
    name.split("/").some(s=>!s || [".","..",".git",LOCATION_MARKER].includes(s.toLowerCase()) || s.startsWith(".haccu-")))fail();
}
async function outputs(root,lease){
  const result=new Map();
  let count=0,total=0;
  async function walk(prefix){
    const dir=await opendir(join(root,prefix));
    for await(const item of dir){
      lease.assertCurrent();
      // A lossy directory entry cannot safely identify a publication target.
      if(item.name.includes("\uFFFD"))fail();
      const name=prefix+item.name;
      valid(name);
      if(++count>512)fail();
      if(item.isDirectory()){await walk(name+"/");continue;}
      if(result.size>=128 || !item.isFile())fail();
      const path=join(root,name);
      // Pin the file before measuring it. Check the name still identifies the
      // same single-link output after the bounded read, before publication.
      const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try{
        const info=await fd.stat();
        if(!info.isFile() || info.nlink!==1 || info.size>4*1024*1024 || (total+=info.size)>limit ||
          await realpath("/proc/self/fd/"+fd.fd)!==path)fail();
        const bytes=Buffer.alloc(info.size);
        if((await fd.read(bytes)).bytesRead!==bytes.length || bytes.includes(0))fail();
        const current=await lstat(path);
        if(!current.isFile() || current.nlink!==1 || current.ino!==info.ino || current.dev!==info.dev ||
          current.size!==info.size || current.ctimeMs!==info.ctimeMs || current.mtimeMs!==info.mtimeMs)fail();
        try{new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{fail();}
        result.set(name,bytes);
      }finally{await fd.close();}
    }
  }
  await walk("");
  return result;
}

export async function stageCommand({dataRoot,files,inputs,apply,lease,execute}){
  if(!Array.isArray(inputs)||!inputs.length||inputs.length>128)fail();
  const original=new Map();
  let total=0;
  // /work may be chmod'ed by the command. Never expose the receipt-bound parent.
  const stage=await privateStage(dataRoot,"command");
  const root=join(stage.root,"work");
  const ticket=Object.freeze({});

  let released;
  const cleanup=async()=>{
    active.delete(ticket);
    await stage.dispose();
  };
  try{
    await mkdir(root,{mode:0o700});
    active.set(ticket,{root,info:await lstat(root,{bigint:true})});
    for(const {path,expected} of inputs){
      valid(path);
      if(original.has(path))fail();
      const {bytes,mode}=await files.snapshot(path)??{};
      if(!bytes || (total+=bytes.length)>limit || digest(bytes)!==expected)fail();
      const destination=join(root,path);
      await mkdir(dirname(destination),{mode:0o700,recursive:true});
      await writeFile(destination,bytes,{flag:"wx",mode:(mode&0o100)?0o700:0o600});
      original.set(path,expected);
    }
    lease.assertCurrent();
    const result=await execute(ticket,promise=>{released=promise});
    if(!result.effectSettled)throw Error("HOST_COMMAND_CLEANUP_DEBT");
    released=null;
    await verifyStage(ticket,true);
    lease.assertCurrent();
    // A check can generate arbitrary build products. Only publication needs a text diff.
    if(!apply || result.outcome!=="completed" || result.commandExitCode!==0)return {result,changes:[]};
    let after;
    try{after=await outputs(root,lease);}
    catch(error){
      if(error?.code!=="HOST_STAGE_INVALID" && !["EACCES","EPERM","ENAMETOOLONG","ENOENT"].includes(error?.code))throw error;
      lease.assertCurrent();
      return {result,changes:[],publicationRejected:true};
    }
    const changes=[];
    for(const path of new Set([...original.keys(),...after.keys()])){
      const expected=original.get(path)??null, content=after.get(path)??null;
      if(expected!==digest(content))changes.push({path,expected,content});
    }
    return {result,changes};
  }finally{
    // An early debt receipt is not proof that descendants exited. In that
    // case the runner still owns the lease; drain only after physical release.
    if(released)lease.trackCleanup(released.then(cleanup));
    else await cleanup();
  }
}

export function stagedArguments(command){
  return ["--die-with-parent","--new-session","--unshare-all","--clearenv",
    "--setenv","PATH","/usr/bin:/bin","--setenv","LANG","C.UTF-8",
    "--setenv","HOME","/tmp","--setenv","TMPDIR","/tmp",
    "--ro-bind","/usr","/usr","--symlink","usr/bin","/bin","--symlink","usr/lib","/lib",
    "--symlink","usr/lib64","/lib64","--proc","/proc","--dev","/dev",
    "--size","67108864","--tmpfs","/tmp","--bind-fd","3","/work","--chdir","/work",
    "--","/bin/sh","-lc",command];
}
