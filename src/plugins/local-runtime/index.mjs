import { createProvider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createModelPathAliases } from "./model-path-aliases.mjs";
import { createLocalReasoningQualificationOwner } from "./reasoning-qualification.mjs";
import { createSelectionOwner } from "./selection-transaction.mjs";
import { createTargetUse } from "./target-use.mjs";
import { createAuxiliaryResourceBinding } from "./auxiliary-resources.mjs";
import { createEmbeddingUse } from "./embedding-use.mjs";
import { normalizeExecutionConfig, executionConfigDigest, automaticExecution } from "./execution-config.mjs";

import { localMediaOperations } from "./connected-media.mjs";
export { createLocalRuntimeBackup } from "./backup.mjs";

export const descriptor = Object.freeze({
  plugin_id: "local-runtime", plugin_contract_version: "1.3.1-phase4-planning",
  product_contract_refs: ["§4 Local model catalogue/lifecycle", "§4 Local model facts/chat admission"],
  provides_capabilities: ["local-connected-media", "local-canonical-target-resolution", "local-embedding-capacity", "local-auxiliary-capacity", "local-runtime-execution-config", "local-target-use", "existing-local-native-transaction", "llama-router-public-adapter", "llama-pi-provider-projection", "phase2-local-runtime-readiness", "phase3-cycle-a-browse", "phase3-cycle-b-select", "phase3-cycle-c-recovery", "phase3-context-profiles", "backup-part"],
  requires_capabilities: ["pi-model-runtime", "llama-router", "target-qualified-acceleration-intent", "execution-qualification", "auxiliary-qualification-parsing", "import-recovery-status"], required_pi_api: ["ExtensionAPI.registerProvider", "ModelRuntime scoped refresh/getModel", "AgentSession services"],
  required_vendor_refs: ["Pi 1.11.0@968e93846beaa5c881d32ed95dd8b7be072e323f", "llama.cpp b13583@3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41"], allowed_mira_shims: ["S-APP/1", "S-UI-HOST/1"],
  owned_side_effect_families: ["llama-router-command-bridge", "phase3-gpu-preference", "model-selection-intent", "model-transaction-journal", "llama-owned-preset-publication", "llama-model-path-aliases", "windows-startup-model-readahead"], durable_state_owner: "local-runtime", durable_namespaces: ["gpu-selection.json", "gpu-selection.debt", "model-selection.json", "model-transaction.json", "local-runtime/remembered-models.json", "local-runtime/chosen-library", "local-runtime/library-directory"], instance_scope: "HYBRID", cardinality_key: "MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode: "zero AgentSession bindings in Phase 2; later bindings require their bounded packet", pi_providers_registered: ["llama.cpp"], pi_tools_registered: [], pi_hooks_registered: [], browser_surface_contributions: ["phase2-local-runtime-readiness@1", "local-model-planning@1"],
  startup: "acquire; preflight exact v1/v2 state; initialize one alias owner; publish safe empty preset; spawn no-autoload llama; start one Pi; hold target admission through recovery; allow desktop UI during clean saved-model restore", failure_degraded_behavior: "classify actual durable bytes; restore exact prior or committed candidate when freshly qualified; otherwise safe-empty or block with no target and no fallback", shutdown_cleanup: "deny/invalidate selection and recovery synchronously, abort and join all work; dispose the sole alias owner only after Pi/UiHost/helpers/native quiescence and before incarnation release", migration_version_law: "read exact version1 compatibility records and write version2 recovery records; no implicit semantic migration or guessed recovery", resource_ownership: "models.ini is sole owned vendor input; fixed uid/directory-identity alias root and owner.json are derived resource evidence, not Product namespaces; candidate/prior alias sets belong to this incarnation singleton", security_trust_class: "controlled-first-party-full-host; internal router bearer remains process-private"
});

// R1 §R2: the qualified (or provisional) Pi projection patch is consulted per
// row for the current public target only. The patch keeps the accepted
// generic local shape and adds the chat-template thinking seam; every other
// row keeps the existing shape unchanged.
export function projectRouterRecord(record, port, reasoningPatch = null) {
  const contextWindow = record?.meta?.n_ctx ?? record?.meta?.n_ctx_train;
  if (typeof record?.id !== "string" || !record.id || !record?.status || !["loaded", "sleeping"].includes(record.status.value) || !Number.isFinite(contextWindow) || contextWindow <= 0) return null;
  const input = Array.isArray(record?.architecture?.input_modalities) && record.architecture.input_modalities.includes("image") ? ["text", "image"] : ["text"];
  const base = { id: record.id, name: record.id, provider: "llama.cpp", api: "openai-completions", baseUrl: `http://127.0.0.1:${port}/v1`, reasoning: false, input, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow, maxTokens: contextWindow, compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false, supportsUsageInStreaming: true, supportsStrictMode: false, maxTokensField: "max_tokens" } };
  if (!reasoningPatch || reasoningPatch.reasoning !== true || !reasoningPatch.compat) return base;
  return { ...base, reasoning: true,
    ...(reasoningPatch.thinkingLevelMap ? { thinkingLevelMap: reasoningPatch.thinkingLevelMap } : {}),
    ...(reasoningPatch.samplingParamsByThinkingLevel ? { samplingParamsByThinkingLevel: reasoningPatch.samplingParamsByThinkingLevel } : {}),
    compat: { ...base.compat, ...reasoningPatch.compat } };
}

