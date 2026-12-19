import { createHash } from "node:crypto";
import { canonicalizeRfc8785 } from "./browser-path.mjs";

const invalid = () => { throw Object.assign(new Error("MIRA_BROWSER_MESSAGE_INVALID"), { code: "MIRA_BROWSER_MESSAGE_INVALID", status: 409 }); };
const digest = value => createHash("sha256").update(canonicalizeRfc8785(value)).digest("hex");

// Frozen ChatService.sendMessage optionally omits this one presentation field.
// The full request digest remains mandatory in the version3 snapshot.
export function browserMessageIdentitySha256(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) invalid();
  if (message.role !== "assistant") return digest(message);
  const { reasoning_content, ...identity } = message;
  if (reasoning_content !== undefined && reasoning_content !== null && typeof reasoning_content !== "string") invalid();
  return digest(identity);
}

export function browserMessageCorrelationDigests(message) {
  const requestMessageSha256 = digest(message);
  return Object.freeze(message.role === "assistant"
    ? { requestMessageSha256, requestMessageIdentitySha256: browserMessageIdentitySha256(message) }
    : { requestMessageSha256 });
}

// These are ephemeral wire records, not another canonical transcript or serializer.
// Prefix is the exact admitted terminal browser row; delta is the emitted append.
export function appendBrowserAssistant(prefix, { content, reasoningContent }) {
  if (!prefix || prefix.role !== "assistant" || typeof prefix.content !== "string" ||
    Object.keys(prefix).some(key => !["role", "content", "reasoning_content"].includes(key)) ||
    prefix.reasoning_content !== undefined && typeof prefix.reasoning_content !== "string" ||
    typeof content !== "string" || typeof reasoningContent !== "string") invalid();
  const reasoning = (prefix.reasoning_content || "") + reasoningContent;
  return Object.freeze({ role: "assistant", content: prefix.content + content,
    ...(reasoning ? { reasoning_content: reasoning } : {}) });
}
