import { createHash } from "node:crypto";

const fail = () => { throw Object.assign(new Error("MIRA_EXECUTION_CONFIGURATION_INVALID"), { code: "MIRA_EXECUTION_CONFIGURATION_INVALID" }); };
const plain = value => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype && !Array.isArray(value);
const keys = (value, expected) => plain(value) && Object.keys(value).join(",") === expected.join(",");
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const canonical = value => JSON.stringify(value);
const sha256 = value => createHash("sha256").update(canonical(value)).digest("hex");

function acceleration(value, version = 1) {
  if (!keys(value, ["mechanism", "n", "m", "minHits"]) || !["none", "ngram-simple"].includes(value.mechanism)) fail();
  if (value.mechanism === "none") {
    if (value.n !== null || value.m !== null || value.minHits !== null) fail();
    return Object.freeze({ mechanism: "none", n: null, m: null, minHits: null });
  }
  if (version === 2) {
    if (value.n !== null || value.m !== null || value.minHits !== null) fail();
    return Object.freeze({ mechanism: "ngram-simple", n: null, m: null, minHits: null });
  }
  if (value.n !== 12 || value.m !== 16 || value.minHits !== 1) fail();
  return Object.freeze({ mechanism: "ngram-simple", n: 12, m: 16, minHits: 1 });
}

function receipt(value, mechanism) {
  if (value === null) {
    if (mechanism !== "none") fail();
    return null;
  }
  if (!keys(value, ["owner", "targetKey", "revision", "configDigest"]) || value.owner !== "mirage" || !digest(value.targetKey) || !natural(value.revision) || !digest(value.configDigest)) fail();
  return Object.freeze({ owner: "mirage", targetKey: value.targetKey, revision: value.revision, configDigest: value.configDigest });
}

function qualification(value, mechanism, version = 1) {
  if (!keys(value, ["evidenceId", "executionBasisDigest", "extraHostUpperBytes", "extraGpuUpperBytes"]) || !Array.isArray(value.extraGpuUpperBytes) || value.extraGpuUpperBytes.length !== 0) fail();
  if (mechanism === "none") {
    if (value.evidenceId !== null || value.executionBasisDigest !== null || value.extraHostUpperBytes !== 0) fail();
    return Object.freeze({ evidenceId: null, executionBasisDigest: null, extraHostUpperBytes: 0, extraGpuUpperBytes: Object.freeze([]) });
  }
  if (version === 2) {
    // The legacy field name is retained for stored-shape compatibility. V2
    // carries a live configuration/resource binding, never a speed certificate.
    if (value.evidenceId !== null || !digest(value.executionBasisDigest) || !Number.isSafeInteger(value.extraHostUpperBytes) || value.extraHostUpperBytes < 1) fail();
    return Object.freeze({ ...value, extraGpuUpperBytes: Object.freeze([]) });
  }
  if (!digest(value.evidenceId) || !digest(value.executionBasisDigest) || value.extraHostUpperBytes !== 268435456) fail();
  return Object.freeze({ evidenceId: value.evidenceId, executionBasisDigest: value.executionBasisDigest, extraHostUpperBytes: 268435456, extraGpuUpperBytes: Object.freeze([]) });
}

// Durable v3 applied-execution shape. Receipt revision is deliberately not
// part of executable identity: preference metadata is not a native change.
export function normalizeExecutionConfig(value) {
  if (!keys(value, ["v", "acceleration", "intentReceipt", "qualification"]) || ![1, 2].includes(value.v)) fail();
  const configured = acceleration(value.acceleration, value.v);
  const intentReceipt = receipt(value.intentReceipt, configured.mechanism);
  const qualified = qualification(value.qualification, configured.mechanism, value.v);
  const configDigest = executionConfigDigest({ v: value.v, acceleration: configured });
  if (intentReceipt && intentReceipt.configDigest !== configDigest) fail();
  return Object.freeze({ v: value.v, acceleration: configured, intentReceipt, qualification: qualified });
}

export function executionConfigDigest(value) {
  if (!keys(value, ["v", "acceleration"]) || ![1, 2].includes(value.v)) fail();
  return sha256(Object.freeze({ v: value.v, acceleration: acceleration(value.acceleration, value.v) }));
}

// H's v1 basis is closed: unknown hardware/model/preset shape cannot mint a
// matching execution qualification.
export function executionBasisDigest(value) {
  if (!keys(value, ["v", "fileFactDigest", "artifactId", "piArtifactId", "profile", "context", "fitArgs", "cacheTypes", "devices", "threadPolicy", "hardwareDigest", "acceleration"]) || value.v !== 1 ||
    !digest(value.fileFactDigest) || !digest(value.artifactId) || !digest(value.piArtifactId) || !["quick", "everyday", "long"].includes(value.profile) || !Number.isSafeInteger(value.context) || value.context < 1 ||
    !Array.isArray(value.fitArgs) || value.fitArgs.some(item => typeof item !== "string") || !keys(value.cacheTypes, ["k", "v"]) || value.cacheTypes.k !== "q8_0" || value.cacheTypes.v !== "q8_0" ||
    !Array.isArray(value.devices) || value.devices.some(item => typeof item !== "string") || value.threadPolicy !== "vendor-default" || !digest(value.hardwareDigest)) fail();
  return sha256(Object.freeze({ v: 1, fileFactDigest: value.fileFactDigest, artifactId: value.artifactId, piArtifactId: value.piArtifactId, profile: value.profile, context: value.context,
    fitArgs: Object.freeze([...value.fitArgs]), cacheTypes: Object.freeze({ k: "q8_0", v: "q8_0" }), devices: Object.freeze([...value.devices]), threadPolicy: "vendor-default", hardwareDigest: value.hardwareDigest, acceleration: acceleration(value.acceleration) }));
}

// Same native model/fit/hardware identity; V2 uses selected vendor defaults.
export function automaticExecutionBasis(basis) {
  executionBasisDigest(basis); // validate the complete native basis first
  return Object.freeze({ ...basis, v: 2, acceleration: Object.freeze({ mechanism: "ngram-simple", n: null, m: null, minHits: null }) });
}
export function automaticExecution({ basis, intent }) {
  const nativeBasis = automaticExecutionBasis(basis);
  const configured = nativeBasis.acceleration;
  return normalizeExecutionConfig({ v: 2, acceleration: configured,
    intentReceipt: { owner: "mirage", targetKey: intent.targetKey, revision: intent.revision, configDigest: executionConfigDigest({ v: 2, acceleration: configured }) },
    // Conservative admission allowance for no-extra-model prompt lookup, not
    // a measured upper bound or a guarantee for every model. Native failures
    // retain same-target fallback; headroom is checked before load.
    qualification: { evidenceId: null, executionBasisDigest: sha256(nativeBasis), extraHostUpperBytes: 256 * 1024 * 1024, extraGpuUpperBytes: [] } });
}
export function assertAutomaticExecutionBasis(execution, basis) {
  const normalized = normalizeExecutionConfig(execution);
  if (normalized.v !== 2 || normalized.qualification.executionBasisDigest !== sha256(automaticExecutionBasis(basis))) fail();
  return normalized;
}
