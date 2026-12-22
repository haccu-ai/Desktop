import { standingText } from "./prompt.mjs";
import uiText from "../../../config/ui-text.json" with { type: "json" };

// A normal end of generation is not an answer. Pi retains its original
// message; publish just the existing failure row, not an empty assistant.
export function emptyAnswer(message, afterTools = false) {
  if (message?.stopReason !== "stop" || !Array.isArray(message.content)) return false;
  if (message.content.some(part => part?.type === "toolCall")) return false;
  const text = message.content.filter(part => part?.type === "text" && typeof part.text === "string")
    .map(part => part.text).join("").trim();
  if (!text) return true;
  // Some models emit a bare Qwen function envelope as the final *text*
  // after tool results. Never interpret it as executable or discard prose,
  // quoted examples or code fences. Pi keeps the unmodified native entry.
  const close = "</tool_call>";
  if (!afterTools || !text.endsWith(close)) return false;
  // Every block must be bare. Intervening prose is part of the answer.
  return text.slice(0, -close.length).split(close).every(block =>
    /^\s*<tool_call>\s*<function=[\w.-]+>/.test(block) &&
    block.trimEnd().endsWith("</function>"));
}

// Failed attempts are not independent browser messages or search hits.
export const unpublishedAttempt = (message, hasTools) =>
  ["error", "aborted", "length"].includes(message?.stopReason) || emptyAnswer(message, hasTools);

// Never stream a provisional length stop. Once the operation settles, retain
// plain answer text if it reached the actual configured ceiling. A one-token
// clamp, diagnostics, private reasoning and truncated tool arguments are not
// a partial answer. Discarded retries never contribute to the final row.
export function terminalPartialText(record) {
  const reply = record.terminalProviderReply, receipt = record.receipts?.semantic;
  if (reply?.stopReason !== "length" || record.publicReplies || !receipt?.admitted ||
      !record.operation?.operationId || receipt.operationId !== record.operation.operationId ||
      record.settled?.at(-1)?.role !== "assistant" || record.settled.at(-1).message !== reply || !Array.isArray(reply.content) ||
      reply.content.some(part => part.type === "toolCall")) return "";
  const limit = receipt.budget?.B, model = record.route?.target?.model;
  if (!(limit > 1 && reply.usage?.output >= limit) || reply.model !== model?.id ||
      reply.provider !== model?.provider || !(limit === model.maxTokens ||
        (record.preferences?.automatic === false && limit === record.preferences.M))) return "";
  return reply.content.filter(part => part.type === "text" && typeof part.text === "string")
    .map(part => part.text).join("");
}

// Provider diagnostics can contain credentials even in plain prose. Only quote
// complete, recognized messages. All other public explanations are MIRA's.
function guided(prompt, contributions) {
  try { const block = standingText(contributions); return block !== "" && typeof prompt === "string" && prompt.includes(block); }
  catch { return false; }
}
export function providerFailure(record, contributions) {
  const target = record.route?.target;
  const reply = record.terminalProviderReply;
  if (!target || !reply || reply.provider !== target.model.provider || reply.model !== target.model.id) return null;
  const identity = {target:target.identity, personaId:record.personaId, speaker:record.persona?.title ?? null};
  if (emptyAnswer(reply, record.hasTools)) return {...identity, source:"unknown", message:uiText.model.emptyAnswer};
  const receipt = record.receipts?.semantic;
  const currentReceipt = receipt && receipt.operationId === record.operation?.operationId;
  const outputUnfit = typeof reply.errorMessage === "string" && /\bMIRA_OUTPUT_POLICY_UNFIT\b/.test(reply.errorMessage);
  if (target.kind === "local" && currentReceipt && receipt.singleTokenContext &&
      (reply.stopReason === "length" || (reply.stopReason === "error" && !receipt.admitted && outputUnfit))) {
    return {...identity, source:"admission", message:uiText.model.limitedReply};
  }
  if (reply.stopReason !== "error") return null;
  if (currentReceipt && !receipt.admitted && receipt.budget?.failure === "fixed_ceiling" && outputUnfit) {
    return {...identity, source:"admission", message:"This model needs more room to reply. Increase the output limit or choose another model."};
  }
  if (currentReceipt && !receipt.admitted && receipt.budget?.failure === "prompt_pressure" &&
      typeof reply.errorMessage === "string" && /\bMIRA_CONTEXT_OPERATION_NEEDS_ROOM\b/.test(reply.errorMessage) &&
      guided(record.systemPrompt, contributions)) {
    return {...identity, source:"admission", message:"This chat needs a model with a larger context to continue."};
  }
  if (target.kind !== "hosted") return null;
  const unknown = {...identity, source:"unknown", message:"No public error details are available."};
  if (typeof reply.errorMessage !== "string" || reply.errorMessage.length > 32768) return unknown;
  if (target.profileId === "openai-chatgpt") {
    const codes = {subscription_sharing_usage_limit_exceeded:"planLimit",
      subscription_sharing_usage_unavailable:"planUnavailable", subscription_sharing_user_not_eligible:"planIneligible"};
    const text = reply.errorMessage.split("\n", 1)[0];
    let code = /^([a-z_]+):/.exec(text)?.[1];
    const body = /^(?:OpenAI API error \(\d{3}\): |\d{3}[: ]+)\s*(?:\d{3} )?(\{.*\})$/.exec(text);
    if (body) {
      try { const data = JSON.parse(body[1]); code = data.error?.code ?? data.code; } catch { /* Use the normal public error below. */ }
    }
    if (Object.hasOwn(codes, code)) return {...identity, source:"status", message:uiText.modelProviders[codes[code]]};
  }
  const match = /^(?:Error:\s*)?([45]\d\d)\b[:\s]*(.*)$/s.exec(reply.errorMessage);
  if (!match) {
    const firstLine = reply.errorMessage.split(/[\r\n]/, 1)[0].trim();
    const network = /^(?:Connection (?:error|refused|reset|timed out)|Request timed out|Network error|Failed to fetch|fetch failed)\.?$/i;
    return network.test(firstLine) ? {...identity, source:"connection", message:firstLine} : unknown;
  }
  const status = {...identity, source:"status", message:"HTTP " + match[1]};
  let message = match[2];
  if (message.startsWith("{")) {
    try { const body = JSON.parse(message); message = body.error?.message ?? body.message; }
    catch { return status; }
  }
  if (typeof message !== "string") return status;
  message = message.trim();
  if (/^(?:Add usage credits|Insufficient credits|Insufficient quota|Rate limit exceeded|Too many requests|Invalid API key|Model not found)\.?$/i.test(message))
    return {...identity, message};
  if (["402","403","429"].includes(match[1]) && /\b(?:add (?:usage )?credits|insufficient (?:credits|quota)|requires? (?:a |an )?(?:paid|pro|premium) (?:plan|subscription)|upgrade (?:your |to a paid )plan)\b/i.test(message))
    return {...status, message:status.message + " — The provider indicates that this model requires a different plan or more credits."};
  return status;
}

