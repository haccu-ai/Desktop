// Scoped to one live host effect. An approved location ID, not a browser
// pathname or an imported working directory, identifies the allowed root.
import {createHash,randomUUID} from "node:crypto";
import {fileAccessPolicy} from "./file-access.mjs";
import {listHost} from "./confined-io.mjs";
import {constants as fs} from "node:fs";
import {dirname, join, basename, posix} from "node:path";
import {open, realpath, lstat, link, unlink, rename, mkdir, rmdir} from "node:fs/promises";
import {resolveExistingTarget, resolveWriteTarget, markerAncestor, scopeForPath} from "./location-policy.mjs";
import {LOCATION_MARKER} from "./location-registry.mjs";

const deny = (code="HOST_SCOPE_DENIED") => { throw Object.assign(Error(code), {code,status:403}); };
const changed = () => deny("HOST_FILE_CHANGED");
const limit=4*1024*1024;
const same=(a,b)=>a.dev===b.dev && a.ino===b.ino;
const descriptor=handle=>"/proc/self/fd/"+handle.fd;
const stat=async path=>lstat(path,{bigint:true}).catch(error=>{
  if(error.code==="ENOENT")return null;
  throw error;
});

async function inspect(path,text=true) {
  const info=await stat(path);
  if(!info)return null;
  if(!info.isFile() || info.nlink!==1n || info.size>limit || (info.mode & 0o7000n))deny();
  const h=await open(path,fs.O_RDONLY|fs.O_NOFOLLOW|fs.O_NONBLOCK);
  try {
    const opened=await h.stat({bigint:true});
    if(!same(info,opened) || !opened.isFile() || opened.nlink!==1n || info.ctimeNs!==opened.ctimeNs)changed();
    const bytes=Buffer.alloc(Number(info.size));
    let offset=0;
    while(offset<bytes.length){
      const {bytesRead}=await h.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead)changed();
      offset+=bytesRead;
    }
    const end=await h.stat({bigint:true});
    if(end.ctimeNs!==opened.ctimeNs || end.size!==info.size)changed();
    if(bytes.includes(0))deny("HOST_TEXT_ONLY");
    if(text)new TextDecoder("utf8",{fatal:true}).decode(bytes);
    return {bytes,info};
  } finally {await h.close();}
}

// Only compare the public target. A later binary or linked file belongs
// to its editor. Private originals still require strict inspection.
async function matchesPublished(path,after){
  const info=await stat(path);
  if(!info)return after===null;
  if(!after || !info.isFile() || info.nlink!==1n || info.size!==BigInt(after.length) || (info.mode&0o7000n))return false;
  try{return Boolean((await inspect(path,false))?.bytes.equals(after));}
  catch(error){if(error.code==="HOST_TEXT_ONLY")return false;throw error}
}

// Persist an opaque binding, never the host pathname. The location UUID
// alone cannot distinguish a replacement directory after an app restart.
export function workspaceRootKey(id,identity){
  if(!identity?.mount)deny();
  return createHash("sha256").update(JSON.stringify([id,String(identity.dev),String(identity.ino),identity.mount])).digest("hex");
}

