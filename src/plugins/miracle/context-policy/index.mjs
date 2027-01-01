import { ContextPolicyError } from "./errors.mjs";
import { normalizePreferences } from "./preferences.mjs";
import { computeCompactionSettings } from "./compaction-settings.mjs";
import { createNumericPolicy, requestHeadroom, semanticMinimumOutput } from "./request-fit.mjs";
import { createPayloadAdmission } from "./payload-admission.mjs";
import { evaluatePreflight } from "./preflight.mjs";

const unavailable = () => { throw new ContextPolicyError("MIRA_CONTEXT_POLICY_UNAVAILABLE"); };
const helperKeys = "MIN_ANSWER_TOKENS,clampThinkingBudgetToAnswerRoom,clampThinkingLevel,estimateTokens,thinkingBudgetForLevel";
const deferred = () => { let resolve; return { promise: new Promise(value => { resolve = value; }), resolve }; };
const natural = value => Number.isSafeInteger(value) && value >= 0;
const capturedPreferences = (value, operation) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).sort().join(",") === "C,H,M,automatic" && Object.isFrozen(value) &&
  value.C === operation.C && value.M === operation.M &&
  typeof value.automatic === "boolean" && Number.isSafeInteger(value.C) && value.C > 1 &&
  Number.isSafeInteger(value.H) && value.H > 0 && value.H < value.C &&
  Number.isSafeInteger(value.M) && value.M > 0 && value.M < value.C;
const kindFor = model => {
  if (model?.provider === "llama.cpp" && model.api === "openai-completions") return "local";
  if (model?.api === "openai-completions") return "completions";
  if (model?.api === "openai-responses") return "responses";
  if (model?.api === "openai-codex-responses") return "codex";
  if (model?.api === "anthropic-messages") return "anthropic";
  // A model that classifies into no known kind is malformed input, not a
  // lifetime unavailability: the public floor contract requires INVALID.
  throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
};

