import { canonicalizeRfc8785, validateBrowserPathSnapshot } from "./browser-path.mjs";
const invalid = () => { throw Object.assign(new Error("MIRA_BROWSER_ACTION_INVALID"), { code: "MIRA_BROWSER_ACTION_INVALID", status: 409 }); };
const marker = canonicalizeRfc8785({role:"system",content:"",__mira_transport:"historical-tool-next-turn-v1"});

// Fresh submissions only. A token-qualified owned live waiter has its own intake.
// Classification does not authorize target use, tool execution, or history edits.
export function classifyBrowserAction(body,snapshot,conversationId) {
  if (!validateBrowserPathSnapshot({snapshot,messages:body?.messages,conversationId}).ok) invalid();
  if (body.continue_final_message !== undefined && typeof body.continue_final_message !== "boolean") invalid();
  const presentation=body.__mira_context_presentation_v1;
  if (!presentation || Object.keys(presentation).join(",")!=="excludeReasoning" || typeof presentation.excludeReasoning!=="boolean") invalid();
  const marked=Object.hasOwn(body,"__mira_history_tool_turn_v1");
  const last=body.messages.length-1, terminal=snapshot.nodes.at(-1);
  if (snapshot.requestOnlyIndexes.some(index => body.messages[index]?.role!=="system")) invalid();
  const markers=body.messages.flatMap((message,index)=>Object.hasOwn(message,"__mira_transport")?[index]:[]);
  if (marked) {
    if (body.__mira_history_tool_turn_v1!==1 || body.continue_final_message===true ||
      markers.length!==1 || markers[0]!==last || canonicalizeRfc8785(body.messages[last])!==marker ||
      !snapshot.requestOnlyIndexes.includes(last)) invalid();
  } else if(markers.length) invalid();
  const mapped=snapshot.nodes.filter(node=>node.requestIndex!==null && node.role!=="system");
  const tail=mapped.at(-1), tailIndex=marked?last-1:last;
  if(!tail || tail.requestIndex!==tailIndex) invalid();
  let kind;
  if(body.continue_final_message===true) {
    if(body.add_generation_prompt!==false || tail.id!==terminal.id || tail.role!=="assistant" ||
      typeof body.messages[tailIndex].content!=="string" || body.messages[tailIndex].tool_calls!==undefined) invalid();
    kind="append";
  } else {
    if(terminal.requestIndex!==null || tail.id!==snapshot.receiptParentId) invalid();
    if(marked) { if(tail.role!=="tool") invalid();kind="next-turn"; }
    else { if(tail.role!=="user" || tail.id!==snapshot.triggerUserId) invalid();kind="user"; }
  }
  const history=kind==="user"?mapped.slice(0,-1):mapped;
  return Object.freeze({kind,excludeReasoning:presentation.excludeReasoning,triggerUserId:snapshot.triggerUserId,outputAssistantId:snapshot.outputAssistantId,
    anchorBrowserId:tail.id,historyNodeIds:Object.freeze(history.map(node=>node.id)),
    browserSystemIndexes:Object.freeze(body.messages.flatMap((message,index)=>message.role==="system" && (!marked || index!==last)?[index]:[])),
    transportMarkerIndex:marked?last:null});
}
