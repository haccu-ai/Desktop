// S0-B (J4A-E-P1-023) — the claim/result digest/expiry helpers extracted
// from the same-run tool handoff registry (T02/T03/T04/T07/T08).
//
// The selected functions move verbatim: strict JSON validation and
// canonical-argument canonicalization (T02), bounded JSON envelopes (T02),
// stock result normalization (T07), the cell result projection (T03), and
// the closed live-path validation (T04/C-R7). All are stateless pure
// functions: the registry owner keeps every ledger and lifecycle state, and
// this module owns no module-level mutable state. The T02 finite schema
// stays defined by the registry owner and is read only at call time.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { canonicalizeRfc8785 } from "./browser-path.mjs";
import { TOOL_HANDOFF_LIMITS_AND_RESULTS as LIMITS } from "./tool-handoff.mjs";

const fail = (code, status) => Object.assign(new Error(code), { code, status });
const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");
const utf8 = (value) => Buffer.byteLength(value, "utf8");
const ENCODED_ID = /^(?:s:.+|n:-?(?:0|[1-9][0-9]*))$/u;
const SNAPSHOT_ID = /^[A-Za-z0-9_-]{22}$/u;
const IMAGE_MIME = /^image\/[a-z0-9.+-]+$/iu;
const DATA_URI = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/u;
const PATH_KEYS = ["conversationId", "messagesSha256", "outputAssistantId", "previousAssistantId", "receiptParentId", "snapshotId", "tools", "triggerUserId", "version"];
const STEERING_PATH_KEYS = [...PATH_KEYS, "steering"].sort();
const ROW_KEYS = ["id", "parentId", "toolCallId"];
const STEERING_KEYS = ["id", "text"];
const MAX_STEERING_CHARS = 16384;

// ---- strict JSON / canonicalization (T02) ----
export function assertStrictJson(value, depth = 0) {
  if (depth > LIMITS.maxJsonDepth) throw fail("MIRA_TOOL_JSON_DEPTH", 400);
  if (value === null || typeof value === "boolean" || typeof value === "string") return;
  if (typeof value === "number") { if (!Number.isFinite(value)) throw fail("MIRA_TOOL_JSON_INVALID", 400); return; }
  if (Array.isArray(value)) {
    for (const item of value) assertStrictJson(item, depth + 1);
    return;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw fail("MIRA_TOOL_JSON_INVALID", 400);
    for (const key of Object.keys(value)) assertStrictJson(value[key], depth + 1);
    return;
  }
  throw fail("MIRA_TOOL_JSON_INVALID", 400);
}
export function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}
// Strict JSON validation, then the accepted RFC8785 helper; the backend always
// recomputes — browser canonicalization is matching assistance only.
export function canonicalArguments(input, code = "MIRA_TOOL_ARG_INVALID") {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw fail(code, 400);
  assertStrictJson(input);
  const canonical = canonicalizeRfc8785(input);
  if (utf8(canonical) > LIMITS.maxArgsBytesPerCall) throw fail("MIRA_TOOL_ARG_TOO_LARGE", 413);
  return Object.freeze({ object: deepFreeze(input), canonical, digest: sha256(canonical) });
}
export function assertBoundedJson(value, maxBytes) {
  assertStrictJson(value);
  if (utf8(canonicalizeRfc8785(value)) > maxBytes) throw fail("MIRA_TOOL_ENVELOPE", 413);
}

