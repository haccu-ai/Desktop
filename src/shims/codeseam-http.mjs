// The catalogue handles only metadata. A conversation reference is not a filesystem or model capability.
import {handleCatalog} from "./catalog-http.mjs";
const actions=new Map([
  ["restoreFiling",["rows"]],
  ["location",["workspaceId","locationId"]],
  ["workspace",["name","summary"]],["task",["workspaceId","taskId","name","summary","filed","conversationIds"]],
  ["fileSeams",["workspaceId","taskId","conversationIds"]],
  ["fileTasks",["workspaceId","taskIds"]],
  ["link",["conversationId","workspaceId","taskId"]],
  ["unlink",["conversationId"]],["removeWorkspace",["workspaceId"]],["removeTask",["workspaceId","taskId"]]
]);

export function handleCodeSeam(req,res,context){
  const {catalog,uiActions,hostShield}=context;
  return handleCatalog(req,res,{...context,bodyLimit:128*1024},actions,catalog,async(value,signal)=>{
    if(value.kind==="location" && value.locationId!==null){
      // Select an existing Shield grant only. The effect owner checks it
      // again under the live lease, including changes since selection.
      const subject=Object.freeze({});
      const current=await uiActions.run("locations_read",subject,signal,
        action=>hostShield.locations(action,subject));
      if(current.error || !current.registry.locations.some(row=>
        row.id===value.locationId && row.included && row.status==="available"))
        throw Error("MIRA_CATALOG_INVALID");
      value.rootId=context.workspaceUi.workspaceKey(value.locationId);
    }
    signal.throwIfAborted();
    return catalog.update(value);
  });
}

const reviewFields=new Map([["review",["conversationId","workspaceId","purpose","evidence","requestId","reviewers"]]]);
export function handleReview(req,res,context){
  return handleCatalog(req,res,{...context,bodyLimit:320*1024},reviewFields,null,async(value,signal)=>{
    if(req.headers["x-ui-action"]!=="review")throw Error("MIRA_CATALOG_INVALID");
    try{return await context.catalog.review(value,signal)}
    catch(error){
      if(error.message==="MIRA_WORKER_DUPLICATE")throw Object.assign(Error("MIRA_CATALOG_INVALID"),{status:409});
      throw error;
    }
  });
}

const editorFields=new Map(Object.entries({
  list:["path"],read:["path"],save:["path","text","expected"],history:[],commandStatus:["jobId","paths"],undo:["id","paths"],recover:["id"]
}).map(([op,keys])=>[op,["conversationId","workspaceId",...keys]]));

export function handleEditor(req,res,context){
  const {uiActions,workspaceUi}=context;
  const save=req.headers["x-ui-action"]==="save";
  return handleCatalog(req,res,{...context,bodyLimit:save?24*1024*1024+32768:32768},editorFields,null,async(value,signal)=>{
    if(req.headers["x-ui-action"]!==value.kind || typeof value.conversationId!=="string" ||
       typeof value.workspaceId!=="string" ||
       ["undo","recover"].includes(value.kind) && (typeof value.id!=="string" || !/^[a-f0-9-]{36}$/.test(value.id)) ||
       value.kind==="commandStatus" && (!/^[a-f0-9]{64}$/.test(typeof value.jobId==="string"?value.jobId:"") ||
         !Array.isArray(value.paths) || value.paths.length>128) ||
       value.paths!==undefined && (!Array.isArray(value.paths) || !value.paths.length ||
         value.paths.some(path=>typeof path!=="string" || !path || path.length>4096)) ||
       value.kind==="save" && !(value.expected===null || typeof value.expected==="string" && /^[a-f0-9]{64}$/.test(value.expected)))
      throw Error("MIRA_CATALOG_INVALID");
    const subject=Object.freeze(value);
    const result=await uiActions.run("workspace_editor",subject,signal,ref=>workspaceUi.editor(ref,subject));
    return {result:result??null};
  });
}
