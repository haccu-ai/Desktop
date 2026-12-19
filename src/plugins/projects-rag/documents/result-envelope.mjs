import { ID } from "./operation-permit.mjs";

const failureText = Object.freeze({
  DOCUMENT_SCOPE_DENIED: "Document access was denied.",
  DOCUMENT_SCOPE_EXPIRED: "The document operation expired.",
  DOCUMENT_INPUT_INVALID: "The document input is invalid.",
  DOCUMENT_UNSUPPORTED_FORMAT: "This document format is unsupported.",
  DOCUMENT_LIMIT_EXCEEDED: "The document exceeds an operation limit.",
  DOCUMENT_OPERATION_FAILED: "The document operation failed.",
  DOCUMENT_CLEANUP_DEBT: "Document cleanup could not be confirmed.",
});
const own = (value, keys) =>
  value && typeof value === "object" && !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
const bytes = (value, maximum) => typeof value === "string" && Buffer.byteLength(value) <= maximum;
const tool = (value) => typeof value === "string" && /^documents_[a-z][a-z0-9_]{0,95}$/.test(value);
const path = (value) => typeof value === "string" && /^outputs\/(?!.*(?:^|\/)\.?(?:\/|$))[A-Za-z0-9][A-Za-z0-9._ -]*(?:\/[A-Za-z0-9][A-Za-z0-9._ -]*)*$/.test(value);
const hash = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const fail = () => { throw Object.assign(new Error("DOCUMENT_RESULT_ENVELOPE_INVALID"), { code: "DOCUMENT_RESULT_ENVELOPE_INVALID" }); };

function extraction(value) {
  if (value === null) return null;
  if (!own(value, ["schema", "text", "format", "totalPages", "pagesProcessed", "truncated", "reason", "language"]) ||
      value.schema !== 1 || !bytes(value.text, 1024 * 1024) ||
      !/^[a-z0-9-]{1,32}$/.test(value.format) ||
      !(value.totalPages === null || integer(value.totalPages, 1, Number.MAX_SAFE_INTEGER)) ||
      !(value.pagesProcessed === null || integer(value.pagesProcessed, 0, Number.MAX_SAFE_INTEGER)) ||
      typeof value.truncated !== "boolean" ||
      ![null, "page_limit", "text_limit"].includes(value.reason) ||
      ![null, "eng"].includes(value.language) ||
      (value.totalPages !== null && value.pagesProcessed !== null && value.pagesProcessed > value.totalPages)) fail();
  return Object.freeze({ ...value });
}

function outputs(value, expected) {
  if (!Array.isArray(value) || value.length > 2 || value.length !== expected.length) fail();
  const seen = new Set();
  return Object.freeze(value.map((item, index) => {
    const required = expected[index];
    if (!own(item, ["relativePath", "mediaType", "bytes", "sha256"]) || !path(item.relativePath) ||
        item.relativePath !== required.relativePath || item.mediaType !== required.mediaType ||
        !integer(item.bytes, 0, 67108864) || !hash(item.sha256) || seen.has(item.relativePath)) fail();
    seen.add(item.relativePath); return Object.freeze({ ...item });
  }));
}

export function validateDocumentEnvelope(value, expected) {
  if (!own(expected, ["operationId", "invocationId", "toolName", "outputs"]) || !ID.test(expected.operationId) ||
      !ID.test(expected.invocationId) || !tool(expected.toolName) || !Array.isArray(expected.outputs) || expected.outputs.length > 2 ||
      !expected.outputs.every((item) => own(item, ["relativePath", "mediaType"]) && path(item.relativePath) && typeof item.mediaType === "string") ||
      new Set(expected.outputs.map((item) => item.relativePath)).size !== expected.outputs.length) fail();
  if (!own(value, ["v", "operationId", "invocationId", "toolName", "ok", "text", "extraction", "outputs", "errorCode"]) ||
      value.v !== 1 || value.operationId !== expected.operationId || value.invocationId !== expected.invocationId ||
      value.toolName !== expected.toolName || typeof value.ok !== "boolean" || !bytes(value.text, 1024 * 1024) ||
      Buffer.byteLength(JSON.stringify(value)) > 32 * 1024 * 1024) fail();
  // A settled failure carries extraction:null and outputs:[] even for a tool
  // that expected one/two outputs on success: branch on ok:false before the
  // successful output cardinality check.
  const failure = value.ok === false;
  const result = Object.freeze({ ...value, extraction: extraction(value.extraction), outputs: outputs(value.outputs, failure ? [] : expected.outputs) });
  if (result.ok ? result.errorCode !== null : !(result.errorCode in failureText) || result.text !== failureText[result.errorCode] || result.extraction !== null || result.outputs.length !== 0) fail();
  if (!result.ok && result.outputs.length) fail();
  return result;
}

export function encodeDocumentEnvelope(value, expected) {
  const encoded = JSON.stringify(validateDocumentEnvelope(value, expected));
  if (Buffer.byteLength(encoded) > 32 * 1024 * 1024) fail();
  return encoded;
}
