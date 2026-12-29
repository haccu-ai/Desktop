// Admission only: inspect bytes, never import a module or run an installer.
// All supported app runtimes have a Linux guest or native /proc/self/fd.
import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {lstat,mkdir,open,opendir,realpath,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {readCheckedFile} from "../../lib/checked-read.mjs";

const invalid=()=>{throw Error("MIRA_PI_PACKAGE_INVALID")};
const unsafe=/[\p{Cc}\p{Cf}\ufffd]/u;
const flags=constants.O_NOFOLLOW|constants.O_DIRECTORY|constants.O_RDONLY;
const maxBytes=128*1024*1024;

// Resolve only relative files present in the captured tree. Passing a package
// directory to Pi would also expand out-of-tree paths named by its manifest.
function inventory(manifest,files){
  const {name,version,pi}=JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(manifest));
  if(typeof name!=="string" || name.length>214 || !/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name) ||
    typeof version!=="string" || !/^[0-9][a-zA-Z0-9.+-]{0,79}$/.test(version) ||
    (pi!==undefined && (!pi || typeof pi!=="object" || Array.isArray(pi))))invalid();
  function entries(key,pattern,defaults){
    const selectors=pi?.[key]===undefined?defaults:pi[key];
    if(!Array.isArray(selectors) || selectors.length>128)invalid();
    const paths=new Set();
    for(const selector of selectors){
      if(typeof selector!=="string" || selector.length>1024)invalid();
      const rel=selector.replace(/^\.\//,"").replace(/\/$/,"");
      if(rel.split("/").some(part=>!part || part==="." || part==="..") || /[\\:*?\[\]{}!]/.test(rel))invalid();
      const matches=files.has(rel)?[rel]:[...files].filter(file=>file.startsWith(rel+"/") &&
        pattern.test(file) && !file.split("/").includes("node_modules"));
      if(!matches.length)invalid();
      for(const match of matches){
        if(!pattern.test(match) || /[\\:*?\[\]{}!]/.test(match))invalid();
        paths.add(match);
      }
    }
    if(paths.size>256)invalid();
    return [...paths].sort();
  }
  const entry=["index.ts","index.js"].find(item=>files.has(item));
  const extensions=entries("extensions",/\.(?:ts|js|mjs|cjs)$/,pi===undefined && entry?[entry]:[]);
  const skills=entries("skills",/\.md$/,[]);
  const prompts=entries("prompts",/\.md$/,[]);
  if(!extensions.length && !skills.length && !prompts.length)invalid();
  return {name,version,extensions,skills,prompts};
}

export async function capturePackage(source,{destination,signal}={}){
  if(typeof source!=="string" || unsafe.test(source) || source==="/" || resolve(source)!==source ||
    await realpath(source)!==source || destination?.startsWith(source+"/"))invalid();
  const files=new Set(),hash=createHash("sha256");
  let total=0,count=0,manifest;
  async function walk(path,relative,depth){
    signal?.throwIfAborted();
    if(depth>32)invalid();
    const dir=await open(path,flags);
    try{
      const descriptor="/proc/self/fd/"+dir.fd;
      const canonical=join(source,relative);
      if(await realpath(descriptor)!==canonical)invalid();
      const initial=await dir.stat();
      const entries=[];
      for await(const item of await opendir(descriptor)){
        if(++count>12000 || unsafe.test(item.name))invalid();
        entries.push(item.name);
      }
      for(const name of entries.sort()){
        signal?.throwIfAborted();
        const child=join(descriptor,name),key=join(relative,name);
        const info=await lstat(child);
        hash.update(JSON.stringify([key,info.mode,info.isDirectory()?null:info.size]));
        if(info.isDirectory()){
          if(destination)await mkdir(join(destination,key),{mode:0o700});
          await walk(child,key,depth+1);
        }else{
          if(!info.isFile() || info.nlink!==1 || (total+=info.size)>maxBytes ||
             (key==="package.json" && info.size>262144))invalid();
          const data=await readCheckedFile(child,info,undefined,signal);
          hash.update(data);
          files.add(key);
          if(key==="package.json")manifest=data;
          if(destination)await writeFile(join(destination,key),data,{flag:"wx",mode:info.mode&0o111?0o700:0o600,signal});
        }
      }
      if((await dir.stat()).ctimeMs!==initial.ctimeMs || await realpath(descriptor)!==canonical)invalid();
    }finally{await dir.close()}
  }
  await walk(source,"",0);
  if(!manifest)invalid();
  return {...inventory(manifest,files),source,digest:hash.digest("hex")};
}

// Users often choose the containing folder after unpacking a download.
// Inspect only the selected folder and its immediate real subdirectories.
// Never ascend, traverse links or select among competing packages.
export async function findPackageFolder(path,signal){
  if(!path || path==="/" || await realpath(path)!==path)invalid();
  const dir=await open(path,flags);
  const file=async child=>{
    const info=await lstat(join(child,"package.json")).catch(e=>{if(e.code!=="ENOENT")throw e});
    if(info && !info.isFile())invalid();
    return Boolean(info);
  };
  try{
    const fd="/proc/self/fd/"+dir.fd;
    if(await realpath(fd)!==path)invalid();
    if(await file(fd))return path;
    let found,count=0;
    for await(const entry of await opendir(fd)){
      signal.throwIfAborted();
      if(++count>256)invalid();
      if(!entry.isDirectory() || entry.name.startsWith(".") || entry.name==="node_modules")continue;
      const child=await open(join(fd,entry.name),flags);
      try{
        if(await file("/proc/self/fd/"+child.fd)){
          if(found)invalid();
          found=join(path,entry.name);
        }
      }finally{await child.close()}
    }
    if(!found)invalid();
    return found;
  }finally{await dir.close()}
}