// ---- T07 normalizeStockResult (testable pure helper) ----
// string -> one text part (empty string legal when the outcome allows).
// Nonempty array parts in order: text/input_text -> text; image_url -> image
// from a strict data URI (MIME ^image\/[a-z0-9.+-]+$, no parameters, no remote
// fetch, nonempty canonical padded base64 that round-trips byte-for-byte).
// Every unsupported part/empty array/malformed value is rejected BEFORE any
// cell change; T02 whole-envelope/depth/byte bounds are enforced before
// decoding; parts are never stringified or dropped to fit.
export function normalizeStockResult(content) {
  if (typeof content === "string") return Object.freeze([Object.freeze({ type: "text", text: content })]);
  if (!Array.isArray(content)) throw fail("MIRA_TOOL_RESULT_INVALID", 400);
  assertStrictJson(content);
  if (!content.length) throw fail("MIRA_TOOL_RESULT_EMPTY", 400);
  if (utf8(canonicalizeRfc8785(content)) > LIMITS.maxEnvelopeBytes) throw fail("MIRA_TOOL_ENVELOPE", 413);
  const parts = [];
  for (const part of content) {
    if (!part || typeof part !== "object" || Array.isArray(part)) throw fail("MIRA_TOOL_RESULT_INVALID", 400);
    if ((part.type === "text" || part.type === "input_text") && typeof part.text === "string") {
      parts.push(Object.freeze({ type: "text", text: part.text }));
      continue;
    }
    if (part.type === "image_url") {
      const source = typeof part.image_url === "string" ? part.image_url : part.image_url && typeof part.image_url.url === "string" ? part.image_url.url : null;
      if (!source) throw fail("MIRA_TOOL_RESULT_INVALID", 400);
      const match = DATA_URI.exec(source);
      if (!match || !IMAGE_MIME.test(match[1]) || !match[2].length) throw fail("MIRA_TOOL_RESULT_INVALID", 400);
      if (Buffer.from(match[2], "base64").toString("base64") !== match[2]) throw fail("MIRA_TOOL_RESULT_INVALID", 400);
      parts.push(Object.freeze({ type: "image", data: match[2], mimeType: match[1] }));
      continue;
    }
    throw fail("MIRA_TOOL_RESULT_INVALID", 400);
  }
  return Object.freeze(parts);
}

const validEncodedId = (value) => typeof value === "string" && ENCODED_ID.test(value) && utf8(value) <= LIMITS.maxNameBytes;

// ---- T04/C-R7 closed continuation metadata ----
export function validateLivePath(coord, metadata, callsCount) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)
    || !isDeepStrictEqual(Object.keys(metadata).sort(), "steering" in metadata ? STEERING_PATH_KEYS : PATH_KEYS)) throw fail("MIRA_TOOL_PATH_INVALID", 400);
  let size;
  try { size = Buffer.byteLength(canonicalizeRfc8785(metadata), "utf8"); }
  catch { throw fail("MIRA_TOOL_PATH_INVALID", 400); }
  if (size > LIMITS.maxLivePathBytes) throw fail("MIRA_TOOL_PATH_TOO_LARGE", 413);
  if (metadata.version !== 1
    || typeof metadata.snapshotId !== "string" || !SNAPSHOT_ID.test(metadata.snapshotId) || Buffer.from(metadata.snapshotId, "base64url").length !== 16
    || typeof metadata.conversationId !== "string" || metadata.conversationId !== coord.browserConversationId
    || typeof metadata.triggerUserId !== "string" || !validEncodedId(metadata.triggerUserId) || metadata.triggerUserId !== coord.triggerUserId
    || typeof metadata.previousAssistantId !== "string" || !validEncodedId(metadata.previousAssistantId)
    || typeof metadata.outputAssistantId !== "string" || !validEncodedId(metadata.outputAssistantId)
    || typeof metadata.receiptParentId !== "string" || !validEncodedId(metadata.receiptParentId)
    || typeof metadata.messagesSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(metadata.messagesSha256)
    || !Array.isArray(metadata.tools) || metadata.tools.length !== callsCount) throw fail("MIRA_TOOL_PATH_INVALID", 400);
  const ids = new Set();
  for (let index = 0; index < metadata.tools.length; index += 1) {
    const row = metadata.tools[index];
    if (!row || typeof row !== "object" || Array.isArray(row)
    || !isDeepStrictEqual(Object.keys(row).sort(), ROW_KEYS)
    || typeof row.id !== "string" || !validEncodedId(row.id)
    || typeof row.parentId !== "string" || !validEncodedId(row.parentId)
    || typeof row.toolCallId !== "string" || !row.toolCallId
    || ids.has(row.id)) throw fail("MIRA_TOOL_PATH_INVALID", 400);
    ids.add(row.id);
    const expectedParent = index === 0 ? metadata.previousAssistantId : metadata.tools[index - 1].id;
    if (row.parentId !== expectedParent) throw fail("MIRA_TOOL_PATH_INVALID", 400);
    if (row.id === metadata.outputAssistantId) throw fail("MIRA_TOOL_PATH_INVALID", 400);
  }
  const lastToolId = metadata.tools[metadata.tools.length - 1].id;
  let expectedReceiptParent = lastToolId;
  if ("steering" in metadata) {
    const steering = metadata.steering;
    if (!steering || typeof steering !== "object" || Array.isArray(steering)
      || !isDeepStrictEqual(Object.keys(steering).sort(), STEERING_KEYS)
      || typeof steering.id !== "string" || !validEncodedId(steering.id)
      || typeof steering.text !== "string" || !steering.text.trim() || steering.text.length > MAX_STEERING_CHARS
      || ids.has(steering.id) || steering.id === metadata.outputAssistantId
      || steering.id === metadata.previousAssistantId || steering.id === metadata.triggerUserId) throw fail("MIRA_TOOL_PATH_INVALID", 400);
    expectedReceiptParent = steering.id;
  }
  if (metadata.receiptParentId !== expectedReceiptParent
    || ids.has(metadata.outputAssistantId) || metadata.outputAssistantId === metadata.previousAssistantId) throw fail("MIRA_TOOL_PATH_INVALID", 400);
  return undefined;
}

