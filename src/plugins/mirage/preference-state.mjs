import { createHash } from "node:crypto";

const invalid = () => { throw new Error("MIRAGE_PREFERENCE_INVALID"); };
const exact = (value, names) => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).join(",") === names.join(",");
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const text = bytes => {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { invalid(); }
};

function desired(value, version) {
  if (!exact(value, ["enabled", "mechanism", "parameters"]) || typeof value.enabled !== "boolean") invalid();
  if (!value.enabled) {
    if (value.mechanism !== "none" || value.parameters !== null) invalid();
    return Object.freeze({ enabled: false, mechanism: "none", parameters: null });
  }
  if (version === 2 && value.mechanism === "ngram-simple" && value.parameters === null) return Object.freeze({ enabled: true, mechanism: "ngram-simple", parameters: null });
  if (value.mechanism !== "ngram-simple" || !exact(value.parameters, ["n", "m", "minHits"]) || value.parameters.n !== 12 || value.parameters.m !== 16 || value.parameters.minHits !== 1) invalid();
  return Object.freeze({ enabled: true, mechanism: "ngram-simple", parameters: null });
}
function disposition(value, revision) {
  if (value === null) return null;
  if (!exact(value, ["status", "reason", "qualificationId", "failedRevision"]) || !["disabled", "pending", "active_qualified", "automatic_requested", "fallback", "unavailable"].includes(value.status) || ![null, "busy", "unsupported_for_current_configuration", "failed_qualification", "native_failure", "resource_pressure", "fallback_failed"].includes(value.reason) || !(value.qualificationId === null || digest(value.qualificationId)) || !(value.failedRevision === null || natural(value.failedRevision) && value.failedRevision <= revision)) invalid();
  return Object.freeze({ status: value.status, reason: value.reason, qualificationId: value.qualificationId, failedRevision: value.failedRevision });
}
function record(value, version) {
  if (!exact(value, ["targetKey", "revision", "desired", "lastDisposition"]) || !digest(value.targetKey) || !natural(value.revision)) invalid();
  const next = desired(value.desired, version);
  let lastDisposition = disposition(value.lastDisposition, value.revision);
  if (version === 1 && lastDisposition?.reason === "failed_qualification") lastDisposition = null;
  return Object.freeze({ targetKey: value.targetKey, revision: value.revision, desired: next, lastDisposition });
}

export function parseAccelerationPreferences(bytes) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array) || Buffer.byteLength(bytes) > 4 * 1024 * 1024) invalid();
  let value; try { value = JSON.parse(text(bytes)); } catch { invalid(); }
  if (!exact(value, ["v", "records"]) || ![1, 2].includes(value.v) || !Array.isArray(value.records)) invalid();
  const records = value.records.map(row => record(row, value.v));
  for (let index = 1; index < records.length; index += 1) if (records[index - 1].targetKey >= records[index].targetKey) invalid();
  return Object.freeze({ v: 2, records: Object.freeze(records) });
}

export function roleStateBytes(value) {
  const parsed = parseAccelerationPreferences(Buffer.from(JSON.stringify(value)));
  return Buffer.from(`${JSON.stringify({ v: 2, records: parsed.records })}\n`, "utf8");
}

export function accelerationTargetKey(fileFactDigest) {
  if (!digest(fileFactDigest)) invalid();
  return createHash("sha256").update(JSON.stringify({ v: 1, kind: "local", fileFactDigest })).digest("hex");
}
