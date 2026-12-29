import {checkChallenge} from "./challenge.mjs";
// OAuth connections are not bundled tools. The stock browser still owns its
// ordinary servers; this owner is selected explicitly, never on a failed call.
import {randomBytes} from "node:crypto";
import {createRegistryFile,validate} from "./registry-file.mjs";
import {createConnection,endpoint} from "./connection.mjs";

export const descriptor=Object.freeze({
  plugin_id:"mcp-connections",plugin_contract_version:"1.0.0-phase4",
  product_contract_refs:["CodeSeam S15: one MCP page, explicit Pi sign-in"],
  provides_capabilities:["authenticated-mcp"],requires_capabilities:["user-approved endpoint","vendor-login"],
  required_pi_api:["@earendil-works/pi-mcp","@earendil-works/pi-mcp/oauth"],
  required_vendor_refs:["pi-mcp 1.11.0"],allowed_mira_shims:["S-UI-HOST/1"],
  owned_side_effect_families:["mcp-authorization","mcp-external-tools"],
  durable_state_owner:"connection registry and private Pi OAuth state",
  durable_namespaces:["mcp-connections.json","mcp-connections/"],
  instance_scope:"HYBRID",cardinality_key:"MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode:"approved connection identity and live discovery revision per turn",
  pi_providers_registered:[],pi_tools_registered:[],pi_hooks_registered:[],
  browser_surface_contributions:["MCP Servers"],
  startup:"lazy; never authorize or execute during discovery",
  failure_degraded_behavior:"no remote tools for unavailable connections",
  shutdown_cleanup:"abort pending sign-in and close transports",
  migration_version_law:"v1; no silent migrations from browser connections",
  security_trust_class:"third-party tools, never default trusted"
});
const fail=code=>{throw Error("MIRA_MCP_"+code)};
const prefix="mcp__";
export function createMcpConnections({dataRoot,openUrl,version}){
  const stopping=new AbortController(), checking=new Map();
  const signedOut=new Set();
  const storage=createRegistryFile(dataRoot), live=new Map();
  let config,closed=false,queue=Promise.resolve();
  const active=new Set();
  function exclusive(action){
    const pending=queue.then(async()=>{
      if(closed)fail("CLOSED");
      const saved=config??=await storage.load();
      if(closed)fail("CLOSED");
      return action(saved);
    });
    queue=pending.catch(()=>{});
    return pending;
  }
  function instance(row){
    if(!live.has(row.id))live.set(row.id,createConnection({...row,dataRoot,version}));
    return live.get(row.id);
  }
  function display({revision,servers}){
    return {revision,servers:servers.map(row=>({...row,state:live.get(row.id)?.snapshot().state??"idle"}))};
  }
  async function disconnect(row,logout){
    const connection=instance(row);
    live.delete(row.id);
    await connection.retire({logout});
  }
  async function write(saved,servers,retire,logout=false){
    const next=await storage.write(saved,servers);
    config=next;
    // Do not discard working credentials if the registry write failed.
    if(retire)await disconnect(retire,logout);
    return display(next);
  }
  function change(request){
    const {revision,kind,id,name,url,clientId}=request;
    return exclusive(async saved=>{
      if(revision!==saved.revision)fail("STALE");
      const rows=saved.servers, prior=rows.find(row=>row.id===id);
      if(kind!=="add" && !prior)fail("UNKNOWN");
      if(kind==="add" || kind==="edit"){
        const fresh={name,url,clientId,id:"p"+randomBytes(8).toString("hex"),enabled:true};
        fresh.url=endpoint(fresh);
        if(kind==="add")return write(saved,[...rows,fresh]);
        const replace=fresh.url!==prior.url || clientId!==prior.clientId;
        const changed=validate(rows.map(row=>row!==prior?row:replace?{...fresh,enabled:prior.enabled}:{...prior,name}));
        return write(saved,changed,replace?prior:null,true);
      }
      if(kind==="remove")return write(saved,rows.filter(row=>row!==prior),prior,true);
      if(kind==="logout"){
        signedOut.add(id);
        await disconnect(prior,true);
        return write(saved,rows);
      }
      if(kind!=="enable" && kind!=="disable")fail("INVALID");
      return write(saved,rows.map(row=>row===prior?{...prior,enabled:kind==="enable"}:row),kind==="disable"?prior:null);
    });
  }
  function connect(id,revision,login,signal){
    // Never hold the registry lock while waiting for a browser or server.
    return exclusive(saved=>{
      signal?.throwIfAborted();
      if(saved.revision!==revision)fail("STALE");
      const row=saved.servers.find(item=>item.id===id && item.enabled);
      if(!row)fail("UNKNOWN");
      signedOut.delete(id);
      const link=instance(row);
      const pending=login?link.login(openUrl,signal):link.connect(signal);
      active.add(pending);
      const done=()=>active.delete(pending);
      pending.then(done,done);
      return {pending};
    }).then(({pending})=>pending);
  }
  // Only a guarded tools/list can wake an enabled relay. No implicit login,
  // retries after sign-out, or second discovery for concurrent browser tabs.
  const waking=new Map();
  async function discover(id,signal){
    const row=config?.servers.find(item=>item.id===id);
    if(!row?.enabled || signedOut.has(id))return [];
    let pending=waking.get(id);
    // A dropped connection may be rediscovered on a later guarded list.
    // Never replay the call, sign in, or retry a stale schema.
    if(!pending && (!live.has(id) || live.get(id).snapshot().state==="offline")){
      pending=connect(id,config.revision,false).finally(()=>waking.delete(id));
      waking.set(id,pending);
    }
    await pending;
    signal?.throwIfAborted();
    return live.get(id)?.snapshot().definitions??[];
  }
  // Publish only after a successful explicit sign-in. A cancelled flow never
  // converts a working browser registration or leaves a duplicate on restart.
  const enrolling=new Set();
  function enrol({name,url,clientId,revision},signal){
    const joined=AbortSignal.any([stopping.signal,signal].filter(Boolean));
    return exclusive(saved=>{
      if(saved.revision!==revision)fail("STALE");
      const row={name,url,clientId,id:"p"+randomBytes(8).toString("hex"),enabled:true};
      row.url=endpoint(row);
      validate([...saved.servers,row]);
      if(enrolling.has(row.url))fail("UNAVAILABLE");
      joined.throwIfAborted();
      const connection=createConnection({...row,dataRoot,version});
      enrolling.add(row.url);
      const pending=(async()=>{
        try{
          if((await connection.connect(joined)).state!=="sign-in")fail("LOGIN");
          if((await connection.login(openUrl,joined)).state!=="ready")fail("LOGIN");
          return await exclusive(async current=>{
            joined.throwIfAborted();
            // Only append to the current list. An unrelated change during
            // login must not throw away the completed OAuth flow. write()
            // still checks the canonical URL, identity and limits.
            try{config=await storage.publish(current,row,joined)}
            catch(error){
              config=await storage.load().catch(()=>undefined);
              throw error;
            }
            live.set(row.id,connection);
            return {id:row.id,...display(config)};
          });
        }catch(error){
          await connection.retire({logout:true});
          throw error;
        }finally{enrolling.delete(row.url)}
      })();
      active.add(pending);
      const done=()=>active.delete(pending);
      pending.then(done,done);
      return {pending};
    }).then(({pending})=>pending);
  }
  function check(url,signal){
    const address=endpoint({id:"discovery",url});
    signal?.throwIfAborted();
    if(closed)fail("UNAVAILABLE");
    let probe=checking.get(address);
    if(!probe || probe.cancel.signal.aborted){
      if(!probe && checking.size>=4)fail("UNAVAILABLE");
      const cancel=new AbortController();
      const joined=AbortSignal.any([stopping.signal,AbortSignal.timeout(12000),cancel.signal]);
      const pending=checkChallenge(address,joined).finally(()=>{
        if(checking.get(address)?.pending===pending)checking.delete(address);
        active.delete(pending);
      });
      active.add(pending);
      probe={pending,cancel,waiters:0};
      checking.set(address,probe);
    }
    // A discarded card must not abort another card's discovery.
    probe.waiters++;
    return new Promise((resolve,reject)=>{
      const leave=()=>{
        reject(signal.reason);
        if(--probe.waiters===0)probe.cancel.abort(signal.reason);
      };
      signal?.addEventListener("abort",leave,{once:true});
      probe.pending.then(resolve,reject).finally(()=>signal?.removeEventListener("abort",leave));
    });
  }
  function bindings(){
    if(closed)return [];
    return [...live.values()].flatMap(connection=>{
      const {definitions,revision}=connection.snapshot();
      return definitions.map(definition=>Object.freeze({definition,
        execute:(args,signal)=>connection.call(revision,definition.name,args,signal)}));
    });
  }
  return Object.freeze({
    list:()=>exclusive(display),change,connect,bindings,discover,check,enrol,
    owns:id=>config?.servers.some(row=>row.id===id)??false,
    reserved:name=>name.startsWith(prefix) && /^mcp__p[a-f0-9]{16}__/.test(name),
    beginRetire(){
      closed=true;
      stopping.abort();
      for(const connection of live.values())void connection.retire().catch(()=>{});
    },
    async quiesce(){
      await queue;
      await Promise.allSettled([...active]);
      await Promise.all([...live.values()].map(connection=>connection.retire()));
      live.clear();
    }
  });
}
