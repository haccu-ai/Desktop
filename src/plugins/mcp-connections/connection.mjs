import {relayToolName} from "../../lib/relay-tool-name.mjs";
import {McpClient,StreamableHttpTransport,McpAuthRequiredError} from "@earendil-works/pi-mcp";
import {createMcpAuthProvider,McpOAuthAuthorizationRequiredError} from "@earendil-works/pi-mcp/oauth";
import {randomUUID} from "node:crypto";
import {credentialStore,secureAddress,signIn} from "./oauth.mjs";

const fail=code=>{throw Error("MIRA_MCP_"+code)};
const requiresLogin=error=>error instanceof McpOAuthAuthorizationRequiredError || error instanceof McpAuthRequiredError;

// Private owner API, never exposed as a raw browser RPC. One approved endpoint
// per connection. The containing registry owns identity and user approval.
export function endpoint({id,url,clientId}) {
  if(!/^[a-z][a-z0-9_]{0,31}$/.test(id) || id.includes("__") || typeof url!=="string" || /[?#]/.test(url))
    fail("ADDRESS");
  if(clientId!==undefined && (typeof clientId!=="string" || !/^[!-~]{1,256}$/.test(clientId)))fail("ADDRESS");
  return secureAddress(url).href;
}

export function createConnection({dataRoot,id,url,clientId,version}) {
  const serverUrl=endpoint({id,url,clientId});
  const store=credentialStore(dataRoot,id,serverUrl,clientId);
  const identity={serverUrl,store,clientName:"HACCU"};
  const settings=clientId?{clientId}:{};
  const lifetime=new AbortController();
  const original=new Map();
  let current,challenge,pending,retired,loggedOut,refresh,inFlight,revision=randomUUID(),state="idle",definitions=[];
  function snapshot(){
    return structuredClone({id,state,revision,definitions});
  }
  function invalidate(next){
    revision=randomUUID();
    definitions=[];
    original.clear();
    state=next;
  }
  async function drop(){
    const prior=current;
    current=null;
    try{await prior?.close()}finally{await refresh?.();refresh=undefined}
  }
  function single(action,signal){
    if(lifetime.signal.aborted || pending)fail("UNAVAILABLE");
    const joined=signal?AbortSignal.any([signal,lifetime.signal]):lifetime.signal;
    joined.throwIfAborted();
    const operation=Promise.resolve().then(()=>action(joined)).finally(()=>{pending=null});
    pending=operation;
    return operation;
  }
  async function discover(signal){
    invalidate("connecting");
    challenge=undefined;
    try{await drop();signal.throwIfAborted()}catch(error){invalidate("offline");throw error}
    const client=new McpClient({name:"HACCU",version,connectTimeoutMs:10000,requestTimeoutMs:30000});
    const auth=createMcpAuthProvider({...identity,settings:()=>settings,onChallenge:value=>{challenge=value}});
    current=client;
    refresh=auth.settled;
    const stale=()=>{
      if(current!==client)return;
      invalidate("stale");
      inFlight?.abort();
    };
    client.onNotification("notifications/tools/list_changed",stale);
    client.onClose(stale);
    const stop=()=>{void client.close().catch(()=>{})};
    signal.addEventListener("abort",stop,{once:true});
    try{
      // pi-mcp may refresh and retry discovery. Never replay an effectful
      // tools/call after an HTTP challenge, even if refresh was successful.
      const authProvider={token:auth.token,async onUnauthorized(context){
        const discovering=state==="connecting";
        await auth.onUnauthorized(context);
        if(!discovering)fail("RECONNECT");
      }};
      await client.connect(new StreamableHttpTransport({url:serverUrl,authProvider,openGetStream:false,maxMessageBytes:4*1024*1024,
        fetch:(target,init)=>fetch(target,{...init,redirect:"error"})}));
      const tools=await client.listTools({signal});
      signal.throwIfAborted();
      if(state!=="connecting" || tools.length>256)fail("INVENTORY");
      const seen=new Set();
      definitions=tools.map(({name,description,inputSchema})=>{
        if(typeof name!=="string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(name) || seen.has(name) ||
          inputSchema?.type!=="object" || (description!=null && typeof description!=="string")) fail("INVENTORY");
        seen.add(name);
        const key=relayToolName(id,name,description,inputSchema);
        if(original.has(key))fail("INVENTORY");
        original.set(key,name);
        return {name:key,description:description??name,parameters:inputSchema};
      });
      state="ready";
      challenge=undefined;
    }catch(error){
      try{await drop()}finally{invalidate(requiresLogin(error)?"sign-in":"offline")}
      signal.throwIfAborted();
    }finally{signal.removeEventListener("abort",stop)}
    return snapshot();
  }
  return Object.freeze({
    snapshot,
    connect:signal=>single(discover,signal),
    login:(openUrl,signal)=>single(async joined=>{
      if(state!=="sign-in" || typeof openUrl!=="function")fail("LOGIN");
      try{
        await signIn({...identity,settings,challenge},openUrl,AbortSignal.any([joined,AbortSignal.timeout(300000)]));
      }catch{joined.throwIfAborted();fail("LOGIN")}
      return discover(joined);
    },signal),
    call:(expected,name,args,signal)=>single(async joined=>{
      joined.throwIfAborted();
      if(state!=="ready" || expected!==revision || !definitions.some(row=>row.name===name))fail("STALE");
      inFlight=new AbortController();
      try{
        const signal=AbortSignal.any([joined,inFlight.signal]);
        const result=await current.callTool(original.get(name),args,{signal});
        signal.throwIfAborted();
        return result;
      }catch(error){
        try{await drop()}finally{invalidate(requiresLogin(error)?"sign-in":"offline")}
        joined.throwIfAborted();
        fail("CALL");
      }finally{inFlight=undefined}
    },signal),
    retire({logout=false}={}){
      retired??=(async()=>{
        lifetime.abort();
        await pending?.catch(()=>{});
        await drop();
        invalidate("retired");
      })();
      if(logout)loggedOut??=retired.then(()=>store.clear());
      return loggedOut??retired;
    }
  });
}
