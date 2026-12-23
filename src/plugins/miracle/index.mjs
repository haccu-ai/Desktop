import { readFile } from "node:fs/promises";
import { createMiracleConfig } from "./config.mjs";
import { createMiracleDiagnostics } from "./diagnostics.mjs";
import { createContextPolicy } from "./context-policy/index.mjs";
import { createBudgetSettings } from "./context-policy/budget-settings.mjs";
import { recallToolDefinition } from "./recall.mjs";
export { createMiracleBackup } from "./backup.mjs";

// F-01 — the complete passive Foundation 6 contract declaration. The
// durable_namespaces and pi_tools_registered entries are the two
// source-proven metadata-truth corrections.
export const descriptor = Object.freeze({
  product_contract_refs: ["Product/UI Contract §5 MIRACLE", "PA-MIRACLE"],
  provides_capabilities: ["context-lifecycle-policy", "semantic-output-floor", "context-preflight-and-compaction", "bounded-augmentation-diagnostics", "backup-part"],
  requires_capabilities: ["Pi compaction/session", "Pi reasoning numeric helpers", "conversation operation access", "import-recovery-status"],
  required_pi_api: ["Pi public compaction/session hooks", "Pi simple-options MIN_ANSWER_TOKENS and reasoning clamp"],
  required_vendor_refs: ["Pi 1.11.0@968e93846beaa5c881d32ed95dd8b7be072e323f"],
  allowed_mira_shims: [],
  owned_side_effect_families: ["miracle-config-write", "context-budget-preference-write", "context-observation-and-diagnostics"],
  durable_state_owner: "miracle",
  durable_namespaces: ["plugins/miracle/config.json", "context-budget.json"],
  instance_scope: "HYBRID",
  cardinality_key: "MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode: "incarnation config owner and per-session Pi context binding",
  pi_providers_registered: [],
  pi_tools_registered: ["mira_context_recall"],
  pi_hooks_registered: ["session_before_compact", "session_compact", "session_compact_failed", "context"],
  browser_surface_contributions: ["existing context budget and MIRACLE diagnostics UI"],
  startup: "initialize config, budget settings and retained augmentation resources",
  failure_degraded_behavior: "invalid/retired binding fails closed; stock Pi compaction fallback only",
  shutdown_cleanup: "retire bindings and join config, budget and session cleanup",
  migration_version_law: "unchanged MIRACLE intent, budget and operation binding schema",
  security_trust_class: "controlled-first-party context-policy owner with no second agent/transcript loop",
  plugin_id: "miracle",
  plugin_contract_version: "1.0.0-phase4",
});
const unavailable = () => { throw new Error("MIRACLE_UNAVAILABLE"); };
const helperKeys = ["MIN_ANSWER_TOKENS", "clampThinkingLevel", "thinkingBudgetForLevel", "clampThinkingBudgetToAnswerRoom", "validateToolArguments", "convertToLlm", "estimateTokens"];
const freezeDeep = value => { if (value && typeof value === "object") { for (const child of Object.values(value)) freezeDeep(child); Object.freeze(value); } return value; };

