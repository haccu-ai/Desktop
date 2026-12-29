// Pi owns query validation, schema filtering, ranking and activation. Only
// the ordinary claim/receipt path can invoke this non-effecting tool.
import {createToolSearchExtension} from "@earendil-works/pi-coding-agent";
import {isMcpInputSchemaDeclarable} from "@earendil-works/pi-mcp";

function vendorTool(session, permitted) {
  let tool;
  createToolSearchExtension()({
    registerTool(value) { tool = value; },
    getActiveTools: () => session.getActiveToolNames(),
    getAllTools: () => session.getAllTools().filter(item => permitted.has(item.name)),
    setActiveTools: names => session.setActiveToolsByName(names)
  });
  return tool;
}
const {name,description,parameters} = vendorTool();
export const discoveryOwner = {
  name, definition:{name,description,parameters},
  prepare({args,live,consumed}) {
    return {
      failureText:"Tool search is unavailable.",
      ownerCall: async signal => {
        signal.throwIfAborted();
        live.operation.assertCurrent();
        const {binding, bindingContext} = live.admission;
        const permitted = bindingContext.inventory.deferred;
        if (!permitted?.length || bindingContext.record.operation !== live.operation)
          throw Object.assign(Error("MIRA_TOOL_RUN_STALE"), {code:"MIRA_TOOL_RUN_STALE",status:409});
        return vendorTool(binding.session,new Set(permitted)).execute(consumed.call.piCallId,args);
      },
      project: ({content}) => ({content,isError:false})
    };
  }
};

// Only defer connection tools supplied and validated on this turn. Never
// hide individual tools if the client declined search or Pi cannot load them.
export function planDiscovery(definitions, admitted) {
  const at = definitions.findIndex(d => d.name === name && d.class === "managed_mira");
  if (at < 0) return;
  const candidates = definitions.filter(d => admitted.has(d.name));
  if (candidates.length < 12 || !candidates.every(d => d.parameters?.type === "object" && isMcpInputSchemaDeclarable(d.parameters))) {
    definitions.splice(at,1);
    return;
  }
  return Object.freeze(candidates.map(d => d.name));
}
