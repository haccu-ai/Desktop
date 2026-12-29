import {findPackageFolder} from "./package-tree.mjs";
// Session-only activation. Retaining an approval doesn't activate anything.
// No path from a browser, provider, transcript or restored backup can load code.
import {createHash} from "node:crypto";
import {relayToolName} from "../../lib/relay-tool-name.mjs";

const fail=reason=>{throw Error("MIRA_PI_PACKAGE_"+reason)};
const relayId=row=>"p"+createHash("sha256").update(JSON.stringify([row.source,row.digest])).digest("hex").slice(0,16);

function mapTools(id,tools){
  const names=new Set();
  if(!Array.isArray(tools) || tools.length>256)fail("INVENTORY");
  return tools.map(({name,description,parameters})=>{
    if(typeof name!=="string" || !/^[\w-]{1,128}$/.test(name) || names.has(name) ||
      typeof description!=="string" || parameters?.type!=="object")fail("INVENTORY");
    names.add(name);
    return {name,definition:{name:relayToolName(id,name,description,parameters),description,parameters}};
  });
}

export function createPackageActivation({admission,chooseDirectory}){
  const live=new Map(),stop=new AbortController();
  let revision=0,busy=false,work;
  const list=async()=>({revision,packages:(await admission.list()).map(row=>{
    const id=relayId(row);
    return {...row,id,loaded:live.has(id),toolCount:live.get(id)?.tools.length??0};
  })});
  async function retire(id){
    const host=live.get(id);
    if(!host)return;
    live.delete(id);
    host.controller.abort();
    await Promise.allSettled([...host.calls]);
    revision++;
  }
  async function activate(row,signal){
    const id=relayId(row);
    if(live.has(id))return list();
    for(const [previous,host] of live)if(host.row.source===row.source)await retire(previous);
    const tools=mapTools(id,await admission.execute(row,{kind:"load"},signal));
    signal.throwIfAborted();
    // Successful inspection is not a live Desktop integration. Report the
    // empty inventory without registering a relay or retrying startup.
    if(!tools.length)return {...await list(),noTools:id};
    live.set(id,{row,tools,controller:new AbortController(),calls:new Set()});
    revision++;
    return list();
  }
  async function pick(signal){
    const selected=await chooseDirectory({signal,readOnly:true});
    if(!selected?.path || selected.cancelled)return list();
    let proposed;
    try{
      const source=await findPackageFolder(selected.path,signal);
      proposed=await admission.inspectSelected(source,signal);
    }catch{signal.throwIfAborted();fail("FOLDER")}
    if(!proposed.approved)return {revision,proposed};
    return activate(proposed,signal);
  }
  async function change({kind,id,token,revision:expected},signal){
    if(expected!==revision)fail("STALE");
    if(kind==="pick")return pick(signal);
    if(kind==="approve"){
      signal.throwIfAborted();
      const row=await admission.approve(token);
      revision++;
      return activate(row,signal);
    }
    const row=(await admission.list()).find(item=>relayId(item)===id);
    if(!row)fail("STALE");
    signal.throwIfAborted();
    if(kind==="load"){
      let proposed;
      try{
        proposed=await admission.inspectSelected(row.source,signal);
      }catch(error){
        signal.throwIfAborted();
        // A moved folder or an expired host grant needs a new native
        // selection. Never guess a replacement or transfer the old grant.
        if(["ENOENT","ENOTDIR","EACCES"].includes(error.code))return pick(signal);
        if(error.message==="MIRA_PI_PACKAGE_INVALID" || error instanceof SyntaxError)fail("FOLDER");
        throw error;
      }
      if(!proposed.approved)return {revision,proposed};
      return activate(row,signal);
    }
    if(kind!=="remove" && kind!=="stop")fail("INVALID");
    await retire(id);
    if(kind==="remove"){await admission.revoke(row.source);revision++}
    return list();
  }
  function update(value,signal){
    if(busy || stop.signal.aborted)fail("STALE");
    busy=true;
    const joined=AbortSignal.any([stop.signal,signal].filter(Boolean));
    work=change(value,joined).finally(()=>{busy=false});
    return work;
  }
  function bindings(){
    return [...live].flatMap(([id,host])=>host.tools.map(({definition,name})=>({
      definition:structuredClone(definition),
      execute(args,signal,callId){
        if(live.get(id)!==host || typeof callId!=="string" || !callId)fail("STALE");
        const joined=AbortSignal.any([host.controller.signal,stop.signal,signal].filter(Boolean));
        const request={kind:"tool",name,callId,assistantMessage:{role:"assistant",content:[
          {type:"toolCall",id:callId,name,arguments:args}
        ]}};
        const call=admission.execute(host.row,request,joined).catch(error=>{
          if(!joined.aborted && live.get(id)===host && error.message!=="MIRA_PI_PACKAGE_ACTIVE"){
            host.controller.abort();
            live.delete(id);revision++;
          }
          throw error;
        }).finally(()=>host.calls.delete(call));
        host.calls.add(call);
        return call;
      }
    })));
  }
  return Object.freeze({
    relays:()=>({revision,servers:[...live].filter(([,host])=>host.tools.length)
      .map(([id,host])=>({id,name:host.row.name,enabled:true,extension:true}))}),
    list,update,bindings,owns:id=>live.has(id),
    discover:id=>structuredClone(live.get(id)?.tools.map(tool=>tool.definition)??[]),
    beginRetire(){stop.abort();admission.beginRetire()},
    async quiesce(){stop.abort();await work?.catch(()=>{});await admission.quiesce();live.clear()}
  });
}
