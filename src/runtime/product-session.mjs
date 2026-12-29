import {abortPiSession,piSessionBusy} from "./pi-settlement.mjs";
import { createSessionCacheReplay } from "./session-cache-replay.mjs";
import { runContinuation, withAnswerBoundary } from "../plugins/conversation-product/continuation.mjs";
import { installContextPresentation } from "../plugins/conversation-product/reasoning.mjs";
import { createMiracleSessionBinding } from "../plugins/miracle/session-binding.mjs";
import { installOperationStream } from "./operation-stream.mjs";

const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const hostBuiltins = new Set(["read", "bash", "edit", "write", "grep", "find", "ls", "powershell"]);
const callable = (value) => { if (typeof value !== "function") fail("MIRA_PRODUCT_BINDING_INVALID"); };
const sameNames = (actual, expected) => actual.length === expected.length && new Set(actual).size === actual.length && actual.every(name => expected.includes(name));
function restoreToolMenu(session, toolNames) {
  if (!sameNames(session.getActiveToolNames(), toolNames)) {
    session.setActiveToolsByName(toolNames);
    if (!sameNames(session.getActiveToolNames(), toolNames)) fail("MIRA_PRODUCT_TOOL_INVENTORY_INVALID");
  }
}
// Pi restores the branch's last tool declarations. An append continuation
// deliberately had none; the binding's admitted inventory governs the next turn.
export async function navigateWithTools(session, toolNames, entryId, options) {
  const result = await session.navigateTree(entryId, options);
  restoreToolMenu(session, toolNames);
  return result;
}
export const controlledLoaderOptions = (extensionFactories = []) => ({
  noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  additionalExtensionPaths: [], additionalSkillPaths: [], additionalPromptTemplatePaths: [], additionalThemePaths: [],
  extensionFactories,
});
export function verifyControlledFactories(services, factories) {
  const result = services.resourceLoader.getExtensions();
  if (services.diagnostics.some(item => item.type === "error") || result.errors.length ||
    !sameNames(result.extensions.map(item => item.path), factories.map(item => `<inline:${item.name}>`))) fail("MIRA_SESSION_FACTORIES_INVALID");
}

// These are runtime adapters on the conversation factory, not plugin hooks.
export const sessionWrapperHooks = Object.freeze({
  warming: "cache_warming_decision", presentation: "session_compact",
});

