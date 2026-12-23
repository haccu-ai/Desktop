import { peekEvidence } from "./reader-pane.js";
import { projectEvidence, resolveEvidence } from "./project-review-reports.js";

// Maintain the workspace boundary on every action, including a delayed reader
// callback. Do not enumerate memberships or extract files just to paint a list.
export function reportContext({readThreadSnapshot,allThreadRecords,openExportFormat,showAppMessage,createHouseSelect,personas}) {
  return function context({signal,load,scope,title,projectId,personaId,visitItem,openEvidenceFor}) {
    async function current(rows,request) {
      const items=await load(request);
      request.throwIfAborted();
      const index=new Map(items.map(item=>[item.id,item]));
      const result=rows.map(row=>index.get(row.id));
      if (result.some(item=>!item || item.unavailable ||
          (personaId && !item.kind && item.personaId!==personaId)))
        throw new Error("Selection changed. Create the report again.");
      return result;
    }
    const reload=async (rows,request)=>(await current(rows,request)).map(projectEvidence);
    const protect=fn=>async (...args)=>{
      try { signal.throwIfAborted();await fn(...args); }
      catch(error){if(!signal.aborted)await showAppMessage(error.message);}
    };
    const shareItems=protect(async rows=>{
      const fresh=await current(rows,signal);
      const selected=await resolveEvidence(fresh,signal);
      if (!selected.length || selected.length!==rows.length) throw new Error("One of the selected documents couldn’t be read.");
      const messages=selected.map(row=>({role:row.role||"assistant",content:row.text||row.name}));
      return openExportFormat(false,messages,title,projectId||"general",projectId?{projectIds:[projectId]}:{});
    });
    const peekItem=protect(async (parent,matches,terms)=>{
      const rows=await current(matches.length?matches:[parent],signal);
      const item=rows[0].parentItem || rows[0];
      if (item.kind && !["thread","source"].includes(item.kind)) return visitItem?.(item);
      const onBuildReport = openEvidenceFor && protect(async selected=>{
        const fresh = await current(selected,signal);
        openEvidenceFor(item.name || title, fresh.map(projectEvidence));
      });
      return peekEvidence(item,rows,terms,{onBuildReport,readThreadSnapshot,allThreadRecords,projectId,scope:[scope],personaId,shareItems,signal});
    });
    return {reload,shareItems,peekItem,inspect:p=>peekItem(p,[p],[]),createHouseSelect,personas};
  };
}
