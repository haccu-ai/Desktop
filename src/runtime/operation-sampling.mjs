// Vendor: Pi 1.11.0 StreamOptions.samplingParams (merged over Model.samplingParams and
// samplingParamsByThinkingLevel, then over the named request fields, by the openai-completions adapter).
const compatibleProvider = /^mira-compatible-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const snakeCase = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
// Request-level keys outrank the model's reasoning keys and named fields, so output room,
// reasoning and payload structure must never be reachable through a sampling override.
const reserved = new Set([
  "model", "messages", "tools", "tool_choice", "stream", "stream_options", "store", "prompt_cache_key",
  "max_tokens", "max_completion_tokens", "max_output_tokens", "n_predict",
  "reasoning_effort", "reasoning_format", "enable_thinking", "chat_template_kwargs",
  "thinking_budget_tokens", "reasoning_budget_tokens", "thinking_budget",
]);
const failure = (code) => Object.assign(new Error(code), { code });

export function isSamplingTarget(model) {
  return model?.api === "openai-completions" && typeof model.provider === "string" &&
    (model.provider === "llama.cpp" || compatibleProvider.test(model.provider));
}

function thinkingLevelKeys(model) {
  const keys = new Set();
  for (const params of Object.values(model.samplingParamsByThinkingLevel ?? {})) for (const key of Object.keys(params ?? {})) keys.add(key);
  return keys;
}

function validate(model, overrides) {
  if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides) ||
      Object.getPrototypeOf(overrides) !== Object.prototype || !Object.isFrozen(overrides)) throw failure("MIRA_SAMPLING_INVALID");
  const own = Reflect.ownKeys(overrides);
  const blocked = thinkingLevelKeys(model);
  for (const key of own) {
    if (typeof key !== "string" || !snakeCase.test(key) || typeof overrides[key] !== "number" || !Number.isFinite(overrides[key])) throw failure("MIRA_SAMPLING_INVALID");
    if (reserved.has(key) || blocked.has(key)) throw failure("MIRA_SAMPLING_RESERVED_KEY");
  }
  return own.length;
}

// Returns the caller's options object itself when there is nothing to apply. Caller-supplied
// samplingParams keys outrank stored overrides; nothing else in options is touched.
export function applyOperationSampling(model, options, samplingFor) {
  if (typeof samplingFor !== "function" || !isSamplingTarget(model)) return options;
  const overrides = samplingFor(model);
  if (overrides === undefined) return options;
  if (!validate(model, overrides)) return options;
  return { ...options, samplingParams: { ...overrides, ...options.samplingParams } };
}
