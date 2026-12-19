import { ContextPolicyError, requireInteger, requirePreferences } from './errors.mjs';
import { clampMaxTokensToContext } from "@earendil-works/pi-ai/api/simple-options";
import { evaluateRequestFit } from './request-fit.mjs';

const own = (value, key) => Object.hasOwn(value, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = () => { throw new ContextPolicyError('MIRA_HOSTED_PAYLOAD_INVALID'); };
function tools(payload) {
  if (payload.tools !== undefined && !Array.isArray(payload.tools)) invalid();
  return payload.tools ?? [];
}
function estimate(projection) {
  try {
    const json = JSON.stringify(projection);
    if (typeof json !== 'string') invalid();
    return Math.ceil(json.length / 3);
  } catch { invalid(); }
}
function cap(payload, name) {
  if (!own(payload, name)) invalid();
  try { return requireInteger(payload[name]); } catch { invalid(); }
}

// Input is the complete vendor payload AFTER the preserved original onPayload.
// kind comes from the admitted API binding, never model/browser payload metadata.
export function admitHostedPayload({ kind, directSubscription = false, payload, preferences, operationClass,
  modelMaxTokens, modelContextWindow, model, context, R, clampThinkingBudgetToAnswerRoom }) {
  if (!object(payload) || typeof kind !== 'string') invalid();
  const capKinds = { completions: ['max_tokens','max_completion_tokens'],
    responses: ['max_output_tokens'], codex: ['max_output_tokens'], anthropic: ['max_tokens'] };
  const allowedCaps = Object.hasOwn(capKinds, kind) ? capKinds[kind] : null;
  if (!allowedCaps || ['max_tokens','max_completion_tokens','max_output_tokens']
    .some(name => own(payload, name) && !allowedCaps.includes(name))) invalid();
  let projection, field, stockOutputCeiling, Q = 1;
  if (kind === 'completions') {
    if (!Array.isArray(payload.messages)) invalid();
    const fields = ['max_tokens','max_completion_tokens'].filter(name => own(payload, name));
    if (fields.length !== 1) invalid();
    field = fields[0]; stockOutputCeiling = cap(payload, field);
    projection = { messages: payload.messages, tools: tools(payload) };
  } else if (kind === 'responses' || kind === 'codex') {
    if (!Array.isArray(payload.input) || (payload.instructions !== undefined && typeof payload.instructions !== 'string')) invalid();
    projection = { instructions: payload.instructions ?? '', input: payload.input, tools: tools(payload) };
    if (directSubscription) Q = 16;
    if (directSubscription && (kind !== 'responses' || own(payload, 'max_output_tokens'))) invalid();
    if ((kind === 'responses' && !directSubscription) || own(payload, 'max_output_tokens')) { field = 'max_output_tokens'; stockOutputCeiling = cap(payload, field); Q = 16; }
  } else if (kind === 'anthropic') {
    if (!Array.isArray(payload.messages) || (payload.system !== undefined && typeof payload.system !== 'string' && !Array.isArray(payload.system))) invalid();
    projection = { system: payload.system ?? '', messages: payload.messages, tools: tools(payload) };
    field = 'max_tokens'; stockOutputCeiling = cap(payload, field);
    if (payload.thinking !== undefined) {
      if (!object(payload.thinking) || !['enabled','adaptive','disabled'].includes(payload.thinking.type)) invalid();
      if (payload.thinking.type === 'enabled') {
        try { requireInteger(payload.thinking.budget_tokens, 1024); } catch { invalid(); }
        if (typeof clampThinkingBudgetToAnswerRoom !== 'function') invalid();
        Q = 2048;
      }
    }
  } else invalid();
  requirePreferences(preferences);
  // Codex rounds its clamped output up to the protocol minimum on the wire.
  // Only at that boundary do we need Pi's public, pre-rounding result.
  if (kind === 'codex' && stockOutputCeiling === Q && field && (R ?? modelMaxTokens) >= Q &&
      modelMaxTokens >= Q && (preferences.automatic || preferences.M >= Q)) {
    const room = clampMaxTokensToContext(model, context, R ?? modelMaxTokens);
    if (room < Q) return Object.freeze({ admitted: false,
      budget: { Q, B: room, fits: false, failure: 'prompt_pressure' }, estimate: 'vendor' });
  }
  // Pi has already clamped its wire cap against this window. A lower
  // operation limit is numeric: enforcing it needs no second prompt estimate.
  if (preferences.automatic && preferences.C === modelContextWindow) {
    const ceiling = Math.min(requireInteger(modelMaxTokens, 1),
      R === undefined ? Infinity : requireInteger(R), stockOutputCeiling ?? Infinity);
    const budget = Object.freeze({ Q, B: field ? ceiling : null, fits: ceiling >= Q,
      failure: ceiling < Q ? 'fixed_ceiling' : null });
    if (!budget.fits) return Object.freeze({ admitted: false, budget });
    let outgoing = payload;
    if (field && ceiling < stockOutputCeiling) {
      outgoing = { ...payload, [field]: ceiling };
      if (kind === 'anthropic' && payload.thinking?.type === 'enabled') {
        outgoing.thinking = { ...payload.thinking, budget_tokens: clampThinkingBudgetToAnswerRoom(payload.thinking.budget_tokens, ceiling) };
      }
    }
    return Object.freeze({ admitted: true, payload: outgoing, budget, estimate: 'vendor',
      ...(field ? {} : { remoteOutputCap: 'provider-managed' }) });
  }
  const P = estimate(projection);
  const budget = evaluateRequestFit({ preferences, operationClass, P, Q, modelMaxTokens, R, stockOutputCeiling });
  if (!budget.fits) return Object.freeze({ admitted: false, budget, estimatedPromptTokens: P, estimate: 'conservative' });
  const outgoing = { ...payload };
  if (field) outgoing[field] = budget.B;
  if (kind === 'anthropic' && payload.thinking?.type === 'enabled') {
    let thinkingBudget;
    try { thinkingBudget = clampThinkingBudgetToAnswerRoom(payload.thinking.budget_tokens, budget.B); } catch { invalid(); }
    if (!Number.isSafeInteger(thinkingBudget) || thinkingBudget < 1024 || thinkingBudget >= budget.B) invalid();
    outgoing.thinking = { ...payload.thinking, budget_tokens: thinkingBudget };
  }
  return Object.freeze({ admitted: true, payload: outgoing, budget, estimatedPromptTokens: P,
    estimate: 'conservative', ...((kind === 'codex' || directSubscription) && !field ? { remoteOutputCap: 'provider-managed' } : {}) });
}
