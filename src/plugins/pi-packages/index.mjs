import {privateStage} from "../../lib/private-stage.mjs";
export {createPackageActivation} from "./activation.mjs";
// First-party admission policy. Pi remains the only extension loader. Nothing
// on disk (including an existing approval) is a request to execute at startup.
import {randomUUID} from "node:crypto";
import {lstat,mkdir,realpath} from "node:fs/promises";
import {join} from "node:path";
import {readCheckedFile} from "../../lib/checked-read.mjs";
import {atomicReplaceFile} from "../../lib/atomic-file.mjs";
import {capturePackage} from "./package-tree.mjs";

export const descriptor=Object.freeze({
  plugin_id:"pi-packages",plugin_contract_version:"1.0.0-phase4",
  product_contract_refs:["CodeSeam: explicit community package approval"],
  provides_capabilities:["approved-pi-package"],requires_capabilities:["native folder selection","supervised process"],
  required_pi_api:["createAgentSessionServices"],required_vendor_refs:["Pi1.11.0"],
  allowed_mira_shims:["S-UI-HOST/1","S-APP-PROCESS/1"],
  owned_side_effect_families:["package approval","private package snapshot"],
  durable_state_owner:"exact source and content approvals",durable_namespaces:["pi-package-approvals.json"],
  instance_scope:"SINGLETON",cardinality_key:"MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode:"separate extension host with an approved snapshot only",
  pi_providers_registered:[],pi_tools_registered:[],pi_hooks_registered:[],
  browser_surface_contributions:["Settings"],
  startup:"inactive; no global or project discovery",shutdown_cleanup:"stop hosts then remove staged packages",
  failure_degraded_behavior:"core sessions remain independent",
  migration_version_law:"v1; no approvals from imports or backups",
  security_trust_class:"explicit full user trust; not a sandbox"
});

const fail=code=>{throw Error("MIRA_PI_PACKAGE_"+code)};
const identity=({name,version,source,digest})=>({name,version,source,digest});
const same=(a,b)=>a.source===b.source && a.name===b.name && a.version===b.version && a.digest===b.digest;
const overlaps=(a,b)=>a===b || a.startsWith(b+"/") || b.startsWith(a+"/");

export function createPackageAdmission({dataRoot,controlRoots=[],repoRoot,runHost}){
  const file=join(dataRoot,"pi-package-approvals.json");
  const proposals=new Map(),active=new Map(),stop=new AbortController();
  let tail=Promise.resolve(),debt;
  function exclusive(operation){
    const job=tail.then(async()=>{
      stop.signal.throwIfAborted();
      const info=await lstat(file).catch(error=>{if(error.code!=="ENOENT")throw error});
      if(!info)return operation([]);
      if(info.nlink!==1 || info.mode&0o077 || info.uid!==process.getuid() || info.size>262144)fail("STATE");
      const {version,approved}=JSON.parse(await readCheckedFile(file,info,"utf8",stop.signal));
      if(version!==1 || !Array.isArray(approved) || approved.length>64 ||
        approved.some(row=>!row || typeof row.source!=="string" || typeof row.name!=="string" ||
          typeof row.version!=="string" || !/^[a-f0-9]{64}$/.test(row.digest)))fail("STATE");
      return operation(approved.map(identity));
    });
    tail=job.catch(()=>{});
    return job;
  }
  async function write(approved){
    const bytes=JSON.stringify({version:1,approved});
    if(approved.length>64 || Buffer.byteLength(bytes)>262144)fail("LIMIT");
    await atomicReplaceFile(file,bytes,{signal:stop.signal});
  }
  async function capture(source,destination,signal){
    if(typeof source!=="string" || [dataRoot,repoRoot,...controlRoots].some(path=>path && overlaps(source,path)))
      fail("PROTECTED");
    for(const root of new Set([dataRoot,repoRoot,...controlRoots].filter(Boolean))){
      if(overlaps(source,await realpath(root)))fail("PROTECTED");
    }
    return capturePackage(source,{destination,signal});
  }
  function inspectSelected(source,signal){
    return exclusive(async rows=>{
      const joined=AbortSignal.any([stop.signal,signal].filter(Boolean));
      const row=identity(await capture(source,undefined,joined));
      joined.throwIfAborted();
      const token=randomUUID();
      if(proposals.size>=8)proposals.delete(proposals.keys().next().value);
      proposals.set(token,row);
      return {...row,token,approved:rows.some(other=>same(other,row))};
    });
  }
  function approve(token){
    return exclusive(async rows=>{
      const row=proposals.get(token);
      proposals.delete(token);
      if(!row || !same(row,await capture(row.source,undefined,stop.signal)))fail("CHANGED");
      await write([...rows.filter(other=>other.source!==row.source),row]);
      const old=active.get(row.source);
      if(old && old.digest!==row.digest){
        old.controller.abort();
        await old.done.catch(()=>{});
      }
      for(const [key,item] of proposals)if(item.source===row.source)proposals.delete(key);
      return {...row};
    });
  }
  function revoke(source){
    return exclusive(async rows=>{
      await write(rows.filter(row=>row.source!==source));
      for(const [key,item] of proposals)if(item.source===source)proposals.delete(key);
      active.get(source)?.controller.abort();
      return {done:active.get(source)?.done};
    }).then(({done})=>done?.catch(()=>{}));
  }
  // Never execute a path supplied by a browser. A trusted selection is
  // re-read on every start, and only the verified private copy goes to Pi.
  function useApproved({source,digest},run,signal){
    return exclusive(rows=>{
      if(debt)throw debt;
      const row=rows.find(item=>item.source===source && item.digest===digest);
      if(!row)fail("UNAPPROVED");
      if(active.has(source))fail("ACTIVE");
      const controller=new AbortController();
      const joined=AbortSignal.any([stop.signal,controller.signal,signal].filter(Boolean));
      const done=(async()=>{
        joined.throwIfAborted();
        const {root,dispose}=await privateStage(dataRoot,"pi-run");
        try{
          const destination=join(root,"package");
          await mkdir(destination,{mode:0o700});
          const snapshot=await capture(source,destination,joined);
          if(!same(row,snapshot))fail("CHANGED");
          joined.throwIfAborted();
          return await run({root,destination,snapshot,signal:joined});
        }catch(error){
          if(error?.message==="MIRA_PI_PACKAGE_CLEANUP_DEBT")debt??=error;
          throw error;
        }finally{
          try{await dispose()}catch(error){debt??=error;throw error}
        }
      })().finally(()=>active.delete(source));
      active.set(source,{controller,digest,done});
      return {done};
    }).then(({done})=>done);
  }
  function execute(row,request,signal){
    if(typeof runHost!=="function")fail("HOST");
    return useApproved(row,job=>runHost(job,request),signal);
  }
  return Object.freeze({
    execute,inspectSelected,approve,revoke,useApproved,list:()=>exclusive(rows=>rows),
    beginRetire(){stop.abort();proposals.clear()},
    async quiesce(){stop.abort();proposals.clear();await tail;await Promise.allSettled([...active.values()].map(item=>item.done));if(debt)throw debt}
  });
}
