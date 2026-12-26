import { guardProviderPayload } from "./provider-payload-attempt.mjs";
import { projectRecallForSampling } from "../plugins/miracle/recall.mjs";
import { applyOperationSampling } from "./operation-sampling.mjs";
const installations = new WeakMap();
const failure = (code) => Object.assign(new Error(code), { code });
function requireFunction(fn) { if (typeof fn !== "function") throw failure("MIRA_STREAM_BINDING_INVALID"); }
export function requireCanonicalRequestModel(model, canonical) {
  if (model === canonical) return;
  if (!model || !canonical || typeof model !== "object" || typeof canonical !== "object") throw failure("MIRA_REQUEST_TARGET_MISMATCH");
  const keys = Reflect.ownKeys(canonical), actual = Reflect.ownKeys(model);
  if (keys.length !== actual.length || keys.some((key) => !Object.hasOwn(model, key) || (key !== "baseUrl" && !Object.is(model[key], canonical[key])))) throw failure("MIRA_REQUEST_TARGET_MISMATCH");
}

// One installation per actual AgentSession. No global current model or provider map.
export function installOperationStream({ session, operationAccess, requestContext, contextPolicy, onPromptProgress, observeNativeRequest, cacheReplay, samplingFor }) {
  const agent = session?.agent;
  if (!agent || installations.has(agent)) throw failure("MIRA_STREAM_BINDING_INVALID");
  for (const fn of [agent.streamFunction, operationAccess?.requireCurrent, requestContext?.getStore, requestContext?.run, contextPolicy?.admitFinalPayload]) requireFunction(fn);
  if (observeNativeRequest !== undefined) requireFunction(observeNativeRequest);
  const sdkStream = agent.streamFunction;
  const controller = new AbortController();
  const pending = new Set();
  let retiring = false, nativeCompactionActive = false, disposal;
  function current() {
    if (retiring) throw failure("MIRA_STREAM_BINDING_RETIRED");
    const operation = operationAccess.requireCurrent();
    requireFunction(operation?.assertCurrent); requireFunction(operation?.track);
    operation.assertCurrent(); operation.signal.throwIfAborted();
    if (operation.kind === "preparation") throw failure("MIRA_PREPARATION_INFERENCE_FORBIDDEN");
    return operation;
  }
  function register(operation) {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    // Register BEFORE invoking SDK auth/stream creation, not after its first await.
    promise.catch(() => {});
    operation.track(promise);
    pending.add(promise);
    promise.then(() => pending.delete(promise), () => pending.delete(promise));
    return { resolve, reject };
  }
  async function stream(model, context, options = {}) {
    const operation = current();
    requireCanonicalRequestModel(model, operation.model);
    const inherited = requestContext.getStore();
    if (inherited && (inherited.operationId !== operation.operationId || inherited.operation !== operation)) throw failure("MIRA_REQUEST_OPERATION_MISMATCH");
    if (inherited && !["semantic", "native_summary", "miracle_augmentation"].includes(inherited.kind)) throw failure("MIRA_REQUEST_OPERATION_MISMATCH");
    const kind = inherited?.kind === "miracle_augmentation" ? "miracle_augmentation" :
      nativeCompactionActive || operation.kind === "branch_summary" ? "native_summary" : "semantic";
    // Wrapping Pi's stream hides its runtime-auth marker. Pi then passes
    // pre-resolved summary credentials as explicit overrides, losing the
    // stored login's destination binding. Let the SDK runtime resolve them
    // on dispatch as on a normal turn (Pi #11520); never forward stale auth.
    if (kind === "native_summary") {
      const { apiKey, headers, env, ...requestOptions } = options;
      options = requestOptions;
    }
    // Pi, budget admission and any warm replay must see the same sampling context.
    if (kind === "semantic") context = projectRecallForSampling(operation.model, context);
    const signals = [operation.signal, controller.signal];
    if (inherited?.signal) signals.push(inherited.signal);
    if (options.signal) signals.push(options.signal);
    // Only the user's conversation turn is tuned, and only on the canonical operation target.
    const sampled = kind === "semantic" ? applyOperationSampling(operation.model, options, samplingFor) : options;
    const signal = AbortSignal.any(signals);
    signal.throwIfAborted();
    const request = Object.freeze({ operation, operationId: operation.operationId, kind, signal });
    const originalOptions = Object.freeze({ ...sampled });
    // Ask only our local server for prefill measurements. Pi remains the only SSE reader.
    const report = kind === "semantic" && operation.model.provider === "llama.cpp" && onPromptProgress;
    const progressOptions = report ? { async onProviderStreamEvent(chunk, model) {
      await sampled.onProviderStreamEvent?.(chunk, model);
      if (chunk?.prompt_progress && !signal.aborted) {
        try { operation.assertCurrent(); report(operation, chunk.prompt_progress); }
        catch { /* A retired turn or unavailable UI cannot affect inference. */ }
      }
    } } : {};
    const incomingPayload = options.onPayload;
    if (incomingPayload !== undefined) requireFunction(incomingPayload);
    let replaySource;
    const onPayload = async (payload, providerModel) => {
      operation.assertCurrent(); signal.throwIfAborted();
      requireCanonicalRequestModel(providerModel, operation.model);
      const replacement = incomingPayload === undefined ? undefined : await Reflect.apply(incomingPayload, options, [payload, providerModel]);
      operation.assertCurrent(); signal.throwIfAborted();
      const selected = replacement === undefined ? payload : replacement;
      const selectedPayload = report && selected?.stream === true ? { ...selected, return_progress: true } : selected;
      // llama owns parsing its model reasoning; Pi owns thinking kwargs/levels.
      const finalPayload = operation.model.provider === "llama.cpp" && operation.model.reasoning && operation.model.compat?.thinkingFormat === "chat-template"
        ? { ...selectedPayload, reasoning_format: "auto" } : selectedPayload;
      // The vendor ModelRuntime re-instantiates the model per request (shallow copy with the
      // resolved auth baseUrl). requireCanonicalRequestModel already proved field equality
      // (baseUrl-excluded), so the admission gate receives the canonical operation instance.
      const admitted = await contextPolicy.admitFinalPayload(finalPayload, operation.model, { operation, request, originalOptions, context, signal });
      operation.assertCurrent(); signal.throwIfAborted();
      replaySource?.admit();
      return admitted;
    };
    const observer = observeNativeRequest?.({ operation, kind, fetchFn: options.fetch ?? globalThis.fetch, onResponse: options.onResponse, signal });
    if (observer && (!Object.isFrozen(observer) || typeof observer.fetch !== "function" || typeof observer.onResponse !== "function" || typeof observer.finish !== "function")) throw failure("MIRA_STREAM_BINDING_INVALID");
    const lifetime = register(operation);
    try {
      return await requestContext.run(request, async () => {
        const sent = guardProviderPayload(model, context, { ...sampled, ...progressOptions, signal, onPayload, ...(observer ? { fetch: observer.fetch, onResponse: observer.onResponse } : {}) }, () => failure("MIRA_PAYLOAD_ADMISSION_DUPLICATE"));
        if (kind === "semantic" && !observer) replaySource = cacheReplay?.prepare(operation.model, context, sent, originalOptions);
        else cacheReplay?.invalidate();
        const resultStream = await Reflect.apply(sdkStream, agent, [operation.model, context, sent]);
        if (!resultStream || typeof resultStream.result !== "function" || typeof resultStream[Symbol.asyncIterator] !== "function") throw failure("MIRA_STREAM_RESULT_INVALID");
        // Pi result() observes its existing final promise; it does not consume events.
        Promise.resolve(resultStream.result()).then(async result => { replaySource?.finish(result); if (observer) await observer.finish(result); lifetime.resolve(result); }, cause => { replaySource?.finish(); lifetime.reject(cause); }).catch(lifetime.reject);
        return resultStream;
      });
    } catch (error) { replaySource?.finish(); lifetime.reject(error); throw error; }
  }
  agent.streamFunction = stream;
  const binding = {
    setNativeCompactionActive(value) {
      if (typeof value !== "boolean") throw failure("MIRA_STREAM_BINDING_INVALID");
      if (value) current();
      nativeCompactionActive = value;
    },
    async requestAugmentation(context, { assertCurrent }, signal) {
      requireFunction(assertCurrent);
      const operation = current(); assertCurrent();
      const now = performance.now();
      const parent = operation.deadlineAtMonotonic;
      if (parent !== null && (!Number.isFinite(parent) || parent < 0)) throw failure("MIRA_STREAM_BINDING_INVALID");
      const remaining = parent === null ? 120000 : Math.min(120000, parent - now);
      if (remaining <= 0) throw failure("MIRACLE_AUGMENTATION_DEADLINE");
      const deadlineAtMonotonic = now + remaining;
      const optional = new AbortController();
      const combined = AbortSignal.any([operation.signal, controller.signal, optional.signal, ...(signal ? [signal] : [])]);
      const request = Object.freeze({ operation, operationId: operation.operationId, kind: "miracle_augmentation", signal: combined });
      const lifetime = register(operation);
      const timer = setTimeout(() => optional.abort(failure("MIRACLE_AUGMENTATION_DEADLINE")), Math.ceil(remaining));
      try {
        return await requestContext.run(request, async () => {
          combined.throwIfAborted(); assertCurrent();
          const resultStream = await stream(operation.model, context, {
            maxTokens: Math.min(operation.M, operation.model.maxTokens), reasoning: operation.reasoningLevel,
            sessionId: session.sessionManager.getSessionId(), cacheRetention: "none", toolChoice: "auto", signal: combined,
            onPayload: agent.onPayload, onResponse: agent.onResponse,
          });
          const result = await resultStream.result();
          if (performance.now() >= deadlineAtMonotonic) optional.abort(failure("MIRACLE_AUGMENTATION_DEADLINE"));
          combined.throwIfAborted(); operation.assertCurrent(); assertCurrent();
          return result;
        });
      } finally { clearTimeout(timer); lifetime.resolve(); }
    },
    retire() { retiring = true; nativeCompactionActive = false; controller.abort(failure("MIRA_STREAM_BINDING_RETIRED")); },
    async quiesce() { while (pending.size) await Promise.allSettled([...pending]); },
    dispose() {
      if (!disposal) disposal = (async () => {
        binding.retire(); await binding.quiesce();
        if (agent.streamFunction !== stream) throw failure("MIRA_STREAM_BINDING_CHANGED");
        agent.streamFunction = sdkStream; installations.delete(agent);
      })();
      return disposal;
    },
  };
  installations.set(agent, binding);
  return Object.freeze(binding);
}
