import {createHash} from "node:crypto";
import {workerTool} from "../../lib/local-delegation.mjs";

import {workerEvidence,workerReport,workerParameters} from "../../lib/worker-evidence.mjs";

export function localAssistance(delegation) {
  const name="mira_local_worker";
  return {
    name, definition:{name,...workerTool,parameters:workerParameters(workerTool.parameters,false)}, capture:delegation.capture, describe:delegation.describe,
    prepare({args,validated,live,consumed,hostShield,projectsRag}) {
      const identity=live.aggregate.localHelper, parent=live.operation;
      const failureText="Local assistance is unavailable. Continue without it.";
      if(!identity || !parent.operationId) return {failureText};
      const jobId=createHash("sha256").update(validated.claim).digest("hex");
      return {
        failureText,
        ownerCall:async signal=>{
          signal.throwIfAborted();
          parent.assertCurrent();
          if(args.role==="status") {
            const result=await delegation.status(identity);
            signal.throwIfAborted();
            parent.assertCurrent();
            return result;
          }
          const {evidence,coverage}=await workerEvidence(args,live.aggregate.helperReads,{
            host_read:({path,offset=1,limit=500})=>hostShield.execute(consumed.ref,
              {kind:"read",args:{path,offset,limit,maxBytes:49152}},signal),
            search_project_sources:async({query})=>{
              const {results}=await projectsRag.retrieval.search(consumed.ref,{query,limit:8},signal);
              return {matches:results.length,text:results.map(({source,location,text,origin})=>JSON.stringify({source,location,text,origin:origin?.name})).join("\n")};
            }
          });
          signal.throwIfAborted();
          parent.assertCurrent();
          const output=await delegation.run({
            parent:parent.operationId, jobId, identity, revision:parent.operationId,
            role:args.role, purpose:args.purpose, evidence,maxTokens:args.maxTokens,
            signal, parentSignal:parent.signal,assertCurrent:()=>parent.assertCurrent()
          });
          return workerReport(output,coverage);
        },
        project:result=>({content:[{type:"text",text:JSON.stringify(result)}],isError:false})
      };
    }
  };
}
