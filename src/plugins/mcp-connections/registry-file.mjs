import {lstat} from "node:fs/promises";
import {join} from "node:path";
import {atomicReplaceFile,durableUnlink,syncDirectory} from "../../lib/atomic-file.mjs";
import {readCheckedFile} from "../../lib/checked-read.mjs";
import {privateFolder} from "./oauth.mjs";
import {endpoint} from "./connection.mjs";

const fail=()=>{throw Error("MIRA_MCP_CONFIG")};
const fields=["id","url","clientId","name","enabled"];
export function validate(rows){
  if(!Array.isArray(rows) || rows.length>32)fail();
  const ids=new Set(),urls=new Set();
  for(const row of rows){
    if(!row || Object.keys(row).some(key=>!fields.includes(key)) ||
       typeof row.id!=="string" || !/^p[a-f0-9]{16}$/.test(row.id) || ids.has(row.id) || typeof row.enabled!=="boolean" ||
       typeof row.name!=="string" || !row.name.trim() || row.name.length>80 ||
       /[\x00-\x1f]/.test(row.name) || row.url?.length>2048 ||
       endpoint(row)!==row.url || urls.has(row.url))fail();
    ids.add(row.id);urls.add(row.url);
  }
  return rows;
}

export function createRegistryFile(dataRoot){
  const file=join(dataRoot,"mcp-connections.json");
  const folder=join(dataRoot,"mcp-connections");
  const marker=id=>join(folder,id+".pending");
  async function load(){
    const info=await lstat(file).catch(error=>{if(error.code!=="ENOENT")throw error});
    if(!info)return {version:1,revision:0,servers:[]};
    if(info.size>262144 || info.nlink!==1 || info.uid!==process.getuid() || info.mode&0o077)fail();
    const saved=JSON.parse(await readCheckedFile(file,info,"utf8"));
    if(saved.version!==1 || !Number.isSafeInteger(saved.revision) || saved.revision<0)fail();
    const rows=validate(saved.servers);
    if(rows.length)await privateFolder(folder);
    const pending=await Promise.all(rows.map(row=>lstat(marker(row.id)).then(()=>true,
      error=>{if(error.code!=="ENOENT")throw error;return false})));
    return {version:1,revision:saved.revision,servers:rows.filter((_,i)=>!pending[i])};
  }
  async function write(saved,servers,signal){
    const next={version:1,revision:saved.revision+1,servers:validate(servers)};
    const bytes=JSON.stringify(next);
    if(Buffer.byteLength(bytes)>262144)fail();
    await atomicReplaceFile(file,bytes,{signal});
    return next;
  }
  // Keep a cancelled registration inert after restart even when the disk
  // refuses every rollback. The marker contains no credentials or endpoint.
  async function publish(saved,row,signal){
    const servers=validate([...saved.servers,row]);
    await privateFolder(folder);
    await syncDirectory(dataRoot);
    const path=marker(row.id);
    await atomicReplaceFile(path,"pending",{signal});
    let published;
    try{
      published=await write(saved,servers,signal);
      signal.throwIfAborted();
      // Removing the marker is the commit point. Never discard credentials
      // for a committed row if only the following directory sync failed.
      await durableUnlink(path,{signal}).catch(error=>{
        if(!error.durableUnlinkEffects?.unlinked)throw error;
      });
      return published;
    }catch(error){
      if(published || error.atomicFileEffects?.renamed ||
         error.cleanupFacts?.some(f=>f.kind==="destination-inspect")){
        const base=published??{revision:saved.revision+1};
        const restore=()=>write(base,saved.servers);
        // One retry of the same revision; never retry authentication.
        try{await restore().catch(restore)}
        catch{throw error} // Keep the marker until the row is gone.
      }
      await durableUnlink(path).catch(()=>{});
      throw error;
    }
  }
  return Object.freeze({load,write,publish});
}
