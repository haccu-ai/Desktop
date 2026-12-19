import { randomUUID } from "node:crypto";
import { isReasoningLevel } from "./reasoning.mjs";
const failure = code => Object.assign(new Error(code), {code,status:409});
const bounded = (value,limit=512) => typeof value==="string" && value.length>0 && Buffer.byteLength(value)<=limit;
const revision = value => Number.isSafeInteger(value) && value>=0 || bounded(value);
const fields=["kind","incarnation","sessionKey","sessionGeneration","targetIdentity","targetRevision","preferenceRevision","model","reasoningLevel","C","M","systemPrompt","excludeReasoning"];

// One access slot per product-session binding. It owns no provider or session lease.
export function createOperationAccess(assertIncarnation) {
  if(typeof assertIncarnation!=="function") throw failure("MIRA_OPERATION_CAPTURE_INVALID");
  let active=null,retired=false;
  function ready() {assertIncarnation();if(retired)throw failure("MIRA_OPERATION_ACCESS_RETIRED");}
  function begin(capture,lease) {
    ready();if(active)throw failure("MIRA_OPERATION_BUSY");
    if(!capture || Object.keys(capture).length!==fields.length || fields.some(key=>!Object.hasOwn(capture,key)) ||
      !["preparation","semantic","branch_summary"].includes(capture.kind) ||
      !bounded(capture.incarnation) || !bounded(capture.sessionKey,4096) ||
      !Number.isSafeInteger(capture.sessionGeneration) || capture.sessionGeneration<0 ||
      !bounded(capture.targetIdentity,8192) || !capture.targetIdentity.startsWith("mt1.") ||
      !revision(capture.targetRevision) || !revision(capture.preferenceRevision) ||
      !capture.model || typeof capture.model!=="object" || !bounded(capture.model.provider) || !bounded(capture.model.id,4096) ||
      !isReasoningLevel(capture.reasoningLevel) ||
      !Number.isSafeInteger(capture.C) || capture.C<2 || !Number.isSafeInteger(capture.M) || capture.M<1 || capture.M>=capture.C ||
      typeof capture.systemPrompt!=="string" || capture.kind!=="preparation" && !capture.systemPrompt.trim() ||
      typeof capture.excludeReasoning!=="boolean" || typeof lease?.assertCurrent!=="function" ||
      typeof lease?.track!=="function" || typeof lease?.markCleanupDebt!=="function" || !(lease.signal instanceof AbortSignal)) throw failure("MIRA_OPERATION_CAPTURE_INVALID");
    lease.assertCurrent();lease.signal.throwIfAborted();
    const controller=new AbortController(),signal=AbortSignal.any([lease.signal,controller.signal]);
    const pending=new Set();let closing,cleanupDebt,reportDebt;
    const debtReported=new Promise(resolve=>{reportDebt=resolve;});
    const token={};
    function assertCurrent() {
      ready();if(active?.token!==token)throw failure("MIRA_OPERATION_STALE");
      signal.throwIfAborted();lease.assertCurrent();
    }
    // Cancellation stops effects, while the same held lease must still join
    // Pi persistence and publish its actual outcome. Retirement/staleness/debt
    // continue to fence settlement; this capability cannot dispatch new work.
    function assertSettlement() {
      ready(); if(active?.token!==token || cleanupDebt)throw failure("MIRA_OPERATION_STALE");
      (lease.assertSettlement ?? lease.assertCurrent)();
    }
    function trackSettlement(value) {
      assertSettlement();if(!value || typeof value.then!=="function")throw failure("MIRA_OPERATION_TASK_INVALID");
      const promise=Promise.resolve(value);pending.add(promise);
      promise.then(()=>pending.delete(promise),()=>pending.delete(promise));
      (lease.trackSettlement ?? lease.track)(promise);return promise;
    }
    function track(value) {
      assertCurrent();if(!value || typeof value.then!=="function")throw failure("MIRA_OPERATION_TASK_INVALID");
      const promise=Promise.resolve(value);pending.add(promise);
      promise.then(()=>pending.delete(promise),()=>pending.delete(promise));
      try {lease.track(promise);} catch(error) {controller.abort(error);throw error;}
      return promise;
    }
    function markCleanupDebt(cause) {
      if(active?.token!==token)throw failure("MIRA_OPERATION_STALE");
      if(cleanupDebt)return;
      cleanupDebt=Object.assign(failure("MIRA_OPERATION_CLEANUP_REQUIRED"),{cause,cleanupDebt:true});
      reportDebt();controller.abort(cleanupDebt);
      try {lease.markCleanupDebt(cleanupDebt);}
      catch(error) {cleanupDebt=new AggregateError([cleanupDebt,error],"MIRA_OPERATION_CLEANUP_REQUIRED");}
    }
    const operation=Object.freeze({...capture,operationId:randomUUID(),deadlineAtMonotonic:null,signal,assertCurrent,assertSettlement,track,trackSettlement,markCleanupDebt});
    const scope=Object.freeze({operation,
      abort(reason=failure("MIRA_OPERATION_ABORTED")) {if(active?.token===token)controller.abort(reason);},
      close() {
        if(!closing)closing=Promise.resolve().then(async()=>{
          while(pending.size){if(cleanupDebt)throw cleanupDebt;await Promise.race([Promise.allSettled([...pending]),debtReported]);}
          if(cleanupDebt)throw cleanupDebt;
          if(active?.token===token)active=null;
        });
        return closing;
      },
    });
    active={token,scope};return scope;
  }
  return Object.freeze({begin,
    requireCurrent() {
      ready();if(!active)throw failure("MIRA_OPERATION_MISSING");
      const operation=active.scope.operation;operation.assertCurrent();return operation;
    },
    retire() {retired=true;if(!active)return Promise.resolve();active.scope.abort(failure("MIRA_OPERATION_ACCESS_RETIRED"));return active.scope.close();},
  });
}
