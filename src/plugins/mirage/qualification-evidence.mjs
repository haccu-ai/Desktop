import { createHash } from "node:crypto";

const invalid = code => Object.assign(new Error(code), { code });
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function depth(value, level = 0) {
  if (level > 64) throw invalid("MIRAGE_H_EVIDENCE_DEPTH");
  if (value === null || ["string", "boolean", "number"].includes(typeof value)) {
    if (typeof value === "number" && !Number.isFinite(value)) throw invalid("MIRAGE_H_EVIDENCE_JSON");
    return;
  }
  if (!value || typeof value !== "object") throw invalid("MIRAGE_H_EVIDENCE_JSON");
  for (const item of Array.isArray(value) ? value : Object.values(value)) depth(item, level + 1);
}

function parse(bytes, code) {
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    depth(value);
    return value;
  } catch (error) {
    if (error?.code) throw error;
    throw invalid(code);
  }
}

// The H evaluator receives captured bytes only.  It never opens files or lets
// an observation substitute a claimed hash for the corresponding payload.
export function readHEvidence(observation, evidence) {
  if (!observation || typeof observation !== "object" || !evidence || typeof evidence !== "object" ||
    !Object.keys(evidence).every(key => key === "scopeBytes" || key === "blobs") ||
    !(evidence.scopeBytes instanceof Uint8Array) || !Array.isArray(evidence.blobs) || evidence.blobs.length > 256) {
    throw invalid("MIRAGE_H_EVIDENCE_INVALID");
  }
  let total = evidence.scopeBytes.byteLength;
  if (total > 16 * 1024 * 1024) throw invalid("MIRAGE_H_EVIDENCE_LIMIT");
  const scopeBytes = Buffer.from(evidence.scopeBytes);
  const scope = parse(scopeBytes, "MIRAGE_H_SCOPE_INVALID");
  const blobs = new Map();
  for (const blob of evidence.blobs) {
    if (!blob || Object.getPrototypeOf(blob) !== Object.prototype ||
      Object.keys(blob).sort().join(",") !== "bytes,sha256" || !digest(blob.sha256) ||
      !(blob.bytes instanceof Uint8Array)) throw invalid("MIRAGE_H_EVIDENCE_INVALID");
    const value = Buffer.from(blob.bytes);
    total += value.byteLength;
    if (value.byteLength > 16 * 1024 * 1024 || total > 64 * 1024 * 1024 || blobs.has(blob.sha256) ||
      createHash("sha256").update(value).digest("hex") !== blob.sha256) {
      throw invalid("MIRAGE_H_EVIDENCE_INVALID");
    }
    blobs.set(blob.sha256, value);
  }
  return Object.freeze({
    scope: Object.freeze(scope),
    scopeBytes,
    scopeSha256: createHash("sha256").update(scopeBytes).digest("hex"),
    blobs,
    resolve(sha256) {
      if (!digest(sha256) || !blobs.has(sha256)) throw invalid("MIRAGE_H_EVIDENCE_REFERENCE");
      return Buffer.from(blobs.get(sha256));
    },
  });
}