// Only the existing settings, authentication, credit and missing-model
// paths require intervention. Transient failures leave the selection alone.
export function needsModelChoice(failure) {
  if (!failure) return false;
  if (failure.source === "admission") return true;
  if (failure.source === undefined)
    return /^(?:Add usage credits|Insufficient credits|Insufficient quota|Invalid API key|Model not found)\.?$/i.test(failure.message);
  return failure.source === "status" && (/^HTTP (?:401|402|403|404)\b/.test(failure.message) ||
    failure.message.startsWith("HTTP 429 — ") ||
    failure.message === uiText.modelProviders.planLimit || failure.message === uiText.modelProviders.planIneligible);
}

// Pi retains the original diagnostic in its session. Only classify it here:
// neither provider prose nor identifiers belong in a saved conversation.
export function personaFailureReason(record, failure) {
  if (!record.persona || !failure) return null;
  if (failure.source === "admission") return failure.message;
  const {planLimit, planUnavailable, planIneligible} = uiText.modelProviders;
  if (failure.source === "status" && [planLimit, planUnavailable, planIneligible].includes(failure.message)) return failure.message;
  const reply = record.terminalProviderReply;
  if (reply.stopReason !== "error" || record.route.target.kind !== "hosted") return null;
  const raw = reply.errorMessage;
  if (typeof raw !== "string" || raw.length > 32768) return null;
  const line = raw.split(/[\r\n]/,1)[0].trim();
  const status = /^HTTP ([45]\d\d)\b/.exec(failure.message)?.[1] ??
    /^(?:[\w .-]+ error \()?([45]\d\d)\b/i.exec(line)?.[1];
  let reason = line;
  const start = line.indexOf("{");
  if (start >= 0) {
    try {
      const body = JSON.parse(line.slice(start));
      const error = body?.error ?? body;
      reason = [error?.code,error?.type,error?.message].filter(value => typeof value === "string").join(" ");
    } catch { reason = line.slice(0,start); }
  }
  const text = reason.replace(/[_-]/g," ");
  if (/\b(?:usage limit|quota exceeded|insufficient quota|exceeded your (?:current )?quota)\b/i.test(text))
    return reply.provider === "openai-codex" || record.route.target.profileId === "openai-chatgpt"
      ? "Your ChatGPT subscription has reached its usage limit. Try again after it resets."
      : "The provider’s usage limit has been reached. Try again after it resets.";
  if (status === "402" || /\b(?:insufficient credits|add (?:usage )?credits|credit balance is too low)\b/i.test(text))
    return "The provider needs more credits to answer.";
  if (status === "401" || /\b(?:invalid api key|authentication error|expired token)\b/i.test(text))
    return "The provider rejected the sign-in. Reconnect it in Models.";
  if (status === "403") return "The provider hasn’t allowed access to this model.";
  if (/\bmodel not found\b/i.test(text)) return "The provider couldn’t find this model.";
  if (/\b(?:context length exceeded|maximum context length|prompt is too long)\b/i.test(text))
    return "This conversation is too long for the model.";
  if (status === "429" || /\b(?:rate limit|too many requests)\b/i.test(text))
    return "The provider is receiving too many requests. Try again shortly.";
  if (status === "408" || status === "504" || /\b(?:timed out|timeout)\b/i.test(text))
    return "The provider took too long to respond. Try again.";
  if (failure.source === "connection") return "HACCU couldn’t reach the provider. Check your connection.";
  if (status?.startsWith("5") || /\boverloaded error\b/i.test(text))
    return "The provider is temporarily unavailable. Try again shortly.";
  return "The provider couldn’t complete this request and didn’t give a clear reason.";
}
