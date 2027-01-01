import { managedOwners } from "./managed-owners.mjs";
// C-R13 — conversation-product constructor: internal handles and persistent
// binding assembly. Composition/delegation only (algorithm owners stay put).
import { admitFresh } from "./fresh-admission.mjs";
import { createConversationSessions } from "./sessions.mjs";
import { connectedTargetProjection } from "./targets.mjs";
import { createReceiptTombstones } from "./correlation.mjs";
import { readTurnProjections } from "./turn-projection.mjs";
import { createToolHandoff } from "./tool-handoff.mjs";
import { createToolProjection } from "./tool-projection.mjs";
import { createToolEffects } from "./tool-effects.mjs";
import { createSubmissions } from "./submissions.mjs";
import { createReasoningPreferences } from "./reasoning-preferences.mjs";
import { canonicalPreference, reasoningStateForModel, isDirectTarget } from "./reasoning.mjs";
export { createConversationBackup } from "./backup.mjs";
const fail = (code, status) => Object.assign(new Error(code), { code, status });
// F-01 — the complete passive Foundation 6 contract declaration.
export const descriptor = Object.freeze({
  product_contract_refs: ["Product/UI Contract §4 conversation and reasoning", "Phase4 C-R5/C-R10/C-R13/C-R14/C-R15", "PA-MODULE"],
  provides_capabilities: ["multi-persona-conversation-submission", "Pi-facing-prompt-assembly", "conversation-reasoning-preferences", "session-and-continuity-coordination", "specialist-parent-context", "project-run-and-invalidation", "backup-part"],
  requires_capabilities: ["pi-agent-session", "provider-profile-use", "local-target-use", "miracle-context-policy", "projects-rag-context", "host-shield-access", "mirabile-specialist", "mirage-acceleration", "stream-continuity", "import-recovery-status"],
  required_pi_api: ["AgentSession public session and compaction operations", "Pi ModelRuntime model selection and public stream API", "ExtensionAPI.on and registerTool for the admitted inventory"],
  required_vendor_refs: ["Pi 1.11.0@968e93846beaa5c881d32ed95dd8b7be072e323f", "llama.cpp b13583@3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41"],
  allowed_mira_shims: [],
  owned_side_effect_families: ["conversation-admission", "user-turn-projection", "reasoning-preference-write", "session-binding-and-stream-receipts"],
  durable_state_owner: "conversation-product owns product projection/reasoning intent; Pi owns canonical transcript/tree",
  durable_namespaces: ["pi/sessions", "pi/settings.json (Pi SettingsManager owner; not a new MIRA store)"],
  instance_scope: "HYBRID",
  cardinality_key: "MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode: "one incarnation conversation owner plus Pi AgentSession bindings",
  pi_providers_registered: [],
  // The handoff installs admitted tools on behalf of their contributing owners.
  // Product-session wrapper hooks are separate from these plugin registrations.
  pi_tools_registered: [],
  pi_hooks_registered: ["context", "before_agent_start", "tool_result"],
  browser_surface_contributions: ["conversation HTTP/stream/status and reasoning controls through existing UI host"],
  startup: "construct sessions and target owner; initialize reasoning and prompt, then activate submission admission",
  failure_degraded_behavior: "failed persona or transport retains error/debt; no forged success or duplicate semantic turn",
  shutdown_cleanup: "fence admission then join submissions, sessions, continuity, handoff and reasoning preferences",
  migration_version_law: "unchanged accepted Pi/session/turn/receipt and reasoning preference schemas",
  security_trust_class: "controlled-first-party; operation access scoped by existing host/project ownership",
  plugin_id: "conversation-product",
  plugin_contract_version: "1.0.0-phase4",
});