// Composition only: conversation-product owns operation/session/prompt policy.
// All inputs are trusted owner capabilities; none is decoded from browser JSON.
export async function createProductSession({ modelRuntime, cwd, agentDir, sessionManager,
  model, thinkingLevel, settingsManager, conversation, tools, miracle, contextPolicy, samplingFor,
  assertRuntimeCurrent, assertTargetCurrent, acquireCacheUse, registerSession, unregisterSession,
  sessionServicesFactory, agentSessionFactory }) {
  for (const fn of [assertRuntimeCurrent, assertTargetCurrent, registerSession, unregisterSession, sessionServicesFactory,
    agentSessionFactory, conversation?.extensionFactory, conversation?.onSessionEvent,
    conversation?.onExtensionError, conversation?.abortCurrent, conversation?.operationAccess?.requireCurrent,
    conversation?.observeNativeRequest, tools?.extensionFactory, miracle?.registerBinding]) callable(fn);
  if (!sessionManager || sessionManager.isPersisted?.() !== true || !settingsManager || !model || !Object.isFrozen(tools.names) ||
    !Array.isArray(tools.names) || !sameNames(tools.names, [...new Set(tools.names)]) ||
    tools.names.some(name => typeof name !== "string" || !name.length || hostBuiltins.has(name) || name === "mira_context_snapshot")) fail("MIRA_PRODUCT_BINDING_INVALID");
  const toolNames = tools.names.filter(name => !tools.deferred?.includes(name));
  const nativeCompaction = settingsManager.getCompactionSettings(model);
  const nativeBranchSummary = settingsManager.getBranchSummarySettings();
  let session, stream, unsubscribe, miracleRegistration, presentation, retiring = false, disposal, aborting, abortError = null;
  const cacheReplay = createSessionCacheReplay({ runtime: modelRuntime, sessionId: sessionManager.getSessionId(),
    status: () => session?.cacheWarmingStatus, assertCurrent, acquireUse: acquireCacheUse });
  const pending = new Set();
  function track(promise) {
    pending.add(promise); promise.then(() => pending.delete(promise), () => pending.delete(promise)); return promise;
  }
  function assertCurrent() { assertRuntimeCurrent(); if (retiring) fail("MIRA_PRODUCT_SESSION_RETIRED"); }
  const memory = createMiracleSessionBinding({ ...miracle,
    getSession: () => session, getStreamCapability: () => stream,
    operationAccess: conversation.operationAccess, readIdentity: conversation.readIdentity,
    getContinuityAllowance: conversation.getContinuityAllowance,
  });
  // C-R4: the retained factory name wraps the owner factory and registers the
  // public compaction hook; the callback only executes after installation.
  const factories = [
    { name: "conversation-product-session", factory: async (pi) => {
      await conversation.extensionFactory(pi);
      pi.on(sessionWrapperHooks.warming, cacheReplay.decision);
      pi.on(sessionWrapperHooks.presentation, () => presentation.afterCompaction());
    } },
    { name: "miracle-session", factory: memory.extensionFactory },
    { name: "tool-handoff-session", factory: tools.extensionFactory },
  ];
  function abortNative() {
    cacheReplay.invalidate();
    if (!session) return Promise.resolve();
    if (aborting && session.isBashRunning) session.abortBash();
    if (!aborting) {
      aborting = track(abortPiSession(session));
      // R29 C4-F01: a failing native abort is retained as reportable cleanup
      // debt at quiesce instead of being swallowed; the rejection stays
      // handled in either outcome.
      aborting.then(() => { aborting = undefined; }, (cause) => { abortError ??= cause; aborting = undefined; });
    }
    return aborting;
  }
  let steeringOwner;
  function run(action) {
    assertCurrent();
    if (pending.size || piSessionBusy(session)) fail("MIRA_PRODUCT_SESSION_BUSY");
    const operation = conversation.operationAccess.requireCurrent(); operation.assertCurrent();
    // Register the complete SDK operation before any preparation/provider await.
    const work = Promise.resolve().then(async () => {
      assertCurrent(); operation.assertCurrent(); operation.signal.throwIfAborted();
      try {
        const result = await action(operation);
        assertCurrent(); operation.assertCurrent(); operation.signal.throwIfAborted();
        return result;
      } finally {
        if (steeringOwner === operation) {
          steeringOwner = undefined;
          session.agent.clearSteeringQueue();
        }
        stream.setNativeCompactionActive(false);
      }
    });
    track(work); operation.track(work); return work;
  }
  // C-R4: one presentation scope per semantic action; the primary error and
  // any end/ownership error are both preserved.
  function scoped(operation, mode, local, action) {
    presentation.begin(operation, { mode, local });
    let failed;
    return (async () => {
      try {
        // Keep discoveries for all tool continuations of one prompt only.
        if (mode === "prompt" && tools.deferred?.length) restoreToolMenu(session, toolNames);
        return await withAnswerBoundary(session, operation, action);
      }
      catch (error) { failed = error; throw error; }
      finally {
        try { presentation.end(operation); }
        catch (endError) { if (failed) throw new AggregateError([failed, endError], "MIRA_PRODUCT_PRESENTATION_END_FAILED"); throw endError; }
      }
    })();
  }
  const handle = Object.freeze({
    // Trusted composition getters, never serialized to HTTP or exposed to tools.
    get session() { return session; },
    get memory() { return memory; },
    get stream() { return stream; },
    get isRetiring() { return retiring; },
    prompt(text, options = {}, local) {
      if (typeof local !== "boolean") fail("MIRA_PRODUCT_PRESENTATION_INVALID");
      return run((operation) => scoped(operation, "prompt", local, () => session.prompt(text, { ...options, expandPromptTemplates: false })));
    },
    // Synchronous Pi core API: enqueue literal text before the tool-result
    // callback returns. No slash expansion, second run or async preflight gap.
    steer(operation, text) {
      assertCurrent();
      operation.assertCurrent();
      operation.signal.throwIfAborted();
      if (conversation.operationAccess.requireCurrent() !== operation || !session.isStreaming || !pending.size)
        fail("MIRA_PRODUCT_SESSION_BUSY");
      steeringOwner = operation;
      session.agent.steer({ role: "user", content: [{type:"text", text}], timestamp: Date.now() });
    },
    answerHandoff(content, local) {
      return run(operation => scoped(operation,"prompt",local,() => session.sendCustomMessage({
        customType:"mira.conference.handoff.v1",content,display:false
      },{triggerTurn:true})));
    },
    continue(options) {
      return run((operation) => scoped(operation, options.mode, options.local, () => runContinuation(session, operation, conversation.requestContext, options)));
    },
    compact(customInstructions) {
      return run(operation => compactForSubmission(session, customInstructions, operation));
    },
    // R03-F: narrow public-SDK wrappers; no raw session/settings object escapes.
    getContextUsage() { assertCurrent(); return session.getContextUsage(); },
    nativeContextSettings: Object.freeze({ compaction: nativeCompaction, branchSummary: nativeBranchSummary }),
    applyContextOverrides(overrides) { assertCurrent(); settingsManager.applyOverrides(overrides); },
    compactContext() { return run(() => session.compact()); },
    summarizeBranch(entryId, { customInstructions, replaceInstructions, label } = {}) {
      if (typeof entryId !== "string" || !entryId) fail("MIRA_PRODUCT_BRANCH_SUMMARY_INVALID");
      return run(() => navigateWithTools(session, toolNames, entryId, { summarize: true,
        ...(customInstructions !== undefined ? { customInstructions } : {}),
        ...(replaceInstructions !== undefined ? { replaceInstructions } : {}),
        ...(label !== undefined ? { label } : {}) }));
    },
    navigateTree(entryId) { return run(() => navigateWithTools(session, toolNames, entryId, { summarize: false })); },
    setModel(nextModel) { return run(() => session.setModel(nextModel)); },
    setThinkingLevel(level) {
      assertCurrent(); if (pending.size || !session.isIdle) fail("MIRA_PRODUCT_SESSION_BUSY");
      session.setThinkingLevel(level);
    },
    async suspendForBranchChange() {
      assertCurrent(); if (pending.size || !session.isIdle) fail("MIRA_PRODUCT_SESSION_BUSY");
      cacheReplay.invalidate(); await cacheReplay.settle();
      memory.suspendOptional(); await memory.quiesce(); await stream.quiesce(); assertCurrent();
    },
    resumeAfterBranchChange() { assertCurrent(); memory.resumeOptional(); },
    abort: abortNative,
    retire() { retiring = true; memory.retire(); stream?.retire(); void abortNative(); },
    async quiesce() {
      while (pending.size) await Promise.allSettled([...pending]);
      await memory.quiesce(); await stream?.quiesce(); await cacheReplay.settle();
      if (session && piSessionBusy(session)) fail("MIRA_PRODUCT_RETIREMENT_UNSETTLED");
      // R29 C4-F01: a native abort that failed during retirement is actual
      // cleanup failure — report it through the disposal join, never claim a
      // clean settlement.
      if (abortError) throw abortError;
    },
    dispose() {
      if (!disposal) disposal = (async () => {
        handle.retire(); await handle.quiesce();
        // Actual settlement precedes hook invalidation and removal from owner ledger.
        if (session) await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
        await stream?.dispose();
        if (presentation) { presentation.dispose(); presentation = undefined; }
        unsubscribe?.(); session?.dispose();
        miracleRegistration?.release(); miracleRegistration = undefined;
        unregisterSession(handle);
      })();
      const currentDisposal = disposal;
      currentDisposal.catch(() => { if (disposal === currentDisposal) disposal = undefined; });
      return currentDisposal;
    },
  });
  const assertConstruction = () => { assertCurrent(); assertTargetCurrent(model); };
  try {
    assertConstruction();
    miracleRegistration = miracle.registerBinding(memory);
    if (typeof miracleRegistration?.release !== "function") fail("MIRA_PRODUCT_BINDING_INVALID");
    const services = await sessionServicesFactory({ cwd, agentDir, modelRuntime: cacheReplay.view, settingsManager,
      resourceLoaderOptions: controlledLoaderOptions(factories) });
    assertConstruction(); verifyControlledFactories(services, factories);
    if (services.modelRuntime !== cacheReplay.view || services.settingsManager !== settingsManager) fail("MIRA_PRODUCT_BINDING_INVALID");
    // A first-party session factory must not expand resources or register extra tools.
    const loaded = services.resourceLoader.getExtensions().extensions;
    if (loaded.some(extension => extension.handlers.has("resources_discover")) ||
      !sameNames(loaded.flatMap(extension => [...extension.tools.keys()]), tools.names)) fail("MIRA_PRODUCT_TOOL_INVENTORY_INVALID");
    const result = await agentSessionFactory({ services, sessionManager, model, thinkingLevel,
      noTools: "builtin", tools: [...tools.names] });
    session = result.session;
    // Register immediately after construction, before the next awaited public hook.
    registerSession(handle);
    assertConstruction();
    if (tools.deferred?.length) restoreToolMenu(session, toolNames);
    if (session.sessionManager !== sessionManager || session.modelRuntime !== cacheReplay.view ||
      session.model !== model || !sameNames(session.getActiveToolNames(), toolNames)) fail("MIRA_PRODUCT_BINDING_INVALID");
    stream = installOperationStream({ session, cacheReplay, samplingFor, operationAccess: conversation.operationAccess,
      requestContext: conversation.requestContext, contextPolicy, onPromptProgress: conversation.onPromptProgress, observeNativeRequest: conversation.observeNativeRequest });
    presentation = installContextPresentation({ session, operationAccess: conversation.operationAccess });
    unsubscribe = session.subscribe(conversation.onSessionEvent);
    // rpc is the SDK's headless embedded mode; this does not start an RPC transport.
    await session.bindExtensions({ mode: "rpc", onError: conversation.onExtensionError,
      abortHandler: conversation.abortCurrent });
    assertConstruction();
    if (!sameNames(session.getActiveToolNames(), toolNames)) fail("MIRA_PRODUCT_TOOL_INVENTORY_INVALID");
    return handle;
  } catch (error) {
    // Keep ledger/runtime ownership on cleanup failure; do not claim release.
    try { await handle.dispose(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "MIRA_PRODUCT_SESSION_CONSTRUCTION_FAILED"); }
    throw error;
  }
}

// Pi 1.11 reports a missing cut as an untyped rejection. Only the automatic
// make-room request maps that refusal to the existing larger-context path.
// Never retry, alter history, or consume a provider or cancellation failure.
export async function compactForSubmission(session, instructions, operation) {
  try { return await session.compact(instructions); }
  catch (cause) {
    operation.signal.throwIfAborted();
    operation.assertCurrent();
    if (cause instanceof Error && !cause.code &&
        (cause.message === "Nothing to compact (session too small)" || cause.message === "Already compacted")) {
      throw Object.assign(new Error("MIRA_SUBMISSION_CONTEXT_UNFIT", {cause}),
        {code:"MIRA_SUBMISSION_CONTEXT_UNFIT",status:409});
    }
    throw cause;
  }
}
