import { interruptedGroups, observeInterruptedTools } from "./interrupted-tool-history.mjs";
import { projectedConferenceStop, stoppedConferenceSegment, receivedConferencePrefix } from "./conference-stop.mjs";
import { randomUUID, createHash } from 'node:crypto';
import { canonicalizeRfc8785 } from './browser-path.mjs';
import { readTurnProjections, projectBrowserBranch } from './turn-projection.mjs';
import { observeCancelledDelivery } from './cancelled-delivery.mjs';
import { recordPreparationCancellation } from './preparation-cancellation.mjs';
import { browserMessageIdentitySha256, browserMessageCorrelationDigests } from './browser-message.mjs';

const fail=()=>{throw Object.assign(Error('MIRA_CANCELLATION_HISTORY_INVALID'),{code:'MIRA_CANCELLATION_HISTORY_INVALID',status:409})};
const fields=['conversationId','snapshotId','triggerUserId','outputAssistantId','userSha256'];
const sha=value=>createHash('sha256').update(canonicalizeRfc8785(value)).digest('hex');
export function reconcileCancelledSubmissions(aggregate) {
 const {intake}=aggregate, claims=intake.body.__mira_cancelled_turns_v1;
 const groups=interruptedGroups(intake.snapshot.nodes,intake.messages);
 if(groups.size) for(const {manager,personaId} of aggregate.records){
  const projections=readTurnProjections(manager).filter(p=>p.pending.conversationId===intake.conversationId &&
    p.pending.personaId===(personaId??null));
  observeInterruptedTools(manager,projections,groups,intake,projectBrowserBranch);
 }
 if(claims===undefined){reconcileUndeliveredDelivery(aggregate);return;}
 if(!Array.isArray(claims)||claims.length>64)fail();
 const seen=new Set();
 for(const claim of claims){
  if(!claim||Object.keys(claim).sort().join()!==[...fields].sort().join()||fields.some(key=>typeof claim[key]!=='string')||
    claim.conversationId!==intake.conversationId||claim.conversationId.length>512||
    !/^[A-Za-z0-9_-]{22}$/.test(claim.snapshotId)||!/^([a-f0-9]{64})$/.test(claim.userSha256)||
    [claim.triggerUserId,claim.outputAssistantId].some(id=>id.length>512||!/^(s:|n:)/.test(id))||seen.has(claim.outputAssistantId))fail();
  seen.add(claim.outputAssistantId);
  const user=intake.snapshot.nodes.find(n=>n.id===claim.triggerUserId);
  // A cancellation on another browser branch does not alter this branch.
  if(!user)continue;
  const output=intake.snapshot.nodes.find(n=>n.id===claim.outputAssistantId);
  if(user.role!=='user'||user.requestIndex===null||user.requestMessageSha256!==claim.userSha256||
    !output||output.role!=='assistant'||output.requestIndex===null)fail();
  let cursor=output;const ancestry=new Set(), delivered=[];while(cursor.id!==user.id){
   if(ancestry.has(cursor.id)||cursor!==output&&cursor.role==='user')fail();ancestry.add(cursor.id);delivered.unshift(cursor);
   cursor=intake.snapshot.nodes.find(node=>node.id===cursor.parentId);if(!cursor)fail();
  }
  const message=intake.messages[output.requestIndex];
  for(const record of aggregate.records){
   const stopped = stoppedConferenceSegment(record.manager, data =>
     fields.every(key => data[key] === claim[key]));
   if (stopped?.skipped && receivedConferencePrefix(stopped, message)) continue;
   const projections=readTurnProjections(record.manager);
   const branch=new Set(record.manager.getBranch().map(entry=>entry.id));
   const admitted=projections.find(p=>p.data&&branch.has(p.entryId)&&p.pending.snapshotId===claim.snapshotId&&
     p.pending.conversationId===claim.conversationId&&p.data.rows.some(r=>r.id===user.id&&r.requestMessageSha256===claim.userSha256));
   if(admitted){
    const projection=projections.find(p=>p.data&&branch.has(p.entryId)&&p.pending.conversationId===claim.conversationId&&p.data.rows.some(row=>row.id===output.id&&row.kind==='assistant'));
    if(!projection){
     // The browser can have error-result rows and an empty continuation
     // placeholder after the native tool group was cancelled. Attest the
     // native prefix and record only browser identities for the extra rows.
     const first=delivered[0], tail=delivered.slice(1);
     const firstMessage=intake.messages[first?.requestIndex];
     const terminal=admitted.data.rows.find(row=>row.kind==='assistant');
     const calls=firstMessage?.tool_calls;
     if(first?.id!==terminal?.id || !Array.isArray(calls) || !calls.length ||
       tail.length!==calls.length+1 || message?.role!=='assistant' || message.content!=='' ||
       message.tool_calls || message.reasoning_content)fail();
     const aliases=tail.map((row,index)=>{
      const item=intake.messages[row.requestIndex];
      if(index<calls.length && (row.role!=='tool' || item?.role!=='tool' || item.tool_call_id!==calls[index].id ||
        typeof item.content!=='string'))fail();
      return {id:row.id,sha256:browserMessageCorrelationDigests(item).requestMessageSha256};
     });
     observeCancelledDelivery(record.manager,admitted,firstMessage,aliases);
     continue;
    }
    if(projection.data.outcome==='cancelled')continue;
    if(!projection.data.rows.some(r=>r.id===output.id&&r.kind==='assistant'))fail();
    observeCancelledDelivery(record.manager,projection,message);
    continue;
   }
   // The browser may stop before the original fetch reaches the server.
   // Reuse the validated browser-prefix admission for that exact unprocessed
   // user; only an empty native placeholder can accompany it. No semantic
   // message is created and an already-realized user cannot be downgraded.
   if(message?.role!=='assistant'||message.content!==''||message.tool_calls||message.reasoning_content)fail();
   const messages=intake.messages.slice(0,user.requestIndex+1);
   const nodes=intake.snapshot.nodes.slice(0,intake.snapshot.nodes.indexOf(user)+1);
   const snapshot={...intake.snapshot,snapshotId:claim.snapshotId,currNodeId:output.id,outputAssistantId:output.id,
     receiptParentId:user.id,triggerUserId:user.id,triggerParentId:user.parentId,
     nodes:[...nodes,{...output,requestIndex:null,requestMessageSha256:null}],
     requestOnlyIndexes:intake.snapshot.requestOnlyIndexes.filter(i=>i<messages.length),messagesSha256:sha(messages)};
   const abort=new AbortController();abort.abort();
   const body={...intake.body,messages};delete body.__mira_cancelled_turns_v1;
   const recorded=recordPreparationCancellation({committed:false,signal:abort.signal,turnId:randomUUID(),
     intake:{...intake,body,messages,snapshot,requestedMode:'user',action:{triggerUserId:user.id}},records:[record]});
   if(recorded!==1)fail();
  }
 }
 reconcileUndeliveredDelivery(aggregate);
}


