import {createHash} from "node:crypto";
import {createJobLog} from "../../lib/worker-jobs.mjs";
import {createHistory} from "./history.mjs";
import {proposeEdit} from "./patch.mjs";

const digest=bytes=>bytes===null?null:createHash("sha256").update(bytes).digest("hex");
const fail=code=>{throw Error("MIRA_CODESEAM_"+code);};

// Not a browser API. The parent is resolved by the host before membership
// lookup, and membership is locked through effect settlement by the catalogue.
export function createWorkspaceOperations(dataRoot) {
  const history=createHistory(dataRoot),jobs=createJobLog(dataRoot);
  return async function operate(state,conversationId,request,open) {
    const seam=state.seams.find(item=>item.conversationId===conversationId);
    if(!seam || request.revision!==state.revision || request.workspaceId!==seam.workspaceId)fail("UNBOUND");
    const workspace=state.workspaces.find(item=>item.id===seam.workspaceId);
    if(!workspace?.locationId)fail("UNBOUND");
    const {kind,path}=request;
    const readOnly=["read","list","history","commandStatus"].includes(kind);
    return open(workspace.locationId,readOnly?"read":kind==="command"?"run":"write",async files=>{
      if(files.rootId!==workspace.rootId)fail("UNBOUND");
      const bound={...files,workspaceId:workspace.id,conversationId};
      if(kind==="list")return files.list(path);
      if(kind==="history")return history.list(bound);
      if(kind==="read"){
        const bytes=await files.read(path);
        return {text:bytes?.toString("utf8")??null,digest:digest(bytes)};
      }
      if(kind==="undo")return history.undo(bound,request.id,request.paths);
      if(kind==="recover")return history.reconcile(bound,request.id);
      // Only compare files named in the original call. The UI supplies the
      // paths from that turn, never a second command or a stored file grant.
      const scopeKey=paths=>digest(JSON.stringify([workspace.id,conversationId,files.rootId,paths]));
      const inputKey=inputs=>digest(JSON.stringify(inputs.map(({path,expected})=>[path,expected])));
      if(kind==="commandStatus"){
        const {jobId,paths}=request;
        if(typeof jobId!=="string" || !jobId || jobId.length>504 ||
          !Array.isArray(paths) || !paths.length || paths.length>128 ||
          paths.some(path=>typeof path!=="string" || !path || path.length>4096))fail("INVALID");
        const row=await jobs.read("command:"+jobId);
        if(!row || row.role!=="command" || row.parent!==conversationId ||
          row.identity!==files.rootId || row.scope!==scopeKey(paths))fail("UNBOUND");
        const current=[];
        for(const path of paths){
          files.signal.throwIfAborted();
          current.push({path,expected:digest(await files.read(path))});
        }
        // Keep completed receipts historical even after normal journal pruning.
        // A reservation alone cannot confer undo or prove any file was changed.
        const recovered={};
        if(row.reservedCheckpoint && row.status!=="running"){
          const phase=await history.checkpoint(bound,row.reservedCheckpoint);
          if(phase)Object.assign(recovered,{checkpoint:row.reservedCheckpoint,checkpointState:phase});
        }
        return {...(row.stale?{stale:true}:{}),...(row.publicationRejected?{publicationRejected:true}:{}),
          status:row.status,exitCode:row.commandExitCode,checkpoint:row.checkpoint,...recovered,
          changedCount:row.changedCount,matchesInputs:inputKey(current)===row.testedDigest};
      }
      if(kind==="command"){
        const {command,inputs,jobId,timeoutSeconds=30,apply}=request;
        if(typeof command!=="string" || !command.trim() || command.length>16384 ||
          typeof jobId!=="string" || !jobId.trim() || typeof apply!=="boolean" ||
          !Number.isInteger(timeoutSeconds) || timeoutSeconds<1 || timeoutSeconds>120)fail("INVALID");
        if(!Array.isArray(inputs) || !inputs.length || inputs.length>128)fail("INVALID");
        const input=digest(JSON.stringify([conversationId,workspace.id,files.rootId,inputs,command,apply]));
        const scope=scopeKey(inputs.map(item=>item.path));
        return jobs.record({parent:conversationId,jobId:"command:"+jobId,role:"command",purpose:command,
          input,scope,apply,testedDigest:inputKey(inputs),identity:files.rootId,revision:String(state.revision),timeout:timeoutSeconds*1000,maxTokens:0},
        files.signal,async checkpoint=>{
          const {result,changes,publicationRejected}=await files.stage(inputs,command,timeoutSeconds,apply);
          const refusal=publicationRejected?{publicationRejected:true}:{};
          files.signal.throwIfAborted();
          const paths=changes.map(change=>change.path);
          // Preserve the outcome of the isolated run, never publish a stale proposal.
          for(const {path,expected} of inputs){
            if(digest(await files.read(path))!==expected)return {result,id:null,paths,input,jobId,stale:true,...refusal};
          }
          const id=apply && changes.length?await history.commit(bound,changes,checkpoint,()=>{
            refusal.publicationRejected=true;
            return null;
          }):null;
          if(refusal.publicationRejected)return {result,id:null,paths:[],input,jobId,...refusal};
          return {result,id,paths,input,jobId,...refusal};
        });
      }
      if(kind==="edit"){
        const before=await files.read(path);
        if(!before || digest(before)!==request.expected)fail("CHANGED");
        const result=await proposeEdit(before,request.edits,files.signal);
        const content=Buffer.from(result.content);
        const id=await history.commit(bound,[{path,expected:request.expected,content}]);
        return {id,diff:result.diff,line:result.line,digest:digest(content)};
      }
      if(kind==="save"){
        const {text,expected}=request;
        if(typeof text!=="string" || !text.isWellFormed() || Buffer.byteLength(text)>4*1024*1024)fail("TEXT_ONLY");
        return history.commit(bound,[{path,expected,content:Buffer.from(text)}]);
      }
      fail("INVALID");
    });
  };
}
