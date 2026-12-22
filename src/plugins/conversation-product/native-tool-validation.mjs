import { isAnswerOnly } from "./continuation.mjs";
// Browser projection of Pi-native validation failures. Pi owns the actual
// rejection/result/retry; these ephemeral IDs prevent a rejected attempt from
// becoming a browser effect or a second semantic transcript.
const fail = () => Object.assign(Error('MIRA_NATIVE_TOOL_VALIDATION_UNCONFIRMED'), {code:'MIRA_NATIVE_TOOL_VALIDATION_UNCONFIRMED',status:409});
function state(record) {
  return record.nativeToolValidation ??= {rejected:new Map(), hidden:new Set(), messages:new Map()};
}
export function projectToolAssistant(record, entry, definitions, validate) {
  const calls=(entry.message.content??[]).filter(part=>part.type==='toolCall');
  if(!calls.length)return {calls,message:entry.message,hidden:false};
  const identities=new Set();
  for(const call of calls)if(typeof call.id!=="string"||!call.id||typeof call.name!=="string"||!call.name||identities.has(call.id)||!identities.add(call.id))throw fail();
  const own=state(record), rejected=new Set(), admitted=[];
  for(const call of calls){
    // At the answer boundary Pi has no active tools, even if a model
    // returns a call matching the initial inventory. Never project it to
    // stock SSE; require Pi's real rejection just as for bad arguments.
    if (entry.message.stopReason === "length" || isAnswerOnly(record.operation)) {
      if (own.rejected.has(call.id)) throw fail();
      own.rejected.set(call.id,call.name);rejected.add(call.id);
      continue;
    }
    try{validate(definitions,[call]);admitted.push(call);}
    catch(error){
      // Coercion or infrastructure failure is not a native validation
      // rejection and must retain the existing fail-closed effect boundary.
      if(error?.code!=='MIRA_TOOL_GROUP_ARGUMENTS')throw error;
      if(own.rejected.has(call.id))throw fail();
      own.rejected.set(call.id,call.name);rejected.add(call.id);
    }
  }
  if(!rejected.size)return {calls,message:entry.message,hidden:false};
  const message={...entry.message,content:entry.message.content.filter(part=>part.type!=='toolCall'||!rejected.has(part.id))};
  own.messages.set(entry.id,message);
  if(!admitted.length)own.hidden.add(entry.id);
  return {calls:admitted,message,hidden:!admitted.length};
}
export function observeNativeToolRejection(record, entry) {
  const own=record.nativeToolValidation, message=entry.message;
  if(!own?.rejected.has(message?.toolCallId))return false;
  if(entry.role!=='toolResult'||message.isError!==true||message.toolName!==own.rejected.get(message.toolCallId))throw fail();
  own.rejected.delete(message.toolCallId);own.hidden.add(entry.id);return true;
}
export function visibleNativeMessage(record,id,message) {
  return record.nativeToolValidation?.messages.get(id)??message;
}
export function hiddenNativeEntry(record,id) {return record.nativeToolValidation?.hidden.has(id)??false;}
export function assertNativeToolRejectionsSettled(record) {
  if(record.nativeToolValidation?.rejected.size)throw fail();
}
