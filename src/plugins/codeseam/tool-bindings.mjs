import {workerEvidence,workerReport,workerParameters} from "../../lib/worker-evidence.mjs";
import {workerTool} from "../../lib/local-delegation.mjs";
import {truncateTail} from "@earendil-works/pi-coding-agent";
import {createHash} from "node:crypto";
// Private, in-tree managed tool bindings. The model supplies relative names
// and proposals, never grant handles, workspace IDs, provider IDs or job IDs.
const object=(properties,required=Object.keys(properties))=>({type:"object",properties,required,additionalProperties:false});
const text=maxLength=>({type:"string",minLength:1,maxLength});
const path=text(4096),expected={type:"string",pattern:"^[a-f0-9]{64}$"};
const array=items=>({type:"array",minItems:1,maxItems:128,items});
const definitions=[
  ["list","List a workspace folder. Omit path for the root.",object({path},[])],
  ["read","Read a workspace text file and its revision for editing.",object({path,offset:{type:"integer",minimum:0,maximum:4194304}},["path"])],
  ["edit","Apply exact text replacements to a file at its last read revision. Use its digest as expected.",
    object({path,expected,edits:array(object({oldText:text(65536),newText:{type:"string",maxLength:65536}}))})],
  ["create","Create a new workspace text file. Never overwrite.",object({path,text:{type:"string",maxLength:65536}})],
  ["command","Run a check or formatter on isolated copies of the named files at their read revisions. Set apply only to publish successful changes.",
    object({command:text(16384),inputs:array(object({path,expected})),apply:{type:"boolean"}})],
  ["delegate",workerTool.description,workerParameters(workerTool.parameters,true)],
];
// A successful edit must not turn into a failed tool call just because
// its diff or command log is bigger than the conversation envelope.
// Bound before JSON encoding: control bytes can expand sixfold.
function summary(value){
  if(typeof value?.diff==="string"){
    const diff=truncateTail(value.diff,{maxBytes:32768});
    return {...value,diff:diff.content,diffTruncated:diff.truncated};
  }
  if(!value?.result || !Array.isArray(value.paths))return value;
  const {result,paths}=value;
  const stdout=truncateTail(result.stdout,{maxBytes:16384});
  const stderr=truncateTail(result.stderr,{maxBytes:16384});
  let remaining=49152;
  const visible=[];
  for(const path of paths){
    remaining-=Buffer.byteLength(JSON.stringify(path))+1;
    if(remaining<0)break;
    visible.push(path);
  }
  return {...value,paths:visible,omittedPaths:paths.length-visible.length,
    result:{...result,stdout:stdout.content,stderr:stderr.content,
      outputTruncated:result.outputTruncated || stdout.truncated || stderr.truncated}};
}
// Keep the editor read and full revision intact. Page only the model
// projection; even six-byte JSON escapes must fit the result envelope.
function readPage(value,offset=0){
  if(typeof value?.text!=="string")return value;
  const {text}=value;
  if(!Number.isSafeInteger(offset)||offset<0||offset>text.length||
    (text.charCodeAt(offset)&0xfc00)===0xdc00)throw Error("MIRA_CODESEAM_INVALID");
  if(!offset && (text.length<=32768 || Buffer.byteLength(JSON.stringify(value))<=262144))return value;
  let end=Math.min(text.length,offset+32768);
  if((text.charCodeAt(end)&0xfc00)===0xdc00)end--;
  return {...value,text:text.slice(offset,end),offset,truncated:end<text.length,nextOffset:end<text.length?end:null};
}
const project=result=>{
  const text=JSON.stringify(summary(result));
  if(!text || Buffer.byteLength(text)>262144)throw Error("MIRA_CODESEAM_LIMIT");
  return {content:[{type:"text",text}],isError:result?.stale===true || result?.publicationRejected===true ||
    result?.result?.outcome!==undefined && result.result.outcome!=="completed"};
};
export const names=Object.freeze(definitions.map(([kind])=>"seam_"+kind));
export function codingBindings(owner){
  return definitions.map(([kind,description,parameters],index)=>{
    const name=names[index];
    return {name,definition:{name,description,parameters},prepare({consumed,validated,live,args,request:transport}){
      const scope=live.aggregate?.codingScope;
      if(!scope || live.aggregate.intake.conversationId!==scope.conversationId)throw Error("MIRA_CODESEAM_UNBOUND");
      const {workspaceId,revision}=scope;
      const jobId=createHash("sha256").update(validated.claim).digest("hex");
      const request={...args,workspaceId,revision,kind,jobId};
      if(kind==="create")Object.assign(request,{kind:"save",expected:null});
      return {ownerCall:async signal=>{
        if(kind==="delegate"){
          if(!scope.worker)throw Error("MIRA_WORKER_TARGET");
          if(args.role==="status")return owner.delegate(consumed.ref,{workspaceId,revision,role:"status",identity:scope.worker},signal);
          const {evidence,coverage}=await workerEvidence(args,live.aggregate.helperReads,{
            seam_read:async({path,offset=0})=>readPage(await owner.execute(consumed.ref,
              {kind:"read",workspaceId,revision,path},signal),offset)
          });
          signal.throwIfAborted();
          const output=await owner.delegate(consumed.ref,{workspaceId,revision,jobId,identity:scope.worker,
            role:args.role,purpose:args.purpose,maxTokens:args.maxTokens,evidence},signal);
          return workerReport(output,coverage);
        }
        return owner.execute(consumed.ref,request,signal,kind==="command"?transport?.onOutput:undefined);
      },project:kind==="read"?result=>project(readPage(result,args.offset)):project,failureText:"The workspace operation could not be completed."};
    }};
  });
}