// A closed client may miss an aborted wait OR a completed tool-free answer.
// Reuse exact native-prefix attestation; never reinterpret successful tool effects.
function reconcileUndeliveredDelivery({ intake, records }) {
 for(const record of records){
  const manager=record.manager, branch=new Set(manager.getBranch().map(entry=>entry.id));
  for(const projection of readTurnProjections(manager)){
   if(!projection.data || !branch.has(projection.entryId) ||
      projection.pending.conversationId!==intake.conversationId || projection.pending.personaId!==(record.personaId??null))continue;
   const last=manager.getEntry(projection.data.ownMessageIds.at(-1))?.message;
   const cancelled=projection.data.outcome==='error' && last?.role==='assistant' &&
     last.stopReason==='aborted' && (projectedConferenceStop(manager,projection) || last.errorMessage==='MIRA_SUBMISSION_CANCELLED');
   const completed=projection.data.outcome==='success' && projection.pending.mode==='user' &&
     projection.data.ownMessageIds.length===2 && manager.getEntry(projection.data.ownMessageIds[0])?.message?.role==='user' &&
     last?.role==='assistant' && last.stopReason==='stop' && Array.isArray(last.content) &&
     !last.content.some(part=>part.type==='toolCall');
   if(!cancelled && !completed)continue;
   const row=projection.data.rows.find(row=>row.kind==='assistant'&&row.semanticAnchorId===projection.data.ownMessageIds.at(-1));
   if(!row)continue;
   const node=intake.snapshot.nodes.find(node=>node.id===row.id);
   if(!node || node.role!=='assistant' || node.requestIndex===null || node.requestMessageSha256===row.requestMessageSha256)continue;
   const message=intake.messages[node.requestIndex];
   // Preserve the importer's existing reasoning-only identity equivalence.
   if(row.requestMessageIdentitySha256 && row.requestMessageIdentitySha256===browserMessageIdentitySha256(message))continue;
   if (manager.getEntries().some(entry=>entry.customType==='mira.browser.cancelled-delivery.v1' &&
       entry.data?.projectionEntryId===projection.entryId && Array.isArray(entry.data.browserTail))) continue;
   if(node.parentId!==row.parentId)fail();
   observeCancelledDelivery(manager,projection,message);
  }
 }
}
