import {handleCatalog} from "./catalog-http.mjs";
const fields=["name","url","clientId"];
const actions=new Map([["check",["url"]],["enrol",fields],["add",fields],["edit",["id",...fields]],
  ...["enable","disable","logout","remove","connect","login"].map(kind=>[kind,["id"]])]);

export function handleConnections(req,res,context){
  const {catalog}=context;
  return handleCatalog(req,res,context,actions,catalog,async(value,signal)=>{
    const {kind,id,revision}=value;
    if(kind==="enrol")return catalog.enrol(value,signal);
    if(kind==="check")return catalog.check(value.url,signal);
    if(kind!=="connect" && kind!=="login")return catalog.change(value);
    await catalog.connect(id,revision,kind==="login",signal);
    return catalog.list();
  });
}

// Only display metadata, never provider addresses, tokens or executable code.
// Keep the stock boot order synchronous, independent of any external network.
export async function serverPage(root,catalog){
  const listing=await catalog?.list().catch(()=>null);
  if(!listing?.servers.length)return {root,revision:listing?.revision??0};
  const rows=listing.servers.map(({id,name,enabled,extension})=>({id,name,enabled,extension}));
  const content=encodeURIComponent(JSON.stringify(rows));
  return {root:root.replace(/<head\b[^>]*>/i,match=>match+'<meta name="mira-connections" content="'+content+'">'),
    revision:listing.revision};
}
