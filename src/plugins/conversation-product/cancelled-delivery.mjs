import { projectedConferenceStop } from "./conference-stop.mjs";
import { browserMessageCorrelationDigests } from './browser-message.mjs';
import { assistantBrowserMessage } from './stream-projection.mjs';

const type = 'mira.browser.cancelled-delivery.v1';
const fail = () => { throw Object.assign(Error('MIRA_CANCELLED_DELIVERY_INVALID'), {code:'MIRA_CANCELLED_DELIVERY_INVALID',status:409}); };
const keys = ['version','projectionEntryId','contentLength','reasoningLength','reasoningPresent'];
function observedRows(manager, projection, value) {
  const expectedKeys = [...keys, ...['toolCallsPresent','browserTail'].filter(key => value && Object.hasOwn(value,key))];
  if (!value || Object.keys(value).sort().join()!==expectedKeys.sort().join() ||
    Object.hasOwn(value,'toolCallsPresent')&&value.toolCallsPresent!==true || value.version !== 1 ||
    value.projectionEntryId !== projection.entryId || typeof value.reasoningPresent !== 'boolean' ||
    !value.reasoningPresent && value.reasoningLength !== 0 ||
    ![value.contentLength,value.reasoningLength].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1048576)) fail();
  const own=projection.data.ownMessageIds.map(id=>manager.getEntry(id)?.message);
  const ordinary=own.length===2 && own[0]?.role==='user' && own[1]?.role==='assistant';
  const first=own[0]?.role==='user'?1:0, called=own[first], terminal=own.at(-1);
  const calls=called?.role==='assistant'?called.content?.filter(part=>part.type==='toolCall')??[]:[];
  const results=own.slice(first+1,-1);
  const cancelledWait=projection.data.outcome==='error' && calls.length>0 &&
    terminal?.role==='assistant' && terminal.stopReason==='aborted' && terminal.errorMessage==='MIRA_SUBMISSION_CANCELLED' &&
    results.length===calls.length && new Set(calls.map(call=>call.id)).size===calls.length &&
    results.every((result,index)=>result?.role==='toolResult' && result.toolCallId===calls[index].id && result.toolName===calls[index].name &&
      result.isError===true && result.details?.provenance==='mira' && result.details.effectVerified===false &&
      result.content?.length===1 && result.content[0].type==='text' &&
      ['MIRA_TOOL_HANDOFF_ABORTED','MIRA_TOOL_HANDOFF_CANCELLED'].includes(result.content[0].text));
  // Only an attested aborted wait may omit undelivered cancellation results.
  // Successful/executed result groups retain their strict original boundary.
  if(!ordinary && !cancelledWait || value.toolCallsPresent&&!cancelledWait)fail();
  const segment = projectedConferenceStop(manager, projection);
  const nativeSource = segment && ordinary
    ? {content:segment.content,reasoning_content:segment.reasoning}
    : assistantBrowserMessage(ordinary?own[1]:called);
  if(ordinary && nativeSource.tool_calls)fail();
  const source={role:'assistant',content:nativeSource.content,...(nativeSource.reasoning_content?{reasoning_content:nativeSource.reasoning_content}:{})};
  if(value.contentLength>source.content.length || value.reasoningLength>(source.reasoning_content||'').length)fail();
  const user=projection.data.rows.find(row=>row.kind==='user');
  const assistant=projection.data.rows.find(row=>row.kind==='assistant'&&row.semanticAnchorId===projection.data.ownMessageIds.at(-1));
  if(!assistant || ordinary&&!user || projection.data.rows.some(row=>row!==user&&row!==assistant))fail();
  const message={role:'assistant',content:source.content.slice(0,value.contentLength),
    ...(value.reasoningPresent?{reasoning_content:(source.reasoning_content||'').slice(0,value.reasoningLength)}:{}),
    ...(value.toolCallsPresent?{tool_calls:nativeSource.tool_calls}:{})};
  const hashes=browserMessageCorrelationDigests(message);
  if (Object.hasOwn(value,'browserTail')) {
    // Bind presentation rows to existing native cancellation entries. Browser
    // tool text is never imported as a successful tool result.
    if (!cancelledWait || !user || !value.toolCallsPresent || !Array.isArray(value.browserTail) ||
        value.browserTail.length !== calls.length + 1) fail();
    const ids = new Set([user.id,assistant.id]);
    const tail = value.browserTail.map((row,index) => {
      if (!row || Object.keys(row).sort().join() !== 'id,sha256' ||
          typeof row.id !== 'string' || !/^(s:|n:).{1,510}$/u.test(row.id) || ids.has(row.id) ||
          typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(row.sha256)) fail();
      ids.add(row.id);
      const tool = index < calls.length;
      const parentId = index ? value.browserTail[index-1].id : assistant.id;
      return {id:row.id,parentId,kind:tool?'tool':'assistant',
        requestMessageSha256:row.sha256,requestMessageIdentitySha256:null,
        snapshotId:projection.pending.snapshotId,semanticAnchorId:projection.data.ownMessageIds[first+1+index]};
    });
    const firstAssistant={...assistant,parentId:user.id,semanticAnchorId:projection.data.ownMessageIds[first],...hashes};
    return [{...user,parentId:projection.pending.baseBrowserAnchorId},firstAssistant,...tail];
  }
  return [...(user?[{...user,parentId:projection.pending.baseBrowserAnchorId}]:[]),
    {...assistant,parentId:user?.id??projection.pending.baseBrowserAnchorId,...hashes}];
}
export function observeCancelledDelivery(manager, projection, message, browserTail) {
  if (!message || message.role!=='assistant' || typeof message.content!=='string' ||
    Object.keys(message).some(key=>!['role','content','reasoning_content','tool_calls'].includes(key)) ||
    message.reasoning_content!==undefined&&typeof message.reasoning_content!=='string') fail();
  const value={version:1,projectionEntryId:projection.entryId,contentLength:message.content.length,
    reasoningLength:(message.reasoning_content||'').length,reasoningPresent:message.reasoning_content!==undefined,
    ...(Object.hasOwn(message,'tool_calls')?{toolCallsPresent:true}:{}),
    ...(browserTail ? {browserTail} : {})};
  const rows=observedRows(manager,projection,value), actual=browserMessageCorrelationDigests(message);
  if ((browserTail ? rows[1] : rows.at(-1)).requestMessageSha256!==actual.requestMessageSha256) fail();
  const previous=manager.getEntries().filter(e=>e.type==='custom'&&e.customType===type&&e.data?.projectionEntryId===projection.entryId).at(-1);
  if (previous?.data.browserTail && JSON.stringify(previous.data)!==JSON.stringify(value)) fail();
  if (!previous || JSON.stringify(previous.data)!==JSON.stringify(value)) manager.appendCustomEntry(type,value);
}
export function applyCancelledDeliveries(manager, projections) {
  const observations=new Map();
  for(const entry of manager.getEntries()) if(entry.type==='custom'&&entry.customType===type){
    const projection=projections.find(p=>p.entryId===entry.data?.projectionEntryId&&p.data);
    if(!projection || !manager.getBranch(entry.id).some(e=>e.id===projection.entryId)) fail();
    observations.set(projection.entryId,observedRows(manager,projection,entry.data));
  }
  return projections.map(p=>observations.has(p.entryId)?{...p,data:{...p.data,rows:observations.get(p.entryId)}}:p);
}
