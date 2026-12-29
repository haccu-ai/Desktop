// O25. Discovery is metadata only. Never open the original Windows database.
import {homedir} from "node:os";
import {join,resolve,relative,isAbsolute} from "node:path";
import {lstat,realpath,copyFile,readFile,mkdir,readdir} from "node:fs/promises";
import {constants,createReadStream} from "node:fs";
import {createRequire} from "node:module";
export const database=path=>new (createRequire(import.meta.url)("node:sqlite").DatabaseSync)(path,{readOnly:true,allowExtension:false});

const fail=()=>{throw new Error("program.unreadable");};
const busy=()=>{throw new Error("program.busy");};
const tooLarge=()=>{throw new Error("reason.tooLarge");};
const exists=async path=>{try{return (await lstat(path)).isFile();}catch(e){if(e.code==="ENOENT"||e.code==="ENOTDIR") return false;throw e;}};
const home=ctx=>ctx.windowsHome||ctx.home||homedir();
const platform=ctx=>ctx.windowsHome?"windows":"linux";
function inside(root,path) {
  const sub=relative(root,path);
  if(sub===".."||sub.startsWith("../")||isAbsolute(sub)) fail();
  return path;
}
async function safe(root,path) {
  inside(root,path);
  if(await realpath(path)!==resolve(path)) fail();
  return path;
}
export async function discover(registry,ctx) {
  const apps=[];
  for(const {local,manifest} of registry.adapters) {
    if(!local) continue;
    const spec=local[platform(ctx)],root=join(home(ctx),spec.root);
    try {
      if(await exists(join(root,spec.database)) || (spec.config&&await exists(join(root,spec.config))))
        apps.push({id:manifest.id,label:manifest.label});
    } catch { /* A location we cannot inspect is not a discovery. */ }
  }
  return apps;
}
async function inventory(root,db,folders,limit,signal) {
  const rows=new Map();
  let room=limit;
  async function visit(name,tree=false) {
    signal.throwIfAborted();
    const path=join(root,name);
    let st;
    try {st=await lstat(path,{bigint:true});} catch(e){if(e.code==="ENOENT") return;throw e;}
    if(tree && st.isDirectory()) {
      for(const child of (await readdir(path)).sort()) await visit(join(name,child),true);
      return;
    }
    if(!st.isFile()||rows.size>=100000||(room-=Number(st.size))<0) fail();
    rows.set(name,[String(st.size),String(st.mtimeNs)]);
  }
  for(const suffix of ["","-wal","-shm"]) await visit(db+suffix);
  for(const folder of folders) await visit(folder,true);
  return rows;
}
export function checked(path,fn) {
  const db=database(path);
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
    if(db.prepare("PRAGMA integrity_check").get()?.integrity_check!=="ok") fail();
    return fn(db);
  } finally {db.close();}
}
export async function take(adapter,ctx,job,signal,{foldersOnly=false}={}) {
  const windows=Boolean(ctx.windowsHome),spec=adapter.local[platform(ctx)],base=home(ctx);
  const root=join(base,spec.root),dest=job.stagePath();
  const quiet=async(signal)=>{
    if(!windows) return;
    const processes=await ctx.listWindowsPrograms({signal,requiredNames:spec.processes});
    if(processes.some(name=>spec.processes.includes(name.toLowerCase().replace(/\.exe$/u,"")))) busy();
  };
  await quiet(signal);
  await mkdir(dest);
  const configStamp=async()=>windows && spec.config
    ? JSON.stringify([...(await inventory(root,spec.config,[],job.limits.elementBytes,signal))]) : null;
  const initialConfig=await configStamp();
  let dbPath=join(root,spec.database);
  try {
    if(spec.config && await exists(join(root,spec.config))) {
      const config=await safe(base,join(root,spec.config));
      if((await lstat(config)).size>job.limits.elementBytes) fail();
      const copy=join(dest,"config.json");
      await copyFile(config,copy,constants.COPYFILE_EXCL);
      const settings=JSON.parse(await readFile(copy,"utf8"));
      const custom=spec.resolve(settings);
      if(custom) {
        const path=windows?custom.replaceAll("\\","/").replace(/^([a-z]):\//iu,(_,d)=>"/mnt/"+d.toLowerCase()+"/"):custom;
        if(!isAbsolute(path)) fail();
        dbPath=inside(base,resolve(path,spec.name));
      }
    }
  } catch(e) {if(windows&&initialConfig!==await configStamp()) busy();throw e;}
  const rootDir=resolve(dbPath,".."),dbCopy=join(dest,spec.name);
  await safe(base,dbPath);
  const st=await lstat(dbPath);
  if(!st.isFile()||!st.size) fail();
  if(st.size>job.limits.databaseBytes) tooLarge();
  const dirs=foldersOnly||spec.selectedUploads?[]:spec.folders;
  const list=()=>inventory(rootDir,spec.name,dirs,spec.selectedUploads?job.limits.databaseBytes:job.limits.importBytes,signal);
  const before=await list();
  let error;
  try {
    if(!windows) {
      const db=database(dbPath);
      try {db.exec("PRAGMA trusted_schema=OFF");db.prepare("VACUUM INTO ?").run(dbCopy);}
      finally {db.close();}
    }
    for(const name of before.keys()) {
      signal.throwIfAborted();
      if(!windows && [spec.name,spec.name+"-wal",spec.name+"-shm"].includes(name)) continue;
      const file=join(dest,name);
      await mkdir(resolve(file,".."),{recursive:true});
      await copyFile(await safe(rootDir,join(rootDir,name)),file,constants.COPYFILE_EXCL);
    }
  } catch(e) {error=e;}
  if(windows) {
    await quiet(signal);
    if(initialConfig!==await configStamp()||JSON.stringify([...before])!==JSON.stringify([...await list()])) busy();
  }
  if(error) throw error;
  signal.throwIfAborted();
  // D11: first copy the database, then only the chosen account's bodies.
  // Recheck the Windows database and sidecars across the account choice too.
  async function uploads(items,signal) {
    const result=new Map();
    if(!items.length) return result;
    await quiet(signal);
    const check=async()=>{
      if(windows&&(initialConfig!==await configStamp()||JSON.stringify([...before])!==JSON.stringify([...await inventory(rootDir,spec.name,[],job.limits.databaseBytes,signal)]))) busy();
    };

    const stamps=new Map();
    let index=0;
    for(const {id,filename,relative} of items) {
      signal.throwIfAborted();
      const file=relative?inside(rootDir,join(rootDir,relative)):join(rootDir,"uploads",id+"_"+filename);
      try {
        const st=await lstat(file,{bigint:true});
        if(!st.isFile()) fail();
        stamps.set(file,[st.size,st.mtimeNs]);
        const size=Number(st.size);
        if(size>job.limits.elementBytes) {result.set(id,{reason:"reason.tooLarge"});continue;}
        if(!index) await check();
        index++;
        const body=createReadStream(await safe(rootDir,file),{end:size});
        const staged=await job.addFile(relative?"storage/"+relative:"upload",body,{signal});
        if(staged.size!==size) {await job.removeInput(staged);fail();}
        result.set(id,staged);
      } catch(e) {
        signal.throwIfAborted();
        if(e.message==="program.busy") throw e;
        if(e.code!=="ENOENT"||stamps.has(file)) result.set(id,{reason:e.reason??"reason.cantRead"});
      }
    }
    if(windows) {
      await quiet(signal);
      if(index) await check();
      for(const [file,[size,time]] of stamps) {
        const st=await lstat(file,{bigint:true}).catch(()=>null);
        if(st?.size!==size||st.mtimeNs!==time) busy();
      }
    }
    return result;
  }
  const files=signal=>inventory(rootDir,spec.name,spec.folders,Number.MAX_SAFE_INTEGER,signal);
  return {dir:dest,path:dbCopy,inventory:files,uploads,accounts:checked(dbCopy,db=>adapter.local.accounts(db))};
}