export function createMiracleService({ dataRoot, incarnation, logger, retirementSignal, assertIncarnation, piHelpers, onInvalidatePrepared = () => {}, recordContextReceipt } = {}) {
  if (typeof dataRoot !== "string" || !dataRoot || typeof logger !== "function" || typeof assertIncarnation !== "function" || typeof recordContextReceipt !== "function" || !piHelpers || Object.keys(piHelpers).sort().join(",") !== helperKeys.slice().sort().join(",") || !Number.isSafeInteger(piHelpers.MIN_ANSWER_TOKENS) || piHelpers.MIN_ANSWER_TOKENS < 1 || helperKeys.slice(1).some(key => typeof piHelpers[key] !== "function")) unavailable();
  let retired = false, initialized = null, initializedReady = false, parameters, augmentationPrompt;
  const bindings = new Map();
  const live = () => {
    const totals = { nativeCompactions: 0, augmentationInvocations: 0, snapshotsAppended: 0, injections: 0, skipped: 0 };
    let pendingAugmentations = 0;
    for (const { binding } of bindings.values()) {
      const snapshot = binding.readDiagnostics();
      const counters = snapshot?.totals;
      if (!snapshot || !Number.isSafeInteger(snapshot.pendingAugmentations) || snapshot.pendingAugmentations < 0 ||
        !counters || Object.keys(counters).sort().join(",") !== Object.keys(totals).sort().join(",") ||
        Object.values(counters).some(value => !Number.isSafeInteger(value) || value < 0)) unavailable();
      pendingAugmentations = Math.min(Number.MAX_SAFE_INTEGER, pendingAugmentations + snapshot.pendingAugmentations);
      for (const key of Object.keys(totals)) totals[key] = Math.min(Number.MAX_SAFE_INTEGER, totals[key] + counters[key]);
    }
    return Object.freeze({ activeSessionBindings: bindings.size, pendingAugmentations, totals: Object.freeze(totals) });
  };
  const config = createMiracleConfig({ dataRoot, assertIncarnation, retirementSignal, suspendSessions(reason) { for (const { binding } of bindings.values()) binding.suspendOptional(reason); }, async joinSessions() { await Promise.all([...bindings.values()].map(({ binding }) => binding.quiesce())); }, resumeSessions(reason) { for (const { binding } of bindings.values()) if (!binding.isRetired) binding.resumeOptional(reason); } });
  const budgetSettings = createBudgetSettings({ dataRoot, onInvalidatePrepared });
  const contextPolicy = createContextPolicy({ assertIncarnation, piHelpers: Object.freeze({ MIN_ANSWER_TOKENS: piHelpers.MIN_ANSWER_TOKENS, clampThinkingLevel: piHelpers.clampThinkingLevel, thinkingBudgetForLevel: piHelpers.thinkingBudgetForLevel, clampThinkingBudgetToAnswerRoom: piHelpers.clampThinkingBudgetToAnswerRoom, estimateTokens: piHelpers.estimateTokens }), recordReceipt: recordContextReceipt });
  const diagnostics = createMiracleDiagnostics({ readIntent: config.readIntent, readLiveSnapshots: live, logger });
  const intent = () => config.readIntent();
  const service = {
    async initialize() {
      if (initialized) return initialized;
      initialized = Promise.all([config.initialize(), budgetSettings.initialize(), readFile(new URL("./augmentation-schema.json", import.meta.url)), readFile(new URL("./augmentation-prompt.txt", import.meta.url), "utf8")]).then(([, , schema, prompt]) => {
        parameters = freezeDeep(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(schema)));
        augmentationPrompt = prompt;
        initializedReady = true;
        return service.readDiagnostics();
      });
      return initialized;
    },
    contextPolicy: Object.freeze({ ...contextPolicy, preferences: budgetSettings }),
    recallDefinition: recallToolDefinition,
    readIntent: intent,
    setEnabled(input, signal) { return config.setEnabled(input, signal); },
    getSessionOptions({ sessionKey, readPrivacyAllowed } = {}) {
      if (retired || !initializedReady || typeof sessionKey !== "string" || !sessionKey || typeof readPrivacyAllowed !== "function") unavailable();
      return Object.freeze({ parameters, augmentationPrompt, validateToolArguments: piHelpers.validateToolArguments, convertToLlm: piHelpers.convertToLlm, estimateTokens: piHelpers.estimateTokens, readIntent: intent, readPrivacyAllowed, onDiagnostic() {
        // The binding is the sole authority for its own outcome.  Ignore the
        // hook's supplied text so a caller cannot publish an invented code.
        const registered = bindings.get(sessionKey)?.binding;
        if (!registered || registered.isRetired) return;
        const outcome = registered.readDiagnostics()?.lastOutcome;
        if (!outcome) return;
        diagnostics.recordOutcome(outcome);
      }, registerBinding(binding) {
        if (retired || !initializedReady || !binding || bindings.has(sessionKey) || ["extensionFactory", "suspendOptional", "resumeOptional", "retire", "quiesce", "readDiagnostics"].some(key => typeof binding[key] !== "function") || typeof binding.isRetired !== "boolean") unavailable();
        assertIncarnation();
        const token = {}; bindings.set(sessionKey, { binding, token }); if (config.readIntent().configState === "writing") binding.suspendOptional("configuration");
        let released = false; return Object.freeze({ release() {
          if (released) return;
          const snapshot = binding.readDiagnostics();
          if (!snapshot || snapshot.pendingAugmentations !== 0) unavailable();
          if (bindings.get(sessionKey)?.token !== token) unavailable();
          diagnostics.mergeRetiredTotals(snapshot);
          bindings.delete(sessionKey);
          released = true;
        } });
      } });
    },
    readDiagnostics() { return diagnostics.read(); },
    retire() { if (retired) return; retired = true; config.retire(); budgetSettings.beginRetire(); contextPolicy.beginRetire(); for (const { binding } of bindings.values()) binding.retire(); },
    async quiesce() { const results = await Promise.allSettled([config.quiesce(), budgetSettings.quiesce(), contextPolicy.quiesce(), ...[...bindings.values()].map(({ binding }) => binding.quiesce())]); const rejected = results.find(value => value.status === "rejected"); if (rejected) throw rejected.reason; if (bindings.size) throw new Error("MIRACLE_BINDING_CLEANUP_REQUIRED"); },
  };
  return Object.freeze(service);
}
