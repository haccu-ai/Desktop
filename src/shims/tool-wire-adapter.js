/* Nonvisual prefix before exact bootstrap; finish() is its synchronous suffix. */
(() => {
  'use strict';
  const parser = globalThis.__miraToolWireParser;
  if (!parser) throw new Error('Tool wire parser missing');
  delete globalThis.__miraToolWireParser;
  // C-R7: the browser turn-path helper loads before this adapter; capture once.
  const turnPath = globalThis.__miraBrowserTurnPath;
  delete globalThis.__miraBrowserTurnPath;
  const raw = window.fetch.bind(window), runs = new Map();
  const names = new Set(globalThis.__miraToolWireNames || []);
  delete globalThis.__miraToolWireNames;
  let provisional = 0, timer, observeContinuation, finished = false;
  const now = () => Math.floor(performance.now());
  const chat = path => path.endsWith('/v1/chat/completions');
  const { boundedText, bodyOf, pathOf, signalOf, headersOf } = parser;
  function schedule() {
    clearTimeout(timer); timer = undefined;
    let nearest = Infinity;
    for (const run of runs.values()) if (!run.retired && run.deadline !== null) nearest = Math.min(nearest, run.deadline);
    if (nearest !== Infinity) timer = setTimeout(expire, Math.min(2147483647, Math.max(0, nearest - now())));
  }
  function retire(run, reason) {
    if (run.retired) return;
    run.retired = true; runs.delete(run.token);
    run.lastContinuation?.resolve(false); run.controller.abort();
    for (const cleanup of run.abortCleanups) cleanup();
    run.abortCleanups.clear(); schedule();
    // Local authority ends synchronously. Failed/unavailable transport does not revive it.
    void raw('/_runtime/turns/cancel', { method:'POST', headers:{'content-type':'application/json','x-conversation-id':run.conversationId,'x-turn-token':run.token}, body:JSON.stringify({reason}), keepalive:true })
      .then(response => response.body?.cancel()).catch(() => {});
  }
  // A waiting tool group has no resumable SSE reader and its invocation state
  // lives in this page. Retire it when that page leaves; live streams retain
  // their existing read-only reconnect behavior.
  window.addEventListener?.('pagehide', () => {
    for (const run of [...runs.values()]) if (!run.streaming) {
      globalThis.__miraBrowserCancellation?.abandon(run.conversationId, run.segmentPath.outputAssistantId);
      retire(run, 'tool_page_left');
    }
  });
  function expire() {
    for (const run of [...runs.values()]) if (run.deadline !== null && now() >= run.deadline) retire(run, 'tool_handoff_expired');
    schedule();
  }
  function current(run, signal) {
    expire(); signal?.throwIfAborted();
    if (run.retired || runs.get(run.token) !== run) throw new Error('Tool run retired');
  }
  function attachAbort(run, signal) {
    if (!signal) return () => {};
    const stop = () => retire(run, 'browser_abort');
    const cleanup = () => { signal.removeEventListener('abort',stop); run.abortCleanups.delete(cleanup); };
    run.abortCleanups.add(cleanup);
    if (signal.aborted) stop(); else signal.addEventListener('abort',stop,{once:true});
    return cleanup;
  }
  function failCandidates(candidates, reason) { for (const run of new Set(candidates)) retire(run,reason); throw new Error('Tool invocation identity conflict'); }
  async function observedFetch(input, init) {
    const path = pathOf(input);
    if (!chat(path)) return raw(input, init);
    expire();
    const headers = headersOf(input,init), signal = signalOf(input,init);
    const existing = runs.get(headers.get('x-turn-token'));
    if (!existing && runs.size + provisional >= 64) throw new Error('Tool run capacity exceeded');
    if (!existing) provisional++;
    let run = existing, response, cleanup = () => {};
    try {
      const timeout = existing?.timeout ?? parser.timing(headers, now);
      if (existing) current(existing,signal); else signal?.throwIfAborted();
      const request = await bodyOf(input,init);
      if (existing) current(existing,signal); else signal?.throwIfAborted();
      response = await raw(input,{...init,signal:existing ? AbortSignal.any([existing.controller.signal, ...(signal ? [signal] : [])]) : signal});
      const token = response.headers.get('x-turn-token'), conversationId = headers.get('x-conversation-id');
      if (!response.ok || !token || !conversationId) { if (existing) retire(existing,'continuation_rejected'); return response; }
      if (existing && (token !== existing.token || conversationId !== existing.conversationId)) throw new Error('Run identity changed');
      if (!existing && runs.has(token)) throw new Error('Duplicate run identity');
      const snapshot = request?.__mira_browser_path_v1;
      run = existing || {token,conversationId,model:request?.model,timeout,calls:[],retired:false,deadline:null,continuing:false,streaming:false,abortCleanups:new Set(),controller:new AbortController(),lastContinuation:null,
        // C-R7: the original wire identity stays run.conversationId; the browser facts are separate.
        browserConversationId:snapshot?.conversationId ?? null, triggerUserId:snapshot?.triggerUserId ?? null,
        segmentPath:parser.segmentPathOf(snapshot), segmentId:null, coordinatorId:null};
      if (!existing) run.canSteer = response.headers.get('x-mira-steering') === 'tool-boundary';
      runs.set(token,run); cleanup = attachAbort(run,signal); current(run,signal);
      // C-R7: the response's segment identity and live metadata precede the pump.
      run.segmentId = response.headers.get('x-mira-stream-id');
      run.coordinatorId = response.headers.get('x-mira-coordinator-id');
      const livePath = request?.__mira_live_browser_path_v1;
      if (livePath) run.segmentPath = parser.segmentPathOf(livePath);
      run.streaming = true; run.deadline = null; schedule();
      if (!response.body) throw new Error('Tool response body missing');
      const providerFailures = run.providerFailures ??= new Map();
      const reader = parser.createReader(response.headers.get('content-type'), progress => {
        if (run.retired || run.controller.signal.aborted || signal?.aborted) return;
        run.progress = { ...progress, runToken: run.token, conversationId: run.browserConversationId };
        window.dispatchEvent(new CustomEvent('mira-generation-progress', {detail:run.progress}));
      }, failure => providerFailures.set(failure.personaId, failure));
      const sse = String(response.headers.get('content-type')).toLowerCase().includes('text/event-stream');
      const source = response.body.getReader();
      const pump = { deliveredBytes: 0, settled: false, busy: false, recoveryUsed: false };
      let recoverySource = null;
      const abortedNow = () => run.controller.signal.aborted || (signal ? signal.aborted : false);
      const releaseSource = () => { try { source.cancel().catch(() => {}); } catch {} try { recoverySource?.cancel().catch(() => {}); } catch {} };
      run.abortCleanups.add(releaseSource);
      function finishSegment(controller) {
        if (pump.settled) return;
        try {
          // R04-Q: terminal/group validation completes before the settled flag,
          // cleanup release or source lock release.
          run.calls = reader.end(); // T05: publish the normalized group before EOF.
          const terminalReason = reader.getTerminalReason();
          // C-R7: capture immutable scalar IDs before the finished browser run is deleted.
          const ackPath = livePath ? { ...run.segmentPath } : null;
          const ackCoordinatorId = run.coordinatorId;
          if (!run.calls.length) { run.retired = true; runs.delete(run.token); }
          else {
            const deadline = now() + run.timeout + 60000;
            if (!Number.isSafeInteger(deadline)) throw new Error('Invalid tool deadline');
            run.deadline = deadline;
          }
          // This verified continuation bypasses the first-response observer.
          if (livePath && run.calls.length) observeContinuation?.(run.conversationId, run.token, run.calls);
          pump.settled = true; run.abortCleanups.delete(releaseSource);
          try { source.releaseLock(); } catch {}
          try { recoverySource?.releaseLock(); } catch {}
          run.lastContinuation = null; run.streaming = false;
          // Stop must still reach the run while the vendor waits for tool
          // permission, before any effect/continuation fetch has started.
          run.waitingAbortCleanup?.();
          run.waitingAbortCleanup = run.calls.length ? cleanup : null;
          if (!run.calls.length) cleanup();
          schedule();
          controller.close();
          if (!run.calls.length) for (const failure of providerFailures.values()) {
            window.dispatchEvent(new CustomEvent("mira-provider-failure", {detail:{...failure, conversationId:run.browserConversationId}}));
          }
          // C-R7: only a final stop in a live continuation response schedules the receipt.
          if (ackPath && terminalReason === 'stop' && typeof turnPath?.acknowledge === 'function') {
            void turnPath.acknowledge({ path: ackPath, coordinatorId: ackCoordinatorId, fetch: raw }).catch(() => {});
          }
        } catch (error) { failPump(controller, error); }
      }
      function failPump(controller, error) {
        if (pump.settled) return; pump.settled = true; run.abortCleanups.delete(releaseSource);
        try { source.releaseLock(); } catch {} try { recoverySource?.releaseLock(); } catch {}
        cleanup(); retire(run, 'assistant_stream_failed');
        try { controller.error(error ?? new Error('Tool assistant stream failed')); } catch {}
      }
      // C-R6: exactly one read-only GET recovery at the exact delivered byte offset.
      async function recover(controller) {
        const url = `/v1/stream?conv_id=${encodeURIComponent(run.conversationId)}&from=${pump.deliveredBytes}`;
        const recoveryHeaders = new Headers(headers);
        recoveryHeaders.delete('content-type'); recoveryHeaders.delete('content-length');
        recoveryHeaders.set('x-turn-token', run.token);
        if (run.segmentId !== null) recoveryHeaders.set('x-mira-stream-id', run.segmentId);
        const recoverySignal = AbortSignal.any([run.controller.signal, ...(signal ? [signal] : [])]);
        let recovered;
        try { recovered = await raw(url, { method: 'GET', headers: recoveryHeaders, signal: recoverySignal }); }
        catch (error) { if (abortedNow()) { cleanup(); retire(run, 'browser_abort'); } failPump(controller, error); return; }
        if (recovered.status !== 200 || !String(recovered.headers.get('content-type')).toLowerCase().includes('text/event-stream')
          || recovered.headers.get('x-turn-token') !== run.token
          || (run.segmentId !== null && recovered.headers.get('x-mira-stream-id') !== run.segmentId)
          || (run.coordinatorId !== null && recovered.headers.get('x-mira-coordinator-id') !== run.coordinatorId)) {
          try { await recovered.body?.cancel(); } catch {}
          failPump(controller, new Error('Tool stream recovery rejected')); return;
        }
        // R04-R: keep the replay reader as the pump source; each downstream
        // pull reads only the current demanded chunk (same parser/counter).
        const recSource = recovered.body?.getReader();
        if (!recSource) { failPump(controller, new Error('Tool stream recovery body missing')); return; }
        recoverySource = recSource;
        pump.recoveryUsed = true;
        // C-R6: the pull that detected the drop is still owed to a pending
        // downstream read, and a pull that settles without enqueueing does not
        // re-prime the stream's demand loop. Satisfy that read with a zero-byte
        // chunk so the next demanded pull drains the replay reader; no replay
        // byte is delivered ahead of demand.
        try { controller.enqueue(new Uint8Array(0)); } catch {}
      }
      // C-R6: one demand-driven pull loop around the same parser instance; the
      // returned wrapper remains one continuous Response for frozen bootstrap.
      const output = new ReadableStream({
        async pull(controller) {
          if (pump.settled || pump.busy) return;
          pump.busy = true;
          try {
            let part;
            try { part = await (recoverySource ?? source).read(); }
            catch (error) {
              if (reader.isComplete()) return finishSegment(controller); // trailing read failure after completion
              if (sse && !abortedNow() && !pump.recoveryUsed) { pump.recoveryUsed = true; return recover(controller); }
              if (abortedNow()) { cleanup(); retire(run, 'browser_abort'); }
              return failPump(controller, error);
            }
            try {
              if (part.done) {
                if (sse) {
                  if (reader.isComplete()) return finishSegment(controller);
                  if (!abortedNow() && !pump.recoveryUsed) { pump.recoveryUsed = true; return recover(controller); }
                  if (abortedNow()) { cleanup(); retire(run, 'browser_abort'); }
                  return failPump(controller, new Error('Tool assistant stream incomplete'));
                }
                return finishSegment(controller); // bounded JSON, never reconnected
              }
              current(run, signal);
              reader.push(part.value);
              controller.enqueue(part.value);
              pump.deliveredBytes += part.value.byteLength;
            } catch (error) {
              failPump(controller, error);
            }
          } finally { pump.busy = false; }
        },
        cancel() {
          if (pump.settled) return;
          pump.settled = true; run.abortCleanups.delete(releaseSource);
          cleanup(); retire(run, 'assistant_stream_failed');
          releaseSource();
        },
      });
      return new Response(output,{status:response.status,statusText:response.statusText,headers:response.headers});
    } catch (error) {
      cleanup(); if (run) retire(run,'assistant_stream_failed');
      try { await response?.body?.cancel(); } catch {}
      throw error;
    } finally { if (!existing) provisional--; }
  }
  // Stock knows the chat and call ID at permission time, but its later
  // fetch normally contains only name and arguments. Never guess by recency.
  const toolIntent = new WeakMap();
  globalThis.__miraCommandProgress = signal => parser.commandProgress(toolIntent,signal,
    detail => window.dispatchEvent(new CustomEvent("mira-command-progress",{detail})));
  const preparedSearches = new WeakSet();
  const safeReads = new Set(['web_search_web','documents_read_document','documents_list_documents','search_project_sources']);
  // Stock requests one permission at a time, even for same-name calls.
  // Keep only the current card identity. This grants no execution authority.
  // Replay only live measurements on tab return. Retirement removes the run.
  globalThis.__miraActiveProgress = id => {
    for (const run of runs.values()) if (id && run.browserConversationId === id && run.progress) return {...run.progress};
  };
  globalThis.__miraCanSteer = (chat, assistant) => [...runs.values()].some(run =>
    run.canSteer && !run.retired && !run.controller.signal.aborted && run.browserConversationId === chat &&
    run.segmentPath.outputAssistantId === (typeof assistant === "number" ? "n:" : "s:") + assistant);
  const hostCards = new Map();
  globalThis.__miraPendingHostCall = (chat, name) => {
    const card = hostCards.get(chat);
    return card?.name === name && !card.signal?.aborted ? card.callId : null;
  };
  globalThis.__miraWithWebPermission = async (conversationId, callId, name, ask, signal) => {
    const web = name === 'web_search_web' || name === 'web_fetch_web_page';
    if (signal) toolIntent.delete(signal);
    if (name?.startsWith("host_")) {
      if (!conversationId || !callId || hostCards.has(conversationId)) return null;
      hostCards.set(conversationId, {name, callId, signal});
      try { return await ask(); }
      finally { hostCards.delete(conversationId); }
    }
    if (!web && !safeReads.has(name) && name!=="seam_command") return ask();
    expire();
    const matches = [...runs.values()].filter(run => !run.streaming && run.browserConversationId === conversationId
      && run.calls.some(call => call.id === callId && call.name === name && !call.effect));
    if (matches.length !== 1) return name==="seam_command" ? ask() : null; // No permission: stock records a failed result, never a dispatch.
    const [run] = matches;
    const call = run.calls.find(c => c.id === callId && c.name === name);
    if (signal && (safeReads.has(name) || name==="seam_command")) toolIntent.set(signal, {run,call});
    if (!web) return ask();
    current(run,signal);
    // Keep interactive sign-in in the existing human-wait phase, before
    // stock starts its MCP request clock or a short-lived claim is minted.
    const allowed = JSON.parse(localStorage.getItem("LlamaUi.alwaysAllowedTools") || "[]").includes(`server:${name}`);
    const prepare = name === 'web_search_web' && globalThis.__miraPrepareGoogleSearch;
    if (allowed && !prepare) return 'once';
    return withWebWait(run,callId,signal,async () => {
      const decision = allowed ? 'once' : await ask();
      if (prepare && decision && decision !== 'deny') {
        await prepare(run.controller.signal);
        preparedSearches.add(call);
      }
      return decision;
    });
  };
  async function withWebWait(run,callId,signal,action) {
    const waiting = async value => {
      const response = await raw('/_runtime/web-tool-permission', {method:'POST', signal,
        headers:{'content-type':'application/json','x-conversation-id':run.conversationId,'x-turn-token':run.token},
        body:JSON.stringify({callId, waiting:value})});
      if (!response.ok) throw new Error('Web permission is no longer current');
      await response.body?.cancel();
    };
    const cleanup = attachAbort(run,signal);
    try {
      await waiting(true);
      current(run,signal);
      const remaining = run.deadline - now();
      run.deadline = null; schedule();
      const result = await action();
      current(run,signal);
      await waiting(false);
      run.deadline = now() + Math.max(0, remaining); schedule();
      return result;
    } catch (error) {
      retire(run,'browser_abort');
      throw error;
    } finally { cleanup(); }
  }
  window.fetch = observedFetch;
  globalThis.__miraToolWireInstall = Object.freeze({ finish(observer) {
    if (finished) throw new Error('Tool wire installed twice'); finished = true;
    observeContinuation = observer;
    const frozenFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const path = pathOf(input);
      const connection = /^\/_runtime\/mcp\/(p[a-f0-9]{16})$/.exec(path)?.[1];
      if (!connection && !['/tools','/_runtime/mcp'].includes(path) && !chat(path)) return frozenFetch(input,init);
      const payload = await bodyOf(input,init);
      if (!payload) return frozenFetch(input,init);
      const continuation = chat(path) && payload.messages?.at(-1)?.role === 'tool';
      const name = path === '/tools' ? payload.tool : payload.method === 'tools/call' ? payload.params?.name : null;
      if (!continuation && !(connection ? typeof name === "string" && name.startsWith("mcp__"+connection+"__") : names.has(name))) return frozenFetch(input,init);
      expire();
      if (continuation) {
        const first = payload.messages.findLastIndex(message => message.role === 'assistant' && Array.isArray(message.tool_calls));
        const assistant = payload.messages[first], results = payload.messages.slice(first+1);
        const group = parser.complete(assistant?.tool_calls || []), key = parser.groupKey(group);
        const owner = headersOf(input,init).get('x-conversation-id');
        const matches = [...runs.values()].filter(run => (!owner || !run.browserConversationId || owner === run.browserConversationId || owner === run.conversationId)
          && !run.retired && (run.lastContinuation?.groupKey === key || (!run.streaming && parser.groupKey(run.calls) === key)));
        if (matches.length !== 1) return failCandidates(matches,'ambiguous_continuation');
        const run = matches[0], signal = signalOf(input,init); current(run,signal);
        if (!group.length || results.length !== group.length || results.some((result,i) => result.role !== 'tool' || result.tool_call_id !== group[i].id)) return failCandidates([run],'invalid_continuation');
        // Stock records a refused dispatch as a failed result. Only a
        // uniquely matched, server-validated group can resume answer-only.
        const outcomes = payload.__mira_stock_tool_outcomes_v1;
        if (run.finishWithResults || Array.isArray(outcomes) && outcomes.slice(-group.length).some((item,index) =>
            item?.isError === true && item.toolCallId === group[index].id && (run.calls[index]?.recovering ||
            (!run.calls[index]?.effect && typeof item.rawResult === 'string' && item.rawResult.endsWith('Tool invocation identity conflict')))))
          payload.__mira_final_answer_v1 = true;
        const resultKey = parser.canonical({group:group.map(({id,name,args}) => ({id,name,args})),results});
        // C-R7: the header carries the browser conversation ID, never the scoped wire identity.
        const headers = headersOf(input,init); headers.set('content-type','application/json');headers.set('x-conversation-id',run.conversationId);headers.set('x-turn-token',run.token);headers.set('X-Mira-Browser-Conversation-Id',run.browserConversationId ?? run.conversationId);headers.set('x-stock-mcp-timeout-ms',String(run.timeout));
        payload.model = run.model;delete payload.__mira_browser_path_v1;delete payload.__mira_stock_source_message_ids_v1;
        const requestSignal = AbortSignal.any([run.controller.signal, ...(signal ? [signal] : [])]);
        const cleanup = attachAbort(run,signal);
        if (run.lastContinuation) {
          try {
            // C-R7: a matching duplicate reuses the saved metadata byte-for-byte.
            if (payload.__mira_live_browser_path_v1 !== undefined && parser.canonical(payload.__mira_live_browser_path_v1) !== run.lastContinuation.metadataKey) return failCandidates([run],'conflicting_continuation');
            if (run.lastContinuation.groupKey !== key || run.lastContinuation.resultKey !== resultKey) return failCandidates([run],'conflicting_continuation');
            payload.__mira_live_browser_path_v1 = run.lastContinuation.metadata;
            const accepted = await run.lastContinuation.gate; current(run,requestSignal);
            if (!accepted) throw new Error('Tool continuation not accepted');
            const acknowledgment = await raw(input,{...init,headers,body:JSON.stringify(payload),signal:requestSignal});
            if (acknowledgment.status !== 204) {
              try { await acknowledgment.body?.cancel(); } catch {}
              throw new Error('Duplicate continuation was not acknowledged');
            }
            return acknowledgment;
          } catch (error) { retire(run,'duplicate_continuation_failed');throw error; }
          finally { cleanup(); }
        }
        // C-R7: capture the live browser path before issuing the first continuation POST.
        if (typeof turnPath?.captureContinuation !== 'function') { retire(run, 'browser_turn_path_missing'); throw new Error('Browser turn path missing'); }
        const livePath = await turnPath.captureContinuation({ wireId: run.conversationId, browserConversationId: run.browserConversationId, previousAssistantId: run.segmentPath.outputAssistantId,
          triggerUserId: run.triggerUserId, calls: group.map(({id,name,args}) => ({id,name,arguments:args})), messages: payload.messages, signal: requestSignal });
        current(run, requestSignal);
        payload.__mira_live_browser_path_v1 = livePath;
        let resolve;
        const gate = new Promise(done => { resolve = done; });
        const record = {groupKey:key,resultKey,metadata:livePath,metadataKey:parser.canonical(livePath),gate,resolve};
        run.lastContinuation = record; run.continuing = true;
        try {
          const response = await observedFetch(input,{...init,headers,body:JSON.stringify(payload),signal:requestSignal});
          current(run,requestSignal);
          if (!response.ok || response.status === 204) throw new Error('Initial continuation was not accepted');
          // Presentation only, after the server has accepted the receipts.
          // A duplicate acknowledgement never reaches this branch.
          parser.commandResults(group,outcomes,run.browserConversationId,
            detail=>window.dispatchEvent(new CustomEvent("mira-command-result",{detail})),
            detail=>window.dispatchEvent(new CustomEvent("mira-workspace-written",{detail})));
          resolve(true); return response;
        } catch (error) { resolve(false);retire(run,'continuation_failed');throw error; }
        finally { run.continuing = false;cleanup(); }
      }
      const args = path === '/tools' ? payload.params ?? {} : payload.params?.arguments ?? {};
      const encoded = parser.canonical(args);
      const sourceSignal = signalOf(input,init);
      const intent = name==="seam_command" ? undefined : toolIntent.get(sourceSignal);
      const eligible = call => !call.effect && call.name === name && parser.canonical(call.args) === encoded;
      const matches = [...runs.values()].filter(run => !run.retired && !run.streaming && !run.continuing && run.calls.some(eligible));
      // Retry the lookup once, not the effect. The same signal, live run,
      // exact call object and arguments must all still agree. No new claim
      // for a consumed call; no cancellation of unrelated matching chats.
      const run = intent ? matches.find(candidate => candidate === intent.run)
        : matches.length === 1 ? matches[0] : null;
      const selected = run?.calls.find(eligible);
      if (!selected || (intent && selected !== intent.call)) throw new Error('Tool invocation identity conflict');
      const signal = AbortSignal.any([run.controller.signal, ...(sourceSignal ? [sourceSignal] : [])]);
      current(run,signal);selected.effect = true;
      const cleanup = attachAbort(run,signal), headers = headersOf(input,init);
      headers.delete('x-mira-tool-recovery');
      headers.set('content-type','application/json');headers.set('x-conversation-id',run.conversationId);headers.set('x-turn-token',run.token);
      try {
        if (name === 'web_search_web' && !preparedSearches.has(selected) && globalThis.__miraPrepareGoogleSearch) {
          await withWebWait(run,selected.id,signal,()=>globalThis.__miraPrepareGoogleSearch(signal));
        }
        current(run,signal);
        const claimed = await raw('/_runtime/tool-claims',{method:'POST',headers,body:JSON.stringify({name,arguments:args}),signal});
        if (!claimed.ok) { try { await claimed.body?.cancel(); } catch {} throw new Error('Tool claim rejected'); }
        const value = parser.parseJson(await boundedText(claimed.body));
        if (typeof value.claim !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.claim)) throw new Error('Tool claim malformed');
        current(run,signal);
        if (path === '/tools') headers.set('x-invocation-claim',value.claim);
        else payload.params._meta = {...payload.params._meta,invocationClaim:value.claim};
        if (name === 'search_project_sources' && args.scope === 'threads')
          payload.params._meta.threadHeaders = await turnPath.threadHeaders();
        const body = JSON.stringify(payload);
        let response;
        try { response = await raw(input,{...init,headers,body,signal}); }
        catch (failure) {
          current(run,signal);
          if (failure?.name !== 'TypeError') throw failure;
          // Lost transport, not a new operation. The owner alone can return
          // this claim's recorded result or execute an unstarted safe read.
          // MCP can report failure inside HTTP 200. Use stock’s decoded outcome.
          selected.recovering = true;
          const recovery = new Headers(headers);
          recovery.set('x-mira-tool-recovery','1');
          response = await raw(input,{...init,headers:recovery,body,signal});
          current(run,signal);
          if (response.headers.get('x-mira-recovery-status') === 'not-dispatched') run.finishWithResults = true;
          if (!response.ok) {
            try { await response.body?.cancel(); } catch {}
            run.finishWithResults = true;
            throw new Error('Tool invocation identity conflict');
          }
        }
        const verificationId = response.headers.get('x-mira-search-verification');
        if (name === 'web_search_web' && verificationId && !signal.aborted) window.dispatchEvent(new CustomEvent('mira-search-verification-required', {detail:{verificationId,turnToken:run.token,signal}}));
        return response;
      } catch (error) { if (!run.finishWithResults) retire(run,'effect_transport_failed');throw error; }
      finally { cleanup(); }
    };
  }});
})();
