import { createHash } from "node:crypto";
import { prefersJsonSchemaStrictSampling } from "@earendil-works/pi-ai/api/constrained-sampling";

// In a native tool-changing transcript Pi can also send a declaration inside
// a message, rather than putting every definition in the top-level tools list.
function wireTools(payload) {
  const tools = [...(payload?.tools ?? [])];
  for (const message of payload?.messages ?? []) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type === "tool_addition" && block.tool?.type === "tool_definition") tools.push(block.tool.definition);
    }
  }
  return tools;
}

const digest = text => createHash("sha256").update(text).digest("hex");

// Pi may rebuild the input schema when dropping strict sampling. Everything
// outside those definitions must still describe the original request.
function signature(payload, tools) {
  const definitions = new Set(tools);
  const envelope = JSON.stringify(payload, (_key, value) => {
    if (!definitions.has(value)) return value;
    const {strict, input_schema, ...rest} = value;
    return rest;
  });
  return {envelope:digest(envelope), tools:tools.map(tool => ({
    strict:tool.strict, schema:digest(JSON.stringify(tool.input_schema ?? null))
  }))};
}

function isDowngrade(prior, next) {
  if (prior.envelope !== next.envelope || prior.tools.length !== next.tools.length) return false;
  let downgraded = false;
  for (const [i, tool] of next.tools.entries()) {
    const old = prior.tools[i];
    if (old.strict === true && tool.strict === undefined) downgraded = true;
    else if (tool.strict !== old.strict || tool.schema !== old.schema) return false;
  }
  return downgraded;
}

// Pi alone decides whether to retry. Its Anthropic adapter rebuilds preferred
// strict tools after a rejected request, before it publishes any stream events.
// Admit that rebuilt payload once; never grant retries to an ordinary callback.
export function guardProviderPayload(model, context, options, duplicate) {
  let calls = 0, first, rejected = false;
  const preferred = model.api === "anthropic-messages" && (context.tools?.some(prefersJsonSchemaStrictSampling) ||
    context.messages?.some(message => message.role === "system" && message.toolsAdded?.some(prefersJsonSchemaStrictSampling)));
  const dispatch = options.fetch ?? globalThis.fetch;
  const onPayload = async function (payload, resolvedModel) {
    const tools = preferred ? wireTools(payload) : [];
    const attempt = ++calls;
    if (attempt > 1 && !(attempt === 2 && rejected && isDowngrade(first, signature(payload, tools)))) throw duplicate();
    // Snapshot before a supplied onPayload hook can edit the vendor object.
    const candidate = attempt === 1 && tools.some(tool => tool.strict === true) ? signature(payload, tools) : undefined;
    const value = await options.onPayload(payload, resolvedModel);
    if (attempt === 1) first = candidate;
    return value;
  };
  if (!preferred) return {...options, onPayload};
  return {...options, onPayload, async fetch(...args) {
    const response = await dispatch(...args);
    rejected = calls === 1 && first !== undefined && response.status === 400;
    return response;
  }};
}
