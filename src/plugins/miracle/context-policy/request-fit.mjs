import { ContextPolicyError, requireInteger, requirePreferences } from "./errors.mjs";

const classes = new Set(["semantic", "native_summary", "miracle_augmentation"]);
export function requestHeadroom({ preferences, operationClass }) {
  const { automatic, H } = requirePreferences(preferences);
  if (!classes.has(operationClass)) throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
  return automatic && operationClass === "native_summary" ? 0 : H;
}

// The semantic preallocation classifier uses the same public model metadata
// and Pi clamp as final admission; it is not a model-name catalogue.
export function semanticMinimumOutput({ kind, model, reasoningLevel, qualifiedNumeric, numericPolicy, clampThinkingLevel }) {
  if (!["local", "completions", "responses", "codex", "anthropic"].includes(kind) ||
    !model || typeof reasoningLevel !== "string" || typeof qualifiedNumeric !== "boolean" ||
    !numericPolicy || typeof numericPolicy.minimumOutput !== "function" || typeof clampThinkingLevel !== "function") {
    throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
  }
  if (kind === "responses" || (kind === "codex" && model.compat?.supportsMaxOutputTokens !== false)) return numericPolicy.minimumOutput("responses");
  if (kind === "local" && qualifiedNumeric) {
    const level = clampThinkingLevel(model, reasoningLevel);
    return numericPolicy.minimumOutput(model.samplingParamsByThinkingLevel?.[level]?.thinking_budget_tokens !== undefined ? "local_numeric_non_off" : "ordinary");
  }
  if (kind === "anthropic") {
    const level = clampThinkingLevel(model, reasoningLevel);
    if (level !== "off" && model.reasoning === true && model.compat?.forceAdaptiveThinking !== true) {
      return numericPolicy.minimumOutput("anthropic_bounded_non_off");
    }
  }
  return numericPolicy.minimumOutput("ordinary");
}

// This helper classifies; only the captured stream adapter emits stock overflow text.
export function evaluateRequestFit({ preferences, operationClass, P, Q, modelMaxTokens, R, stockOutputCeiling }) {
  const { C, M } = requirePreferences(preferences);
  const Hrequest = requestHeadroom({ preferences, operationClass });
  requireInteger(P); requireInteger(Q, 1); requireInteger(modelMaxTokens, 1);
  const ceilings = [M, modelMaxTokens];
  for (const value of [R, stockOutputCeiling]) if (value !== undefined) ceilings.push(requireInteger(value));
  const fixedCeiling = Math.min(...ceilings);
  const promptRoom = C - Hrequest - P;
  const B = Math.min(fixedCeiling, promptRoom);
  const failure = fixedCeiling < Q ? "fixed_ceiling" : B < Q ? "prompt_pressure" : null;
  return Object.freeze({ fits: failure === null, B, Q, Hrequest, fixedCeiling, promptRoom, failure,
    code: failure === "fixed_ceiling" ? "MIRA_OUTPUT_POLICY_UNFIT" : failure === "prompt_pressure" ? "MIRA_CONTEXT_RESERVATION_OVERFLOW" : null });
}

// Public Pi helpers arrive through the verified artifact resolver. No thinking table.
export function createNumericPolicy({ MIN_ANSWER_TOKENS, clampThinkingLevel, thinkingBudgetForLevel, clampThinkingBudgetToAnswerRoom }) {
  requireInteger(MIN_ANSWER_TOKENS, 1);
  if (MIN_ANSWER_TOKENS > Number.MAX_SAFE_INTEGER - 1024 ||
      [clampThinkingLevel, thinkingBudgetForLevel, clampThinkingBudgetToAnswerRoom].some((fn) => typeof fn !== "function")) {
    throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
  }
  function minimumOutput(kind) {
    // These are accepted request-envelope minima, not a model/provider catalogue.
    if (kind === "local_numeric_non_off") return MIN_ANSWER_TOKENS + 1;
    if (kind === "anthropic_bounded_non_off") return MIN_ANSWER_TOKENS + 1024;
    if (kind === "responses") return 16;
    if (kind === "ordinary") return 1;
    throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
  }
  return Object.freeze({ minimumOutput, clampThinkingBudgetToAnswerRoom });
}
