import { guardProviderPayload } from "./provider-payload-attempt.mjs";
// Pi's public streamSimple boundary sees the model, context, options and new
// abort signal together. The later onPayload callback alone cannot identify a warm.
export function createSessionCacheReplay({ runtime, sessionId, status, assertCurrent, acquireUse }) {
  let source, permit, dispatch;
  const pending = new Set();
  const callbacks = new WeakSet();
  const invalid = () => { throw new Error("MIRA_CACHE_REPLAY_INVALID"); };
  function invalidate() {
    permit = undefined;
    source?.detach();
    source = undefined;
    dispatch?.abort();
  }
  function prepare(model, context, sent, original) {
    invalidate();
    callbacks.add(sent.onPayload);
    source = { model, context, sent, original, admitted: false };
    const current = source;
    const cancelled = () => { if (source === current) invalidate(); };
    sent.signal.addEventListener("abort", cancelled, {once:true});
    current.detach = () => sent.signal.removeEventListener("abort", cancelled);
    return {
      admit() { if (source === current) current.admitted = true; },
      finish(message) {
        current.detach();
        if (!message || ["error","aborted"].includes(message.stopReason)) cancelled();
      },
    };
  }
  function decision(event) {
    permit = event.action === "warm" && source?.admitted ? source : undefined;
    // No override: Pi alone decides whether and when to spend.
  }
  function streamSimple(model, context, options) {
    if (!callbacks.has(options?.onPayload)) return runtime.streamSimple(model, context, options);
    if (!source || options.onPayload !== source.sent.onPayload) invalid();
    if (options.signal === source.sent.signal) return runtime.streamSimple(model, context, options);
    const request = source;
    if (permit !== request || dispatch || status()?.state !== "refreshing" ||
        model !== request.model || context !== request.context || options.sessionId !== sessionId ||
        options.maxTokens !== 1 || options.disableContinuation !== true || options.maxRetries !== 0 ||
        !(options.signal instanceof AbortSignal)) invalid();
    permit = undefined;
    assertCurrent(model);
    const lease = acquireUse(model);
    const controller = new AbortController();
    dispatch = controller;
    const signal = AbortSignal.any([controller.signal, options.signal, lease.signal]);
    const check = () => {
      signal.throwIfAborted();
      if (source !== request) invalid();
      assertCurrent(model);
      lease.assertCurrent();
    };
    const warm = { ...options, signal, fetch: request.original.fetch,
      onResponse: request.original.onResponse,
      onPayload: async (payload, resolvedModel) => {
        check();
        const value = await request.original.onPayload?.(payload, resolvedModel);
        check();
        return value ?? payload;
      },
    };
    // Let the same live ModelRuntime resolve credentials for this dispatch.
    delete warm.apiKey;
    try {
      check();
      const result = runtime.streamSimple(model, context, guardProviderPayload(model, context, warm, () => new Error("MIRA_CACHE_REPLAY_INVALID")));
      const completed = result.result().then(message => { check(); return message; });
      const settled = completed.then(() => {}, () => {}).finally(() => {
        lease.release();
        pending.delete(settled);
        if (dispatch === controller) dispatch = undefined;
      });
      pending.add(settled);
      // Pi observes result() and alone appends usage. Do not let a late
      // successful transport result append to a cancelled or retired session.
      return new Proxy(result, { get(target, key) {
        if (key === "result") return () => completed;
        const member = Reflect.get(target, key, target);
        return typeof member === "function" ? member.bind(target) : member;
      } });
    } catch (error) { lease.release(); dispatch = undefined; throw error; }
  }
  // SDK services expect the public ModelRuntime interface. Forward to the
  // one shared runtime with its real receiver; no second registry or auth store.
  const view = new Proxy(runtime, { get(target, key) {
    if (key === "streamSimple") return streamSimple;
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  return { view, prepare, decision, invalidate, settle: () => Promise.all([...pending]) };
}
