// References are resolved by the originating owner, never by the child.
// An advertised helper alone is not authority to use a different tool.
const denied=()=>{throw Error("MIRA_WORKER_INPUT")};
export function workerParameters(parameters, seam) {
  const path={type:"string",minLength:1,maxLength:4096};
  const integer=(minimum,maximum)=>({type:"integer",minimum,maximum});
  const properties=seam ? {path,offset:integer(0,4194304)} :
    {path,offset:integer(1,Number.MAX_SAFE_INTEGER),limit:integer(1,2000),
      query:{type:"string",minLength:1,maxLength:8000}};
  return {...parameters,properties:{...parameters.properties,role:{type:"string",enum:["worker","reviewer","status"]},
    maxTokens:integer(1,2048),source:{type:"object",properties,additionalProperties:false,
      ...(seam?{required:["path"]}:{})}},required:["role"]};
}

export async function workerEvidence(args,reads,load) {
  const {source,evidence,maxTokens}=args;
  if(maxTokens!==undefined && (!Number.isSafeInteger(maxTokens)||maxTokens<1||maxTokens>2048))denied();
  if(!args.purpose?.trim())denied();
  if(!source) {
    if(!evidence?.trim())denied();
    return {evidence};
  }
  if(source.query && (source.offset!==undefined || source.limit!==undefined))denied();
  if(evidence!==undefined || Boolean(source.path)===Boolean(source.query))denied();
  const tool=source.query?"search_project_sources":load.seam_read?"seam_read":"host_read";
  if(!reads?.includes(tool) || !load[tool])denied();
  const result=await load[tool](source);
  if(!result?.text?.trim())denied();
  // Account for JSON escaping as well as UTF-8. Preserve the seam reader's
  // UTF-16 offsets; never report a shortened page as complete.
  let text=result.text;
  // Pi appends a continuation *outside* the requested lines without
  // setting details.truncation for a user limit. Keep only those lines.
  // Never interpret a file's words as a trusted continuation offset.
  if(tool==="host_read" && !result.truncated) {
    const limit=source.limit??500;
    const lines=text.split("\n");
    if(lines.length>limit)text=lines.slice(0,limit).join("\n");
  }
  while(Buffer.byteLength(JSON.stringify({role:args.role,purpose:args.purpose,evidence:text}))>65536) {
    let end=Math.floor(text.length/2);
    if((text.charCodeAt(end)&0xfc00)===0xdc00)end--;
    if(tool!=="seam_read")end=text.lastIndexOf("\n",end);
    if(end<=0)denied();
    text=text.slice(0,end);
  }
  const shortened=text.length!==result.text.length;
  if(!text.trim())denied();
  if(result.matches!=null)return {evidence:text,coverage:{tool,matches:shortened?text.split("\n").length:result.matches,truncated:shortened}};
  const next=!shortened ? result.nextOffset : tool==="seam_read"
    ? (source.offset??0)+text.length : (source.offset??1)+text.split("\n").length;
  return {evidence:text,coverage:{tool,offset:source.offset??(tool==="host_read"?1:0),
    ...(tool==="host_read"?{limit:source.limit??500}:{}),truncated:shortened || result.truncated===true,
    ...(next!=null?{nextOffset:next}:{})}};
}

export function workerReport({role,answer,metrics},coverage) {
  return {role,answer,...(metrics?{metrics}:{}),...(coverage?{coverage}:{})};
}