// ---- T03 cell result projection ----
export const cellResult = (cell) => ({ content: cell.result.content, isError: cell.result.isError, details: cell.result.details, groupId: cell.groupId, ordinal: cell.ordinal, piCallId: cell.piCallId, class: cell.class, name: cell.name, canonicalArgumentsDigest: cell.canonicalArgumentsDigest });

// Null authorizes the existing atomic consumption. Every other return is
// terminal for this transport attempt; only the registry mutates the cell.
export function claimDispatch({ coord, slot, cell, claimId, effectClass, name, digest, recovery, now, retiring }) {
  if (!cell?.claim || cell.claim.id !== claimId) throw fail("MIRA_TOOL_CLAIM_STALE", 409);
  if (cell.recoveryUsed || (!recovery && cell.state !== "claimed")) throw fail("MIRA_TOOL_CLAIM_CONSUMED", 409);
  if (cell.class !== effectClass || cell.name !== name || cell.canonicalArgumentsDigest !== digest) throw fail("MIRA_TOOL_CLAIM_MISMATCH", 409);
  if (recovery) {
    if (coord.fenced || slot.state !== "active" || slot.controller.signal.aborted || retiring
      || slot.group.accepted || slot.group.sink || slot.group.webPermission || now >= slot.group.deadline
      || effectClass === "browser_external_mcp") throw fail("MIRA_TOOL_CLAIM_STALE", 409);
    // A consumed token identifies its receipt until group settlement, never
    // fresh authority. Never infer a result for a still-running invocation.
    if (cell.state === "recorded" && cell.reply !== undefined) {
      const key = effectClass === "managed_mira" ? "callToolResult" : "response";
      return { recovered: { ...cell.receipt, [key]: JSON.parse(cell.reply) } };
    }
    if (cell.state === "consumed") return { inFlight: true };
    if (cell.state !== "claimed") throw fail("MIRA_TOOL_CLAIM_CONSUMED", 409);
  }
  if (cell.claim.invalid || now >= cell.claim.expiry) throw fail("MIRA_TOOL_CLAIM_EXPIRED", 409);
  if (!recovery) return null;
  const safeRead = effectClass === "managed_mira" ? name === "search_project_sources"
    : effectClass === "llama_mcp" && ["web_search_web", "documents_read_document", "documents_list_documents"].includes(name);
  return safeRead ? null : { notDispatched: true };
}