export function createConversationProduct({ dataRoot, repoRoot, incarnation, assertIncarnation, retirementSignal,
  createProductSession, continuity, providerProfiles, localRuntime, hostShield, projectsRag, miracle,
  mirabile, mirage, readPrivateTools, privateTools, owners = managedOwners({hostShield, projectsRag, miracle, mirabile}), targets = connectedTargetProjection(localRuntime, providerProfiles) }) {
  const invalid = fail("MIRA_CONVERSATION_COMPOSITION_INVALID", 503);
  for (const value of [dataRoot, repoRoot, incarnation]) if (typeof value !== "string" || !value) throw invalid;
  if (!(retirementSignal instanceof AbortSignal)) throw invalid;
  for (const value of [assertIncarnation, createProductSession, readPrivateTools, privateTools]) if (typeof value !== "function") throw invalid;
  for (const value of [continuity, providerProfiles, localRuntime, hostShield, projectsRag, miracle, mirabile, mirage]) if (!value || typeof value !== "object") throw invalid;
  if (typeof continuity.start !== "function" || typeof continuity.attach !== "function"
    || typeof continuity.lookup !== "function" || typeof continuity.cancel !== "function"
    || typeof continuity.describe !== "function" || typeof continuity.beginRetire !== "function"
    || typeof continuity.quiesce !== "function") throw invalid;

  const sessions = createConversationSessions({ dataRoot, cwd: repoRoot, incarnation, assertIncarnation });
  const tombstones = createReceiptTombstones({
    readCompletedProjection: (manager, id) => readTurnProjections(manager).find((record) => record.entryId === id),
  });
  const reasoningPreferences = createReasoningPreferences({ repoRoot, dataRoot });
  let submissions;
  // One construction, clause order. A closure targeting a later object throws
  // MIRA_COMPOSITION_NOT_BOUND until assigned; no constructor/initialize call
  // invokes such a closure.
  const handoff = createToolHandoff({ incarnation, assertIncarnation, retirementSignal, now: () => performance.now(),
    setTimer: setTimeout, clearTimer: clearTimeout,
    onCancel: (ref) => { if (!submissions) throw fail("MIRA_COMPOSITION_NOT_BOUND", 503); return submissions.cancelRun(ref); } });
  const toolProjection = createToolProjection({ owners, readPrivateTools, hostShield, projectsRag, miracle, mirabile });
  const toolEffects = createToolEffects({ owners, searchThreads: (ref, args, headers, signal) => sessions.searchThreads(submissions.resolveProjectRun(ref).visibility, args, headers, signal), handoff, hostShield, projectsRag, miracle, mirabile, privateTools });
  submissions = createSubmissions({ dataRoot, repoRoot, incarnation, assertIncarnation, retirementSignal,
    createProductSession, sessions, targets, continuity, tombstones, handoff, toolProjection,
    providerProfiles, localRuntime, hostShield, projectsRag, miracle, mirabile, mirage, reasoningPreferences });
  // R05-C: the one trusted membership transition — only after the canonical
  // verified receipt installs does the handoff owner add the exact refs.
  handoff.setVerifiedArtifactSink(submissions.verifyManagedArtifacts);

  let initialized = null, initializedReady = false, activated = false, retired = false;
  const initialize = () => initialized ||= Promise.resolve().then(async () => {
    await reasoningPreferences.initialize();
    await sessions.initialize();
    await submissions.initialize();
    initializedReady = true;
  });
  const activate = () => {
    assertIncarnation();
    if (retired) throw fail("MIRA_CONVERSATION_PRODUCT_RETIRED", 503);
    if (activated) throw fail("MIRA_CONVERSATION_ACTIVATION_DUPLICATE", 503);
    for (const value of [localRuntime.selection?.modelTargets, localRuntime.projectTarget,
      providerProfiles.operations?.captureRead, providerProfiles.snapshot, providerProfiles.resolveHostedTarget])
      if (typeof value !== "function") throw fail("MIRA_CONVERSATION_COMPOSITION_INVALID", 503);
    if (!initializedReady) throw fail("MIRA_CONVERSATION_PRODUCT_INACTIVE", 503);
    activated = true; submissions.activate();
  };
  const ready = () => {
    assertIncarnation();
    if (retired) throw fail("MIRA_CONVERSATION_PRODUCT_RETIRED", 503);
    if (!activated) throw fail("MIRA_CONVERSATION_PRODUCT_INACTIVE", 503);
  };

  // R22 U2: the committed preference (Pi-owned) travels with the capability
  // read so the browser renders the server truth; an unavailable target may
  // still carry its inert committed intent.
  // Direct ChatGPT keeps its own preference key: its level set differs from OpenAI Prepaid for the same slug.
  const preferenceProvider = (target) => target.kind === "hosted" ? target.profileId : target.model.provider;
  const reasoningRead = async (identity, signal) => {
    const target = identity === null ? null : await targets.projectTarget(identity, signal);
    if (!target) return Object.freeze({ status: "unavailable", levels: Object.freeze([]), defaultLevel: null, preference: null });
    // K2 (R1 §R2): local ready needs the qualified flag and the model
    // reasoning flag from the same R2 projection; never acceleration state.
    const qualification = target.kind === "local" ? { local: true, qualified: target.qualified === true && target.model?.reasoning === true } : { local: false, direct: isDirectTarget(target) };
    const state = reasoningStateForModel(target.model, qualification);
    target.assertCurrent();
    const saved = reasoningPreferences.levelFor(preferenceProvider(target), target.model.id);
    const preference = canonicalPreference(target.model, state.levels, saved);
    return state.available && (target.kind !== "local" || target.model.reasoning === false || qualification.qualified === true)
      ? Object.freeze({ status: "ready", levels: state.levels, defaultLevel: state.defaultLevel, preference })
      : Object.freeze({ status: "unavailable", levels: Object.freeze([]), defaultLevel: null, preference });
  };
  const reasoningCapabilities = Object.freeze({
    capabilities: (identity, signal) => reasoningRead(identity, signal),
    // Explicit selected-target choice: the write is Pi-owned; the response is
    // the exact post-write capability read, never a browser echo.
    setChoice: async (identity, level, signal) => {
      const target = identity === null ? null : await targets.projectTarget(identity, signal);
      if (!target) throw fail("MIRA_REASONING_INPUT_INVALID", 400);
      const state = reasoningStateForModel(target.model, { local: target.kind === "local", qualified: target.qualified === true });
      if (!state.levels.includes(level)) throw fail("MIRA_REASONING_UNAVAILABLE", 409);
      target.assertCurrent();
      await reasoningPreferences.set({ provider: preferenceProvider(target), modelId: target.model.id, level });
      return reasoningRead(identity, signal);
    },
    migrate: (entries) => reasoningPreferences.migrate(entries),
  });

  const budgetInvalid = () => Object.assign(new Error("Invalid context settings."), { code: "CONTEXT_CONFIGURATION_INVALID", status: 400 });
  const miracleAggregate = () => {
    const intent = miracle.readIntent();
    return Object.freeze({ enabled: intent.enabled, revision: intent.revision });
  };
  async function contextBudgetRead(identity, signal) {
    const target = identity === null ? null : await targets.projectTarget(identity, signal);
    let capture;
    try { capture = miracle.contextPolicy.preferences.capture(); }
    catch (error) {
      throw Object.assign(new Error("Context settings are unavailable."),
        { code: "CONTEXT_CONFIGURATION_UNAVAILABLE", status: 503, cause: error, miracle: miracleAggregate() });
    }
    if (target) target.assertCurrent();
    const C = target?.model?.contextWindow, readyTarget = target !== null && Number.isSafeInteger(C) && C >= 2;
    let maximumOutputTokens = 0, compactionHeadroomTokens = 0, estimate = null, targetState = "unavailable";
    if (readyTarget) {
      const normalized = miracle.contextPolicy.normalize({ C, preferences: capture.preferences });
      maximumOutputTokens = normalized.M; compactionHeadroomTokens = normalized.H;
      estimate = target.kind === "hosted" ? "conservative" : "native-exact"; targetState = "ready";
    } else if (capture.preferences.automatic !== true) {
      maximumOutputTokens = capture.preferences.maximumOutputTokens; compactionHeadroomTokens = capture.preferences.compactionHeadroomTokens;
    }
    return Object.freeze({ automatic: capture.preferences.automatic, maximumOutputTokens, compactionHeadroomTokens,
      estimate, targetState, budgetRevision: capture.revision, miracle: miracleAggregate(), budgetState: "ready" });
  }
  async function contextBudgetUpdate(identity, body, signal) {
    signal?.throwIfAborted();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw budgetInvalid();
    const keys = Object.keys(body).sort().join(",");
    if (keys === "automatic,compactionHeadroomTokens,maximumOutputTokens") {
      const { automatic, maximumOutputTokens, compactionHeadroomTokens } = body;
      const numeric = Number.isSafeInteger(maximumOutputTokens) && Number.isSafeInteger(compactionHeadroomTokens);
      if (typeof automatic !== "boolean" || !numeric
        || (automatic ? (maximumOutputTokens < 0 || compactionHeadroomTokens < 0)
          : (maximumOutputTokens < 1 || compactionHeadroomTokens < 1))) throw budgetInvalid();
      await miracle.contextPolicy.preferences.update({ automatic,
        maximumOutputTokens: automatic ? null : maximumOutputTokens,
        compactionHeadroomTokens: automatic ? null : compactionHeadroomTokens }, signal);
    } else if (keys === "miracle") {
      const { enabled, expectedRevision } = body.miracle ?? {};
      if (typeof enabled !== "boolean" || !Number.isSafeInteger(expectedRevision)) throw budgetInvalid();
      await miracle.setEnabled({ enabled, expectedRevision }, signal);
    } else throw budgetInvalid();
    return contextBudgetRead(identity, signal);
  }
  const contextBudget = Object.freeze({
    read: (identity, signal) => { ready(); return contextBudgetRead(identity, signal); },
    update: (identity, body, signal) => { ready(); return contextBudgetUpdate(identity, body, signal); },
  });

  const http = Object.freeze({ // C-R14 closed delegate handle; S-UI-HOST shims own decoding/SSE.
    admitFresh: (request, signal, capture) => admitFresh(submissions, request, signal, capture),
    validateFresh: (request) => submissions.validateFresh(request),
    discardFresh: (intake) => submissions.discardFresh(intake),
    submit: (intake, accessCapture, precommitSignal) => submissions.submit(intake, accessCapture, precommitSignal),
    prepareContinuation: (request) => submissions.prepareContinuation(request),
    readToolInventory: (signal) => toolProjection.readInventory(signal),
    listManagedTools: (signal) => toolProjection.listManaged(signal),
    listNativeTools: (signal) => toolProjection.listNative(signal),
    claim: (request) => handoff.claim(request),
    setWebPermission: (request) => handoff.setWebPermission(request),
    executeLlama: (request) => toolEffects.executeLlama(request),
    executeManaged: (request) => toolEffects.executeManaged(request),
    cancel: (request) => submissions.cancel(request),
    acknowledge: (body) => submissions.acknowledge(body),
    isCompacting: (request) => submissions.isCompacting(request),
  });

  return Object.freeze({
    initialize,
    activate,
    projectTarget: (identity, signal) => { ready(); return targets.projectTarget(identity, signal); },
    publishSessions: (ids, publish) => { ready(); return sessions.publishSessions(ids, publish); },
    replyUsage: (chat,row) => { ready(); return sessions.replyUsage(chat,row); },
    modelTargets: (signal) => { ready(); return targets.list(signal); },
    reasoningCapabilities,
    reasoningPreferences,
    contextBudget,
    http,
    invalidateProvider: (providerId) => { ready(); return sessions.invalidateProvider(providerId); },
    invalidatePrepared: (reason) => { ready(); submissions.invalidatePrepared(reason); },
    invalidateProjectContributions: (change) => { ready(); submissions.invalidateProjectContributions(change); },
    resolveHostRun: (ref) => { ready(); return submissions.resolveHostRun(ref); },
    resolveProjectRun: (ref) => { ready(); return submissions.resolveProjectRun(ref); },
    resolveSpecialistContext: (ref, request) => { ready(); return submissions.resolveSpecialistContext(ref, request); },
    recordContextReceipt: (request) => { ready(); return submissions.recordContextReceipt(request); },
    observeNativeRequest: (request) => { ready(); return submissions.observeNativeRequest(request); },
    beginRetire() {
      if (retired) return;
      retired = true;
      reasoningPreferences.retire();
      submissions.beginRetire();
      handoff.beginRetire();
      continuity.beginRetire();
      sessions.retire();
    },
    async quiesce() {
      const results = await Promise.allSettled([reasoningPreferences.quiesce(), submissions.quiesce(), handoff.quiesce(), continuity.quiesce(), sessions.quiesce()]);
      const failed = results.filter((result) => result.status === "rejected");
      // R02-L: a failed owner join reports honestly and retains the receipt
      // tombstones (a retrying browser acknowledgment may still need them);
      // only a clean quiesce clears them.
      if (failed.length) throw new AggregateError(failed.map((result) => result.reason), "MIRA_CONVERSATION_PRODUCT_CLEANUP_REQUIRED");
      tombstones.clear();
    },
  });
}
