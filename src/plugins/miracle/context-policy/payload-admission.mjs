import { decodeTargetIdentity } from "../../../lib/model-target-identity.mjs";
import { singleTokenContext } from "../../../lib/pi-reply-capacity.mjs";
import { ContextPolicyError } from "./errors.mjs";
import { admitHostedPayload } from "./hosted-payload.mjs";
import { admitLocalPayload } from "./local-payload.mjs";

export function rejectBudget(budget, operationClass) {
  if (budget.failure === "fixed_ceiling") throw new ContextPolicyError("MIRA_OUTPUT_POLICY_UNFIT");
  if (budget.failure !== "prompt_pressure") throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
  if (operationClass === "miracle_augmentation") throw new ContextPolicyError("MIRACLE_AUGMENTATION_NO_ROOM");
  const error = new ContextPolicyError("MIRA_CONTEXT_OPERATION_NEEDS_ROOM");
  error.message = "MIRA_CONTEXT_OPERATION_NEEDS_ROOM: context_length_exceeded by prompt plus reserved output/headroom";
  throw error;
}

// This is an internal MIRACLE contextPolicy capability, not another provider layer.
export function createPayloadAdmission({ resolveBinding, countPayload, numericPolicy,
  clampThinkingLevel, clampThinkingBudgetToAnswerRoom, recordReceipt }) {
  for (const fn of [resolveBinding, countPayload, clampThinkingLevel, clampThinkingBudgetToAnswerRoom, recordReceipt]) {
    if (typeof fn !== "function") throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
  }
  return Object.freeze({
    async admitFinalPayload(payload, providerModel, { operation, request, originalOptions, context, signal }) {
      operation.assertCurrent(); signal.throwIfAborted();
      if (request.operation !== operation || request.operationId !== operation.operationId) throw new ContextPolicyError("MIRA_REQUEST_OPERATION_MISMATCH");
      const binding = resolveBinding(operation);
      if (providerModel !== operation.model) throw new ContextPolicyError("MIRA_REQUEST_OPERATION_MISMATCH");
      const common = { payload, preferences: binding.preferences, operationClass: request.kind, R: originalOptions.maxTokens };
      const assertCurrent = () => { operation.assertCurrent(); signal.throwIfAborted(); };
      let result;
      if (binding.kind === "local") {
        result = await admitLocalPayload({ ...common, context, model: providerModel,
          requestedLevel: originalOptions.reasoning ?? "off",
          qualifiedNumeric: binding.qualifiedNumeric, countPayload: (body, options) => countPayload(body, { ...options, operation }),
          assertCurrent, signal, numericPolicy, clampThinkingLevel });
      } else {
        result = admitHostedPayload({ ...common, kind: binding.kind, directSubscription: decodeTargetIdentity(binding.targetIdentity)?.p === "openai-chatgpt", model: providerModel, context, modelContextWindow: providerModel.contextWindow, modelMaxTokens: providerModel.maxTokens, clampThinkingBudgetToAnswerRoom });
      }
      assertCurrent();
      const current = resolveBinding(operation);
      if (current !== binding || (request.kind === "semantic" && result.budget?.Q !== binding.Q)) {
        throw new ContextPolicyError("MIRA_REQUEST_OPERATION_MISMATCH");
      }
      recordReceipt(Object.freeze({ operationId: operation.operationId, operationClass: request.kind,
        admitted: result.admitted, budget: result.budget,
        ...(binding.kind === "local" && request.kind === "semantic" && payload.max_tokens === 1 &&
          (common.R ?? providerModel.maxTokens) > 1 && singleTokenContext(providerModel.contextWindow)
          ? {singleTokenContext:true} : {}),
        promptTokens: result.promptTokens ?? result.estimatedPromptTokens, estimate: result.estimate,
        ...(result.vendorCeiling < Math.min(binding.preferences.M, providerModel.maxTokens, common.R ?? Infinity) ? { vendorCeiling: result.vendorCeiling } : {}) }));
      if (!result.admitted) rejectBudget(result.budget, request.kind);
      return result.payload;
    },
  });
}