export async function workspaceFiles(policy,locationId,lease) {
  lease.assertCurrent();
  if(policy.fileScope || policy.mode!=="full")deny();
  const row=policy.registry.find(item=>item.id===locationId && item.included && item.status==="available");
  const root=row?.canonicalPath;
  if(!root || root==="/")deny();
  // Ordinary Shield file exclusions are an additional restriction, never
  // an alternative grant. Keep the selected root and registry checks too.
  const registered=policy;
  const {fileScope}=fileAccessPolicy(registered);
  policy=Object.freeze({...registered,fileScope:(path,identity)=>
    (path===root || path.startsWith(root+"/")) &&
    scopeForPath(registered,path).state==="included" && fileScope(path,identity)});
  const initial=await resolveExistingTarget(policy,root);
  if(root!==initial.canonicalPath || !initial.stat.isDirectory())deny();
  const rootId=workspaceRootKey(row.id,{dev:initial.stat.dev,ino:initial.stat.ino,mount:initial.scope.identity});
  lease.setScope?.({paths:[root],identities:[initial.scope.identity]});
  async function at(name,operation,recovery=false) {
    lease.assertCurrent();
    if(typeof name!=="string" || !name || posix.normalize(name)!==name ||
       /[\\:\x00-\x1f]/u.test(name) || name.split("/").some(part=>!part ||
       [".","..",".git",LOCATION_MARKER].includes(part.toLowerCase()))) deny();
    const target=join(root,name),parent=dirname(target);
    const dir=await resolveExistingTarget(policy,parent).catch(async error=>{
      // Distinguish an absent descendant from denied authority. Never
      // create directories or follow a dangling link during preflight.
      const probe=await resolveWriteTarget(policy,target).catch(()=>null);
      lease.assertCurrent();
      if(probe?.missingParents.length && probe.targetPath===target &&
          !(await stat(join(probe.canonicalPath,probe.missingParents[0]))))deny("HOST_PARENT_MISSING");
      throw error;
    });
    if(dir.canonicalPath!==parent || !dir.stat.isDirectory())deny();
    const h=await open(parent,fs.O_RDONLY|fs.O_DIRECTORY|fs.O_NOFOLLOW);
    try {
      const current=async()=>{
        if(!same(initial.stat,await lstat(root,{bigint:true})) || !same(dir.stat,await h.stat({bigint:true})) ||
          await realpath(descriptor(h))!==parent || scopeForPath(policy,target).state!=="included" ||
          await markerAncestor(policy,target))deny();
        lease.assertCurrent();
      };
      await current();
      const path=join(descriptor(h),basename(name));
      const old=recovery?null:await inspect(path);
      await current();
      return await operation({current,path,old,h});
    } finally {await h.close();}
  }
  function staging(h,stage) {
    if(!/^[0-9a-f-]{36}$/.test(stage))deny();
    return join(descriptor(h),".haccu-"+stage);
  }
  return Object.freeze({
    rootId,
    // The same path can be granted via different roots. The parent survives
    // a claim even when the original file has temporarily been moved.
    targetKey:name=>at(name,async({h})=>{
      const {dev,ino}=await h.stat({bigint:true});
      return createHash("sha256").update(dev+":"+ino+":"+basename(name)).digest("hex");
    },true),
    signal:lease.signal,
    async list(name=""){
      lease.assertCurrent();
      if(typeof name!=="string" || name.startsWith("/") || /[\\:\x00-\x1f]/.test(name) ||
         (name && name.split("/").some(part=>!part || [".","..",".git",LOCATION_MARKER].includes(part.toLowerCase()))))deny();
      const path=join(root,name);
      if(await realpath(path)!==path || !same(initial.stat,await lstat(root,{bigint:true})))deny();
      // Never infer entries by splitting presentation text: legal Linux
      // filenames can contain tabs and newlines. Filter before the row cap.
      const includeEntry=row=>(row.isFile()||row.isDirectory()) &&
        !/[\\:\x00-\x1f\uFFFD]/u.test(row.name) && !/^(?:\.git$|\.haccu-)/i.test(row.name) &&
        row.name.toLowerCase()!==LOCATION_MARKER;
      const result=await listHost({policy,path,lease,expectedPath:path,includeEntry});
      const text=result.entries.map(entry=>(entry.kind==="file"?"f":"d")+"\t"+entry.name).join("\n");
      return {...result,text:text||"Directory is empty."};
    },
    read:name=>at(name,({old})=>old?.bytes??null),
    snapshot:name=>at(name,({old})=>old?{bytes:old.bytes,mode:Number(old.info.mode & 0o777n)}:null),
    // Reconcile only a recorded transaction. Never sweep by directory prefix.
    matchesPublished:(name,after)=>at(name,async({current,path})=>{
      const matches=await matchesPublished(path,after);
      await current();
      return matches;
    },true),
    recover:(name,before,after,stage)=>at(name,async({current,path,h})=>{
      const area=staging(h,stage), prior=join(area,"original"), next=join(area,"replacement");
      const folder=await stat(area);
      if(!folder)return;
      if(!folder.isDirectory() || folder.uid!==BigInt(process.getuid()) || (folder.mode & 0o077n))deny();
      // Recovery itself can stop between linking the original and removing
      // its private name. Only remove that name when both inodes agree.
      const previous=await stat(prior), present=await stat(path);
      if(previous?.isFile() && previous.nlink===2n && present && same(previous,present)){
        await current();
        await unlink(prior);
      }
      const original=await inspect(prior);
      if(original && (!before || !original.bytes.equals(before)))changed();
      const published=await stat(path), replacement=await stat(next);
      await current();
      if(replacement) {
        if(!replacement.isFile() || !after)changed();
        if(replacement.nlink===2n && published && same(published,replacement)) {
          // Publication succeeded; dropping our temporary link preserves the user's copy.
          await unlink(next);
        } else {
          // A crash while writing can leave a short, unpublished prefix.
          // Never treat unrelated bytes or an additional link as ours.
          const candidate=await inspect(next,false);
          if(!candidate || candidate.info.uid!==BigInt(process.getuid()) ||
              !candidate.bytes.equals(after.subarray(0,candidate.bytes.length)))changed();
          await unlink(next);
        }
      }
      if(original) {
        if(!published)await link(prior,path);
        else if(!after || !(await matchesPublished(path,after))){
          // Another editor recreated the name during the claim. Never
          // replace it or unlink the only surviving original. Leave the
          // private original intact; the journal will skip this path.
          await h.sync();
          return;
        }
        await unlink(prior);
      }
      await rmdir(area);
      await h.sync();
    },true),
    replace:(name,before,after,stage=randomUUID(),mode)=>at(name,async({current,path,old,h})=>{
      if(before===null ? old : !old?.bytes.equals(before))changed();
      if(mode!==undefined){
        if(!Number.isInteger(mode) || mode<0 || mode>0o777 || Boolean(before)===Boolean(after))deny();
        if(old && Number(old.info.mode & 0o777n)!==mode)changed();
      }
      if(after!==null){
        if(!Buffer.isBuffer(after)||after.length>limit||after.includes(0))deny("HOST_TEXT_ONLY");
        new TextDecoder("utf8",{fatal:true}).decode(after);
      }
      if(!old && !after)return;
      const area=staging(h,stage);
      await mkdir(area,{mode:0o700});
      const prior=join(area,"original"),next=join(area,"replacement");
      let moved=false,staged=false,published=false;
      try {
        if(after){
          const out=await open(next,"wx",0o600);
          staged=true;
          try {
            await out.writeFile(after);
            if(old)await out.chmod(Number(old.info.mode & 0o777n));
            else if(mode!==undefined)await out.chmod(mode);
            await out.sync();
          } finally {await out.close();}
        }
        await current();
        // Never rename OVER a user's path. Claim the original first, then
        // verify the actual bytes moved. Publication refuses a concurrent save.
        if(old){
          // A filesystem without hard links cannot safely roll a claim back.
          // Probe before moving anything. Recovery already reconciles this pair.
          try {await link(path,prior);}
          catch(error){
            if(["EPERM","EACCES","ENOTSUP","EOPNOTSUPP","ENOSYS","EMLINK"].includes(error.code))
              deny("HOST_HARDLINK_UNSUPPORTED");
            throw error;
          }
          await unlink(prior);
          await current();
          await rename(path,prior);
          moved=true;
          const claimed=await inspect(prior);
          if(!claimed || !same(old.info,claimed.info) || old.info.mode!==claimed.info.mode || !claimed.bytes.equals(before))changed();
        }
        await current();
        if(after){await link(next,path);published=true;}
        await h.sync();
        if(moved){await unlink(prior);moved=false;}
      } catch(err) {
        if(moved && !published){
          // If another editor already recreated the name, leave both intact.
          try {await link(prior,path);await unlink(prior);}
          catch {deny("HOST_RECOVERY_REQUIRED");}
        }
        throw err;
      } finally {
        if(staged)await unlink(next);
        if(!moved || !(await stat(prior)))await rmdir(area);
      }
    })
  });
}