export function createContextPolicy({ assertIncarnation, piHelpers, recordReceipt }) {
  if (typeof assertIncarnation !== "function" || typeof recordReceipt !== "function" || !piHelpers || Object.keys(piHelpers).sort().join(",") !== helperKeys || Object.values(piHelpers).some(value => typeof value !== "function" && typeof value !== "number")) unavailable();
  const numericPolicy = createNumericPolicy(piHelpers);
  const operations = new Map();
  let retiring = false, retainedCleanupDebt = null;
  const resolveBinding = (operation, signal) => {
    const entry = operations.get(operation);
    if (retiring || retainedCleanupDebt || !entry || entry.released || entry.debt) unavailable();
    signal?.throwIfAborted();
    assertIncarnation();
    entry.operation.assertCurrent();
    entry.localUse?.assertCurrent?.();
    if (operation.operationId !== entry.operationId || operation.sessionGeneration !== entry.sessionGeneration ||
      operation.targetRevision !== entry.targetRevision || operation.preferenceRevision !== entry.preferenceRevision ||
      operation.targetIdentity !== entry.targetIdentity || operation.model !== entry.model ||
      operation.C !== entry.preferences.C || operation.M !== entry.preferences.M ||
      operation.reasoningLevel !== entry.reasoningLevel || kindFor(operation.model) !== entry.kind) unavailable();
    return entry;
  };
  const payload = createPayloadAdmission({ resolveBinding, countPayload: (body, { operation, signal }) => resolveBinding(operation, signal).localUse.countPayload(body, { signal }), numericPolicy, clampThinkingLevel: piHelpers.clampThinkingLevel, clampThinkingBudgetToAnswerRoom: piHelpers.clampThinkingBudgetToAnswerRoom, recordReceipt });
  return Object.freeze({
    normalize: normalizePreferences,
    compaction: computeCompactionSettings,
    preflight: evaluatePreflight,
    bindOperation(operation, { kind, preferences, qualifiedNumeric, localUse } = {}) {
      if (retiring || retainedCleanupDebt || !operation || operations.has(operation) || kind !== kindFor(operation.model) ||
        !capturedPreferences(preferences, operation) || typeof qualifiedNumeric !== "boolean" ||
        typeof operation.assertCurrent !== "function" || typeof operation.markCleanupDebt !== "function" ||
        typeof operation.operationId !== "string" || !operation.operationId || typeof operation.targetIdentity !== "string" ||
        !operation.targetIdentity || typeof operation.reasoningLevel !== "string" ||
        !natural(operation.sessionGeneration) || !natural(operation.targetRevision) || !natural(operation.preferenceRevision)) unavailable();
      assertIncarnation(); operation.assertCurrent();
      if (qualifiedNumeric && kind !== "local") unavailable();
      if (kind === "local") {
        if (!localUse || localUse.model !== operation.model || localUse.identity !== operation.targetIdentity || localUse.generation !== operation.targetRevision || localUse.C !== operation.C || typeof localUse.assertCurrent !== "function" || typeof localUse.countPayload !== "function") unavailable();
      } else if (localUse !== null) unavailable();
      const physical = deferred(), debtNotice = deferred();
      const entry = {
        operation,
        token: {},
        kind,
        preferences,
        qualifiedNumeric,
        localUse,
        model: operation.model,
        operationId: operation.operationId,
        sessionGeneration: operation.sessionGeneration,
        targetRevision: operation.targetRevision,
        preferenceRevision: operation.preferenceRevision,
        targetIdentity: operation.targetIdentity,
        reasoningLevel: operation.reasoningLevel,
        Q: semanticMinimumOutput({ kind, model: operation.model, reasoningLevel: operation.reasoningLevel, qualifiedNumeric, numericPolicy, clampThinkingLevel: piHelpers.clampThinkingLevel }),
        physical,
        debtNotice,
        released: false,
        debt: null,
        releasePromise: null,
        markParentDebt: operation.markCleanupDebt,
      };
      operations.set(operation, entry);
      return Object.freeze({
        markCleanupDebt(error) {
          if (entry.debt) return entry.debt;
          let debt = error || new Error("MIRA_CONTEXT_CLEANUP_DEBT");
          entry.debt = debt;
          retainedCleanupDebt ||= debt;
          entry.debtNotice.resolve();
          try { entry.markParentDebt.call(operation, debt); }
          catch (cause) { debt = new AggregateError([debt, cause], "MIRA_CONTEXT_CLEANUP_DEBT"); entry.debt = debt; }
          return entry.debt;
        },
        release() { return entry.releasePromise ||= (async () => {
          if (retainedCleanupDebt || entry.debt) throw entry.debt || retainedCleanupDebt;
          entry.released = true;
          if (operations.get(operation) === entry) operations.delete(operation);
          entry.physical.resolve();
        })(); },
      });
    },
    admitFinalPayload: payload.admitFinalPayload,
    continuityAllowance({ operation, base, signal }) {
      const entry = resolveBinding(operation, signal);
      if (!base || Object.keys(base).sort().join(",") !== "messages,systemPrompt,tools" || typeof base.systemPrompt !== "string" || !Array.isArray(base.messages) || !Array.isArray(base.tools)) unavailable();
      const E = piHelpers.estimateTokens({ role: "user", content: JSON.stringify(base), timestamp: 0 });
      if (!Number.isSafeInteger(E) || E < 0 || Math.min(entry.preferences.M, operation.model.maxTokens) < entry.Q) throw new ContextPolicyError("MIRA_OUTPUT_POLICY_UNFIT");
      const H = requestHeadroom({ preferences: entry.preferences, operationClass: "semantic" });
      const remaining = entry.preferences.C - H - entry.Q - E;
      const providedContinuityAllowance = Math.min(16000, Math.floor(.12 * entry.preferences.C), Math.max(0, remaining));
      resolveBinding(operation, signal);
      return Object.freeze({ v: 1, operationId: entry.operationId, sessionGeneration: entry.sessionGeneration, targetRevision: entry.targetRevision, preferenceRevision: entry.preferenceRevision, estimateKind: "pi-preallocation", baseEstimateTokens: E, baseFits: remaining >= 0, minimumOutputTokens: entry.Q, providedContinuityAllowance });
    },
    // The MIRACLE-owned semantic output floor (Qc) as the frozen public
    // owner method: the same request-envelope law the bound operation uses,
    // with retired/debt availability enforced first.
    // The single public numeric floor: lifetime guards first (retirement and
    // cleanup debt keep the existing unavailable ordering), then the frozen
    // incarnation check, then delegation to the owner's one canonical
    // classifier (request-fit semanticMinimumOutput) under the owner numeric
    // policy and the pinned Pi clamp — no second decision branch here.
    semanticOutputFloor({ kind, model, reasoningLevel, qualifiedNumeric } = {}) {
      if (retiring || retainedCleanupDebt) unavailable();
      assertIncarnation();
      // EA-04 — the owner keeps only its kind-consistency contract; the one
      // canonical classifier owns the numeric floor (no copied branches).
      if (kindFor(model) !== kind) throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
      return semanticMinimumOutput({ kind, model, reasoningLevel, qualifiedNumeric, numericPolicy, clampThinkingLevel: piHelpers.clampThinkingLevel });
    },
    beginRetire() { retiring = true; },
    async quiesce() {
      if (retainedCleanupDebt) throw retainedCleanupDebt;
      for (;;) {
        const entries = [...operations.values()];
        if (!entries.length) return;
        const debt = entries.find(entry => entry.debt);
        if (debt) throw debt.debt;
        await Promise.all(entries.map(async entry => {
          await Promise.race([entry.physical.promise, entry.debtNotice.promise]);
          if (entry.debt) throw entry.debt;
        }));
      }
    },
  });
}
