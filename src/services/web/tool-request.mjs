// One admitted search/effect/receipt. llama's supported MCP transport serializes
// RPCs, so each private status check is nonblocking: the explicit UI command
// must remain admissible. These checks never repeat a Google request.
import { setTimeout as delay } from 'node:timers/promises';
import { finishSystemSearch } from './system-browser-request.mjs';
export function createWebToolRequest(request, openBrowser) {
  const turns = new WeakMap();
  let lastSearch = Promise.resolve();
  async function run(body, options) {
    let turn, cacheKey;
    if (!options && body.tool === 'web_search_web' && body.searchTurn && typeof body.params?.query === 'string') {
      turn = turns.get(body.searchTurn);
      if (!turn) { turn = { results:new Map() }; turns.set(body.searchTurn, turn); }
      cacheKey = JSON.stringify([body.params.query.trim(), body.params.maxResults ?? 5]);
      if (turn.results.has(cacheKey)) return turn.results.get(cacheKey);
      if (turn.blocked) return turn.blocked;
    }
    const signal = options?.signal ?? body.signal;
    const response = await request({ tool: body.tool, params: body.params }, { signal });
    if (options) return response;
    const result = await response.json();
    const job = body.tool === 'web_search_web' && /^MIRA_SYSTEM_SEARCH \[([a-f0-9-]{36})\]$/.exec(result.error);
    if (job) {
      const response = await finishSystemSearch({request, id:job[1], openBrowser, turn, signal});
      if (turn && (!response.error || response.error === 'The browser search was closed.')) {
        if (turn.results.size >= 64) turn.results.delete(turn.results.keys().next().value);
        turn.results.set(cacheKey,response);
      }
      return response;
    }
    if (body.tool !== 'web_search_web' || (!openBrowser && typeof body.onSearchVerification !== 'function')) return result;
    const id = /MIRA_WEB_SEARCH_BLOCKED \[([0-9a-f-]{36})\]:/.exec(typeof result.error === 'string' ? result.error : '')?.[1];
    if (!id) return result;
    if (openBrowser) {
      // A mismatched service must never open an app-private search profile.
      const cleanup = {signal:AbortSignal.timeout(5000)};
      for (const action of ['cancel', 'result']) {
        const reply = await request({tool:'web_browser_control',params:{action,verificationId:id}}, cleanup);
        await reply.body?.cancel();
      }
      return {error:'Restart HACCU Desktop to connect web search to your default browser.'};
    }
    body.onSearchVerification(id);
    const waiting = AbortSignal.any([signal, AbortSignal.timeout(300000)].filter(Boolean));
    try {
      for (;;) {
        waiting.throwIfAborted();
        const completed = await request({ tool: 'web_browser_control', params: { action: 'result', verificationId: id } }, { signal: waiting });
        const value = await completed.json();
        if (value.plain_text_response !== JSON.stringify({ verificationPending: id })) return value;
        await delay(300, undefined, { signal: waiting });
      }
    } catch (error) {
      // Cancellation is joined through the same owner before the effect settles.
      const cleanup = { signal: AbortSignal.timeout(10000) };
      const response = await request({ tool: 'web_browser_control', params: { action: 'cancel', verificationId: id } }, cleanup);
      await response.body?.cancel();
      const final = await request({ tool: 'web_browser_control', params: { action: 'result', verificationId: id } }, cleanup);
      await final.body?.cancel();
      throw error;
    }
  }
  return (body,options) => {
    if (options || body.tool !== 'web_search_web' || (!openBrowser && !body.searchTurn)) return run(body,options);
    const next = lastSearch.then(() => {
      body.signal?.throwIfAborted();
      return run(body,options);
    });
    lastSearch = next.catch(()=>{});
    return next;
  };
}
