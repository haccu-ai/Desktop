// Stock owns ordinary servers, settings, per-chat enablement and tool approval.
// A saved server can offer a Pi sign-in only after discovery fails and Pi
// confirms a real OAuth challenge. Never probe form previews or custom headers.
import {buildButton,buildTextField} from "./style-central.js";

export function createServerSignIn(api,ui){
  const records=new WeakMap();
  const request=(body,signal)=>api("/_runtime/mcp-connections",{
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),signal
  });
  const list=()=>request({kind:"list"});
  const target=row=>(row.displayName || row.name || new URL(row.url).hostname)
    .slice(0,80).replace(/[\uD800-\uDBFF]$/,"");
  const relay=row=>({id:row.id,name:row.name,displayName:row.name,enabled:row.enabled,headers:undefined,
    url:location.origin+"/_runtime/mcp/"+row.id,useProxy:false});

  return function reconcile(card){
    const bridge=card.miraConnection;
    if(!bridge)return;
    const row=bridge.row();
    const link=/^p[a-f0-9]{16}$/.test(row.id) && row.url===relay(row).url;
    const key=[row.id,row.url,row.enabled,card.dataset.miraState,Boolean(row.headers),row.useProxy].join("\n");
    const old=records.get(card);
    const header=card.firstElementChild;
    if(!header || header.matches("form") || old?.busy || (old?.key===key && old.header===header))return;
    old?.clear();
    if((!link && (card.dataset.miraState!=="failed" || !row.enabled ||
       row.headers || row.useProxy || !URL.canParse(row.url) || /[?#]/.test(row.url) ||
       new URL(row.url).origin===location.origin)))return;
    const actions=document.createElement("div");
    actions.className="mira-action-row";
    const controller=new AbortController();
    const record={key,header,busy:false,clear(){
      controller.abort();
      actions.remove();
      delete bridge.remove;delete bridge.retry;delete bridge.edit;delete bridge.save;
      records.delete(card);
    }};
    records.set(card,record);
    const valid=()=>card.isConnected && records.get(card)===record &&
      bridge.row().id===row.id && bridge.row().url===row.url;
    const add=(label,action)=>{
      const button=buildButton(ui(label),{variant:"action"});
      button.addEventListener("click",action);
      actions.append(button);
      if(!actions.isConnected)header.append(actions);
      return button;
    };
    const replace=next=>{
      record.clear();
      // The stock card owns enablement, not the authentication registry.
      bridge.replace({...next,enabled:bridge.row().enabled});
    };
    function run(work,authorizing=false){
      if(record.busy || !valid())return;
      record.busy=true;
      const stop=new AbortController();
      // A login can outlive a stock card. Stop waiting for the browser
      // callback if its target is deleted, disabled or edited meanwhile.
      const watch=authorizing?new MutationObserver(()=>{
        const current=bridge.row();
        if(!valid() || !current.enabled || current.headers || current.useProxy ||
           card.firstElementChild!==header)stop.abort();
      }):null;
      watch?.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:["data-mira-state"]});
      const cancel=buildButton(ui("common.cancel"),{variant:"action"});
      const children=[...actions.childNodes];
      actions.replaceChildren(cancel);
      cancel.onclick=()=>stop.abort();
      void Promise.resolve().then(()=>work(stop.signal)).catch(()=>{
        if(valid())actions.replaceChildren(...children);
      }).finally(()=>{
        watch?.disconnect();
        record.busy=false;
        if(valid() && cancel.isConnected)actions.replaceChildren(...children);
      });
    }
    function offer(info){
      if(!valid() || !info.signIn)return;
      const input=info.needsClientId?buildTextField({variant:"short",placeholder:ui("mcp.clientId"),label:ui("mcp.clientId")}):null;
      if(input)actions.append(input);
      const sign=add("preferences.signIn",()=>run(async signal=>{
        const {revision}=await list();
        signal.throwIfAborted();
        if(!valid())return;
        const result=await request({kind:"enrol",revision,url:row.url,name:target(row),
          clientId:input?.value.trim()},signal);
        if(valid())replace(relay(result.servers.find(item=>item.id===result.id)));
      },true));
      if(input){
        sign.disabled=true;
        input.oninput=()=>{sign.disabled=!input.value.trim()};
      }
    }
    async function linked(){
      const {servers}=await list();
      const saved=servers.find(item=>item.id===row.id);
      if(!saved || !valid())return;
      const mutate=async(kind,signal,fields={})=>{
        const current=await list();
        if(!current.servers.some(item=>item.id===row.id && item.url===saved.url))throw Error("MIRA_MCP_STALE");
        signal.throwIfAborted();
        return request({kind,revision:current.revision,id:row.id,...fields},signal);
      };
      const detach=async signal=>{
        await mutate("remove",signal);
        if(valid())replace({id:crypto.randomUUID(),name:saved.name,displayName:saved.name,url:saved.url,useProxy:false});
      };
      bridge.remove=remove=>run(async signal=>{await mutate("remove",signal);if(valid()){record.clear();remove()}});
      bridge.retry=()=>run(async signal=>{
        await mutate("connect",signal);
        if(valid()){record.clear();bridge.refresh()}
      });
      bridge.edit=edit=>edit(saved.url);
      bridge.save=(values,close)=>run(async signal=>{
        const url=new URL(values.url).href;
        let next;
        if(url===saved.url && !values.headers && !values.useProxy){
          const name=target({displayName:values.displayName,url});
          const updated=await mutate("edit",signal,{name,url,clientId:saved.clientId});
          next=relay(updated.servers.find(item=>item.id===row.id));
        }else{
          // A different address or transport gets a new stock identity and
          // no permissions or tokens inherited from the signed-in account.
          if(!["http:","https:"].includes(new URL(url).protocol))return;
          await mutate("remove",signal);
          next={...values,url,id:crypto.randomUUID(),name:values.displayName};
        }
        if(valid()){close();replace(next)}
      });
      if(saved.state==="sign-in")add("preferences.signIn",()=>run(async signal=>{
        await mutate("login",signal);
        if(valid()){record.clear();bridge.refresh()}
      },true));
      add("modelProviders.logout",()=>run(detach));
    }
    const check=link?linked():request({kind:"check",url:row.url,revision:0},controller.signal).then(offer);
    void check.catch(()=>{ /* Keep stock status and refresh available. */ });
  };
}
