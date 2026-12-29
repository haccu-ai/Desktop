import {readSizedJson} from "./sized-json.mjs";

// Local metadata and connection settings only. Never invoke tools here.
export async function handleCatalog(req,res,{port,send,url,assertCurrent,bodyLimit=4096},actions,catalog,update){
  const reply=(status,body)=>send(res,status,JSON.stringify(body),{"cache-control":"no-store","content-type":"application/json"});
  const invalid=status=>Object.assign(new Error("MIRA_CATALOG_INVALID"),{status});
  const host="127.0.0.1:"+port;
  if(req.headers.host!==host || req.headers.origin!=="http://"+host)return reply(403,{});
  if(req.method!=="POST" || url.search)return reply(405,{});
  try {
    const {value}=await readSizedJson(req,bodyLimit,invalid);
    assertCurrent();
    if(catalog && value?.kind==="list" && Object.keys(value).length===1) return reply(200,await catalog.list());
    const fields=actions.get(value?.kind);
    if(!fields || !Number.isSafeInteger(value.revision) ||
       Object.keys(value).some(k=>k!=="kind" && k!=="revision" && !fields.includes(k)))throw invalid(400);
    const cancel=new AbortController();
    const close=()=>cancel.abort();
    res.once("close",close);
    try{
      if(res.destroyed)return;
      const result=await update(value,cancel.signal);
      if(!res.destroyed)return reply(200,result);
    }finally{res.off("close",close)}
  }catch(error){
    if(res.destroyed)return;
    if(error.code==="MIRA_CODESEAM_TOO_LARGE")return reply(413,{});
    if(error.code==="MIRA_CODESEAM_STALE")return reply(409,{error:{code:error.code}});
    if(/^MIRA_CODESEAM_(CHANGED|UNBOUND|RECOVERY_REQUIRED)$/.test(error.message))
      return reply(409,{error:{code:error.message}});
    if(/^HOST_(SCOPE_DENIED|TEXT_ONLY|EFFECT_UNAVAILABLE)$/.test(error.code))return reply(403,{error:{code:error.code}});
    if(error.message==="MIRA_PI_PACKAGE_FOLDER")return reply(422,{});
    if(error.message==="MIRA_PI_PACKAGE_STALE")return reply(409,{});
    if(error.message==="MIRA_MCP_STALE")return reply(409,{});
    if(/^MIRA_MCP_(CONFIG|ADDRESS|UNKNOWN|INVALID)$/.test(error.message))return reply(400,{});
    if(error.message==="MIRA_CATALOG_INVALID")return reply(error.status??400,{});
    return reply(503,{});
  }
}
