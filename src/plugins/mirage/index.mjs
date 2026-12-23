import { createAccelerationOwner } from "./acceleration.mjs";
import { createNativeFailureObserver } from "./native-failure.mjs";
export { createMirageBackup } from "./backup.mjs";
// F-01 — the complete passive Foundation 6 contract declaration.
export const descriptor = Object.freeze({
  product_contract_refs: ["Product/UI Contract §5 MIRAGE", "PA-ACCEL"],
  provides_capabilities: ["target-qualified-acceleration-intent", "native-failure-same-target-fallback", "execution-qualification", "acceleration-status", "native-configuration-resource-admission", "backup-part"],
  requires_capabilities: ["local-runtime-execution-config", "local-target-use", "existing-local-native-transaction", "import-recovery-status"],
  required_pi_api: ["Pi local selected-target and response integration; no private Pi extension"],
  required_vendor_refs: ["Pi 1.11.0@968e93846beaa5c881d32ed95dd8b7be072e323f", "llama.cpp b13583@3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41"],
  allowed_mira_shims: [],
  owned_side_effect_families: ["mirage-desired-acceleration-write", "qualification-record-read", "failure-disposition-write"],
  durable_state_owner: "mirage owns desired state, local-runtime owns applied execution and vendor launcher",
  durable_namespaces: ["mirage/acceleration.json"],
  instance_scope: "HYBRID",
  cardinality_key: "MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode: "incarnation state owner and request-scoped native failure observer",
  pi_providers_registered: [],
  pi_tools_registered: [],
  pi_hooks_registered: [],
  browser_surface_contributions: ["existing composed local-model acceleration status and target projection"],
  startup: "load model preferences; Automatic uses native prompt lookup without benchmark admission",
  failure_degraded_behavior: "failed native execution uses bounded same-target NONE fallback without turn replay",
  shutdown_cleanup: "fence requests, join idle/native fallback and retain cleanup debt",
  migration_version_law: "v1 preferences migrate to v2 Automatic/Off; legacy applied execution remains strictly restorable",
  security_trust_class: "controlled-first-party intent only; llama owns speculative decoding",
  plugin_id: "mirage",
  plugin_contract_version: "1.0.0-phase4",
});
export function createMirage({ dataRoot, incarnation, assertIncarnation, retirementSignal, localRuntime, qualificationRoot, bindExecutionQualification, readExecutionBasis }) {
  if (typeof bindExecutionQualification !== "function" || typeof readExecutionBasis !== "function") {
    throw new Error("MIRAGE_UNAVAILABLE");
  }
  const owner = createAccelerationOwner({ dataRoot, assertIncarnation, retirementSignal, localRuntime, qualificationRoot, bindExecutionQualification, readExecutionBasis });
  const observeRequest = ({ use, kind, fetchFn, onResponse, signal }) => {
    if (!use || !["semantic", "native_summary", "miracle_augmentation"].includes(kind)) throw new Error("MIRAGE_NATIVE_OBSERVATION_INVALID");
    use.assertCurrent();
    if (use.appliedExecution?.acceleration?.mechanism === "none") return null;
    if (use.appliedExecution?.acceleration?.mechanism !== "ngram-simple" || typeof use.targetKey !== "string" || !/^[a-f0-9]{64}$/.test(use.targetKey)) throw new Error("MIRAGE_NATIVE_OBSERVATION_INVALID");
    const receipt = use.appliedExecution.intentReceipt;
    if (!receipt || receipt.owner !== "mirage" || !Number.isSafeInteger(receipt.revision) || receipt.targetKey !== use.targetKey) throw new Error("MIRAGE_NATIVE_OBSERVATION_INVALID");
    return createNativeFailureObserver({ fetchFn, onResponse, signal, onFailure: async () => {
      try {
        use.assertCurrent();
        const persisted = owner.markFailure({ targetKey: receipt.targetKey, revision: receipt.revision, reason: "native_failure", qualificationId: use.appliedExecution.qualification.evidenceId });
        if (typeof use.track === "function") await use.track(persisted);
        else await persisted;
      }
      catch (error) { use.markCleanupDebt?.(error); throw error; }
    } });
  };
  const requestEnabled = ({ enabled, targetKey, expectedSelectionDigest, expectedGeneration, expectedRevision }, signal) => {
    if (typeof enabled !== "boolean") throw new TypeError("MIRA_ACCELERATION_INVALID");
    const desired = Object.freeze({ enabled, mechanism: enabled ? "ngram-simple" : "none", parameters: null });
    return owner.request({ targetKey, expectedSelectionDigest, expectedGeneration, expectedRevision }, desired, signal);
  };
  return Object.freeze({ initialize: owner.initialize, activate: owner.activate, captureDesiredForExecution: owner.captureDesiredForExecution, desiredFor: owner.desiredFor, request: owner.request, requestEnabled, onIdle: owner.onIdle, markFailure: owner.markFailure, snapshot: owner.snapshot, observeRequest, beginRetire: owner.beginRetire, quiesce: owner.quiesce });
}
