import { clampMaxTokensToContext } from "@earendil-works/pi-ai/api/simple-options";
import { ContextPolicyError, requireInteger } from './errors.mjs';
import { evaluateRequestFit } from './request-fit.mjs';
const own = (object, key) => Object.hasOwn(object, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = () => { throw new ContextPolicyError('MIRA_LOCAL_PAYLOAD_INVALID'); };
// One complete native count; no tokenizer, hosted fallback or provider serializer.
export async function admitLocalPayload({ payload, preferences, operationClass, model,
  requestedLevel, R, context, qualifiedNumeric, countPayload, assertCurrent,
  signal, numericPolicy, clampThinkingLevel }) {
  try { payload = structuredClone(payload); } catch { invalid(); }
  if (!object(payload) || !Array.isArray(payload.messages) || (payload.tools !== undefined && !Array.isArray(payload.tools))
    || !model || payload.model !== model.id || typeof qualifiedNumeric !== 'boolean'
    || typeof assertCurrent !== 'function' || typeof clampThinkingLevel !== 'function'
    || !numericPolicy || typeof numericPolicy.minimumOutput !== 'function') invalid();
  if (typeof countPayload !== 'function') throw new ContextPolicyError('MIRA_LOCAL_COUNT_UNAVAILABLE');
  if (own(payload, 'n_predict') || own(payload, 'max_completion_tokens') || own(payload, 'max_output_tokens')
    || own(payload, 'reasoning_budget_tokens') || own(payload, 'enable_thinking')) invalid();
  try { requireInteger(payload.max_tokens); } catch { invalid(); }
  if (payload.chat_template_kwargs !== undefined && !object(payload.chat_template_kwargs)) invalid();
  const kwargs = payload.chat_template_kwargs ?? {};
  if (['thinking_budget_tokens','reasoning_budget_tokens','thinking_budget'].some(key => own(kwargs, key))) invalid();
  let level = null;
  if (qualifiedNumeric) {
    const compat = model.compat;
    if (model.reasoning !== true || compat?.thinkingFormat !== 'chat-template'
      || compat.thinkingTokenBudgetField !== undefined) invalid();
    try { level = clampThinkingLevel(model, requestedLevel ?? 'off'); } catch { invalid(); }
    if (kwargs.enable_thinking !== (level !== 'off') || own(kwargs, 'reasoning_effort')) invalid();
    const expected = model.samplingParamsByThinkingLevel?.[level];
    if (payload.thinking_budget_tokens !== expected?.thinking_budget_tokens ||
        payload.reasoning_effort !== expected?.reasoning_effort) invalid();
  } else if (own(kwargs, 'enable_thinking') || own(kwargs, 'reasoning_effort') ||
             own(payload, 'thinking_budget_tokens') || own(payload, 'reasoning_effort')) invalid();
  signal?.throwIfAborted(); assertCurrent();
  let P;
  try { P = await countPayload(payload, { signal }); }
  catch { signal?.throwIfAborted(); throw new ContextPolicyError('MIRA_LOCAL_COUNT_UNAVAILABLE'); }
  signal?.throwIfAborted(); assertCurrent();
  try { requireInteger(P); } catch { throw new ContextPolicyError('MIRA_LOCAL_COUNT_UNAVAILABLE'); }
  const Q = numericPolicy.minimumOutput(payload.thinking_budget_tokens !== undefined ? 'local_numeric_non_off' : 'ordinary');
  // Keep working Pi ceilings. Only recover an otherwise impossible local
  // reply envelope when Pi confirms the ceiling came from its estimate.
  // Exact native prompt room, explicit limits and model maximum still bind.
  const ceiling = R ?? model.maxTokens;
  // Fast has a legal minimum of one. Distinguish Pi's exhausted estimate
  // from a deliberate one-token ceiling; only exact local counts qualify.
  const exhausted = preferences.automatic && payload.max_tokens === 1 &&
    Math.min(ceiling, model.maxTokens, preferences.M) > 1;
  const estimatedShortfall = operationClass === "semantic" && context &&
    (exhausted || (qualifiedNumeric && payload.max_tokens < Q)) &&
    ceiling >= Q && model.maxTokens >= Q && preferences.M >= Q &&
    clampMaxTokensToContext(model, context, ceiling) === payload.max_tokens;
  const budget = evaluateRequestFit({ preferences, operationClass, P, Q, modelMaxTokens: model.maxTokens, R,
    stockOutputCeiling: estimatedShortfall ? undefined : payload.max_tokens });
  if (!budget.fits) return Object.freeze({ admitted: false, budget, promptTokens: P, estimate: 'native-exact' });
  const outgoing = { ...payload, max_tokens: budget.B };
  if (payload.thinking_budget_tokens !== undefined) {
    outgoing.thinking_budget_tokens = numericPolicy.clampThinkingBudgetToAnswerRoom(payload.thinking_budget_tokens, budget.B);
  }
  signal?.throwIfAborted(); assertCurrent();
  return Object.freeze({ admitted: true, payload: outgoing, vendorCeiling: payload.max_tokens, budget, promptTokens: P, estimate: 'native-exact' });
}