export function createLocalRuntimeIncarnation({ warmStartup, library, router, port, bearer, cycleA, capacity, dataRoot, artifacts, runFacts, runFit, payloadPid, uid, directoryIdentityDigest, incarnationId, revision, getPi, startup, aliases: suppliedAliases, assertIncarnation: suppliedAssertIncarnation, retirementSignal, startAuxiliary, llamaArtifact }) {
  let ready = true; let retiring = false; let registrationOpen = false; const commands = [];
  // R1 §R2: one qualification/qualification-projection owner per incarnation.
  // The provider projection consults it; the public target projection stays
  // selection-owned (frozen C-R11 local projectTarget).
  const reasoningQualification = createLocalReasoningQualificationOwner();
  // Provider-only construction remains the existing SDK test/public surface;
  // application composition always supplies the complete Cycle-B capability set.
  const aliases = suppliedAliases ?? (dataRoot ? createModelPathAliases({ uid, directoryIdentityDigest }) : undefined);
  let executionIntentCapture;
  let executionIntentBound = false;
  let executionQualificationBound = false;
  let idleBinding = null;
  const captureExecutionIntent = targetKey => {
    if (typeof executionIntentCapture !== "function") {
      throw new Error("MIRA_COMPOSITION_NOT_BOUND");
    }
    return executionIntentCapture(targetKey);
  };
  const selection = dataRoot ? createSelectionOwner({ restoreGpuIds: cycleA?.restoreGpuIds, warmStartup, dataRoot, router, getPi, artifacts, runFacts, runFit, payloadPid, aliases, capacity, incarnationId, revision, startup, captureExecutionIntent, reasoningQualification }) : undefined;
  const assertIncarnation = () => { if (retiring) throw new Error("PHASE2_RUNTIME_RETIRED"); suppliedAssertIncarnation?.(); };
  const withTargetUse = selection && capacity ? createTargetUse({ capacity, selection, router, assertIncarnation }) : undefined;
  // CAPACITY_BINDING C1/C2: the same existing capacity instance receives the
  // already available actual llama artifact ID; only the new prepareDecoder
  // seam consults the capture.
  const auxiliary = capacity ? createAuxiliaryResourceBinding({ capacity, assertIncarnation, readImagePlacement: signal => cycleA?.imagePlacement?.(signal, selection?.activeGpuSelection), llamaArtifactId: artifacts?.llama?.artifactId ?? null }) : undefined;
  const embeddingUse = auxiliary && typeof startAuxiliary === "function" && llamaArtifact ? createEmbeddingUse({ auxiliary, runFacts, startAuxiliary, llamaArtifact, llamaArtifactId: artifacts?.llama?.artifactId, assertIncarnation, retirementSignal }) : undefined;
  const contribution = () => ({ id: "phase2-local-runtime-readiness", version: 1, pluginId: "local-runtime", value: { ready, routerTruthOwner: "llama.cpp" } });
  const provider = createProvider({ id: "llama.cpp", name: "llama.cpp", baseUrl: `http://127.0.0.1:${port}/v1`, auth: { apiKey: { name: "MIRA internal llama router", check: async () => ({ type: "api_key", source: "MIRA application-owned loopback" }), resolve: async () => ({ auth: { apiKey: bearer, baseUrl: `http://127.0.0.1:${port}/v1` }, source: "MIRA application-owned loopback" }) } }, models: [], fetchModels: async () => (await router.models()).map((record) => projectRouterRecord(record, port, reasoningQualification.projection(record?.id))).filter(Boolean), api: openAICompletionsApi() });
  const command = (run) => { if(retiring)throw new Error("PHASE2_RUNTIME_RETIRED"); const promise=Promise.resolve().then(run); commands.push(promise); promise.finally(()=>commands.splice(commands.indexOf(promise),1)).catch(()=>{}); return promise; };
  // The frozen public execution-config facet: identity and delegation to the
  // owner's normalize/digest functions (F-02 consumer wiring).
  return { library, ...localMediaOperations(router, withTargetUse), provider, contribution, executionConfig: Object.freeze({ normalize: normalizeExecutionConfig, digest: executionConfigDigest, automatic: automaticExecution }), cycleA, capacity, aliases, selection, withTargetUse, auxiliary, acquireEmbedding: embeddingUse?.acquire,
    // Frozen C-R11 local projectTarget: a single delegate to the selection
    // transaction's committed ready projection (read-only; null otherwise).
    projectTarget: (identity) => (typeof identity === "string" && identity ? selection?.projectTarget?.(identity) ?? null : null),
    // The original fail-closed one-binder law: the application composition
    // is the sole authoritative binder of each execution surface; any
    // duplicate (or retiring, busy or non-function) registration throws.
    bindExecutionIntent(capture) { if (retiring || executionIntentBound || typeof capture !== "function" || !selection?.canBindExecutionIntent?.()) throw new Error("MIRA_COMPOSITION_NOT_BOUND"); executionIntentCapture = capture; executionIntentBound = true; },
    bindExecutionQualification(resolve) {
      if (retiring || executionQualificationBound || typeof resolve !== "function" || !selection?.bindExecutionQualification) {
        throw new Error("MIRA_COMPOSITION_NOT_BOUND");
      }
      selection.bindExecutionQualification(resolve);
      executionQualificationBound = true;
    },
    captureAccelerationState() { return selection?.captureAccelerationState?.() ?? null; },
    // One live idle listener: the incoming callback is validated before the
    // current registration is released, and each returned unsubscribe is
    // idempotent and identity-specific, so a stale closure can never remove
    // a later replacement and an invalid attempt removes nothing.
    bindAccelerationIdle(callback) {
      if (!selection?.bindAccelerationIdle) throw new Error("MIRA_COMPOSITION_NOT_BOUND");
      if (typeof callback !== "function") throw new Error("MIRA_ACCELERATION_IDLE_BINDING_INVALID");
      const registration = { live: true, unbind: null };
      if (idleBinding) { idleBinding.live = false; idleBinding.unbind(); }
      registration.unbind = selection.bindAccelerationIdle(callback);
      idleBinding = registration;
      return () => {
        if (!registration.live) return;
        registration.live = false;
        if (idleBinding === registration) idleBinding = null;
        registration.unbind();
      };
    },
    applyExecutionIntent(intent, signal) { if (!selection?.applyExecutionIntent) return Promise.reject(new Error("MIRA_COMPOSITION_NOT_BOUND")); return selection.applyExecutionIntent(intent, signal); },
    readExecutionBasis(value) {
      if (!selection?.readExecutionBasis) return Promise.reject(new Error("MIRA_COMPOSITION_NOT_BOUND"));
      return selection.readExecutionBasis(value);
    },
    bindAuxiliaryQualification(value) { return auxiliary?.bindQualification(value); },
    initializeAliases() { return aliases?.initialize(); }, releaseAliases() { return aliases?.dispose(); },
    beginRuntimeGeneration() { if(retiring)throw new Error("PHASE2_RUNTIME_RETIRED"); registrationOpen = true; },
    beginRetire() { retiring=true; ready=false; embeddingUse?.beginRetire(); auxiliary?.beginRetire(); cycleA?.retire(); selection?.beginRetire(); reasoningQualification.beginRetire(); capacity?.beginRetire(); },
    claimRegistration() { if (!registrationOpen) throw new Error("PHASE2_PROVIDER_REGISTRATION_DUPLICATE"); registrationOpen = false; },
    markBlocked() { ready = false; embeddingUse?.beginRetire(); auxiliary?.beginRetire(); cycleA?.retire(); selection?.beginRetire(); capacity?.beginRetire(); },
    async quiesce() {
      // Capacity is the final accounting owner.  Every producer that can hold
      // an auxiliary reservation must first join its real release request and
      // physical settlement before capacity tests for residual reservations.
      const settled = await Promise.allSettled([...commands, embeddingUse?.quiesce(), auxiliary?.quiesce(), cycleA?.quiesce(), selection?.quiesce(), reasoningQualification.quiesce()]);
      settled.push(...await Promise.allSettled([capacity?.quiesce()]));
      const rejected = settled.find((result) => result.status === "rejected");
      if (rejected) throw rejected.reason;
    },
    load(model) {
      return command(async () => {
        const token = capacity?.acquire("reconfigure");
        try { return await router.load(model); }
        finally { if (token) await capacity.release(token); }
      });
    },
    unload(model) {
      return command(async () => {
        const token = capacity?.acquire("reconfigure");
        try { return await router.unload(model); }
        finally { if (token) await capacity.release(token); }
      });
    }
  };
}

export function localRuntimeIncarnationRegistrationFactory(service) {
  return (pi) => { service.claimRegistration(); return pi.registerProvider(service.provider); };
}
