// Scratch for a single supervised effect. No source data or grants live here.
// A name is not ownership: keep a separate identity receipt outside /work.
import {restoreTraversal} from "../shims/stage-access.mjs";
import {basename,join} from "node:path";
import {lstat,mkdtemp,opendir,realpath,rm,rmdir,unlink,writeFile} from "node:fs/promises";
import {readCheckedFile} from "./checked-read.mjs";

const invalid=()=>{throw Error("MIRA_STAGE_CHANGED")};
const receipt=".owner";
async function identity(path){
  const info=await lstat(path,{bigint:true});
  if(!info.isDirectory() || info.uid!==BigInt(process.getuid()) || info.mode&0o077n ||
    await realpath(path)!==path)invalid();
  return [info.dev,info.ino,info.birthtimeNs].join(":");
}

async function dispose(root,expected){
  const path=root+receipt;
  const info=await lstat(path);
  if(!info.isFile() || info.uid!==process.getuid() || info.nlink!==1 || info.mode&0o077 || info.size>512)invalid();
  const proof=await readCheckedFile(path,info,"utf8");
  if(expected!==undefined && expected!==proof)invalid();
  const current=await identity(root).catch(err=>{if(err.code!=="ENOENT")throw err});
  if(current!==undefined){
    if(proof!==current)invalid();
    try{await rm(root,{recursive:true,force:false})}
    catch(error){
      if(error.code!=="EACCES" || !restoreTraversal || !basename(root).startsWith(".command-") ||
         await identity(root)!==proof)throw error;
      await restoreTraversal(root);
      if(await identity(root)!==proof)invalid();
      await rm(root,{recursive:true,force:false});
    }
  }
  await unlink(path);
}

export async function privateStage(dataRoot,kind){
  if(kind!=="pi-run" && kind!=="command")invalid();
  const root=await mkdtemp(join(dataRoot,"."+kind+"-"));
  let proof;
  try{
    proof=await identity(root);
    await writeFile(root+receipt,proof,{mode:0o600,flag:"wx",flush:true});
  }catch(error){
    await rmdir(root).catch(()=>{});
    throw error;
  }
  return {root,dispose:()=>dispose(root,proof)};
}

// Only the startup owner, after acquiring the exclusive application lease
// and checking containment, before any command or package can be launched.
export async function recoverPrivateStages(dataRoot,signal){
  for await(const entry of await opendir(dataRoot)){
    signal?.throwIfAborted();
    if(!entry.isFile() || !/^\.(command|pi-run)-[A-Za-z0-9]{6}\.owner$/.test(entry.name))continue;
    const root=join(dataRoot,entry.name.slice(0,-receipt.length));
    // An unknown, replaced or locked directory is not a startup failure.
    // Leave its receipt intact; never broaden removal to a prefix match.
    await dispose(root).catch(()=>{});
  }
}
