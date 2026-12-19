import { createHash } from "node:crypto";
import { evaluateH } from "./qualification-evaluate.mjs";

const invalid = () => { throw new Error("MIRAGE_QUALIFICATION_INVALID"); };
const exact = (value, names) => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).join(",") === names.join(",");
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const canonical = value => JSON.stringify(value);
const hash = value => createHash("sha256").update(canonical(value)).digest("hex");
const qualifiedResultKeys = ["correctUsefulTask", "targetParity", "acceptedDraftsEachPair", "cleanRetirement", "positivePairs", "medianNetBenefit", "resourcePass", "restartPreserved"];

function bounded(value, level = 0) {
  if (level > 64) invalid();
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (!value || typeof value !== "object") invalid();
  for (const child of Array.isArray(value) ? value : Object.values(value)) bounded(child, level + 1);
}

function result(value) {
  if (!exact(value, qualifiedResultKeys) || !["correctUsefulTask", "targetParity", "acceptedDraftsEachPair", "cleanRetirement", "resourcePass", "restartPreserved"].every(key => typeof value[key] === "boolean") || !Number.isSafeInteger(value.positivePairs) || value.positivePairs < 0 || value.positivePairs > 2 || !Number.isFinite(value.medianNetBenefit)) invalid();
  return Object.freeze({ ...value });
}
function sourceTree(value) {
  if (!exact(value, ["algorithm", "files", "digest"]) || value.algorithm !== "sha256" || !Array.isArray(value.files) || !digest(value.digest)) invalid();
  const files = value.files.map(item => {
    if (!exact(item, ["path", "mode", "sha256"]) || typeof item.path !== "string" || !item.path || item.path.startsWith("/") || item.path.includes("..") || !/^(?:100644|100755|120000|160000)$/.test(item.mode) || !digest(item.sha256)) invalid();
    return Object.freeze({ path: item.path, mode: item.mode, sha256: item.sha256 });
  });
  for (let index = 1; index < files.length; index += 1) if (files[index - 1].path >= files[index].path) invalid();
  if (hash(files) !== value.digest) invalid();
  return Object.freeze({ algorithm: "sha256", files: Object.freeze(files), digest: value.digest });
}

const basisIdentityValid = value => exact(value, ["v", "fileFactDigest", "artifactId", "piArtifactId", "profile", "context", "fitArgs", "cacheTypes", "devices", "threadPolicy", "hardwareDigest", "acceleration"]) && value.v === 1 &&
  digest(value.fileFactDigest) && digest(value.artifactId) && digest(value.piArtifactId) && ["quick", "everyday", "long"].includes(value.profile);
const basisRuntimeValid = value => Number.isSafeInteger(value.context) && value.context >= 1 && Array.isArray(value.fitArgs) && value.fitArgs.every(item => typeof item === "string") &&
  exact(value.cacheTypes, ["k", "v"]) && value.cacheTypes.k === "q8_0" && value.cacheTypes.v === "q8_0" &&
  Array.isArray(value.devices) && value.devices.length === 0 && value.threadPolicy === "vendor-default" && digest(value.hardwareDigest);
const basisAccelerationValid = value => exact(value.acceleration, ["mechanism", "n", "m", "minHits"]) &&
  value.acceleration.mechanism === "ngram-simple" && value.acceleration.n === 12 && value.acceleration.m === 16 && value.acceleration.minHits === 1;

function basis(value) {
  if (!(basisIdentityValid(value) && basisRuntimeValid(value) && basisAccelerationValid(value))) invalid();
  return Object.freeze({ v: 1, fileFactDigest: value.fileFactDigest, artifactId: value.artifactId, piArtifactId: value.piArtifactId, profile: value.profile, context: value.context, fitArgs: Object.freeze([...value.fitArgs]), cacheTypes: Object.freeze({ k: "q8_0", v: "q8_0" }), devices: Object.freeze([]), threadPolicy: "vendor-default", hardwareDigest: value.hardwareDigest, acceleration: Object.freeze({ mechanism: "ngram-simple", n: 12, m: 16, minHits: 1 }) });
}

export function parseQualificationRecord(bytes) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array) || Buffer.byteLength(bytes) > 1024 * 1024) invalid();
  let value; try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); bounded(value); } catch { invalid(); }
  if (exact(value, ["v", "status"]) && value.v === 1 && value.status === "not_qualified") return Object.freeze({ v: 1, status: "not_qualified" });
  const fields = ["v", "id", "basis", "basisDigest", "modelSha256", "implementationSourceCommit", "sourceTree", "fixtureDigest", "proofVersion", "resource", "result", "observationsDigest", "status"];
  if (!exact(value, fields) || value.v !== 1 || value.status !== "qualified" || !digest(value.id) || !digest(value.basisDigest) || !digest(value.modelSha256) || !/^[a-f0-9]{40}$/.test(value.implementationSourceCommit) || !digest(value.fixtureDigest) || value.proofVersion !== "h-production-v1" || !digest(value.observationsDigest)) invalid();
  const exactBasis = basis(value.basis);
  if (hash(exactBasis) !== value.basisDigest) invalid();
  const tree = sourceTree(value.sourceTree);
  if (!exact(value.resource, ["extraHostUpperBytes", "extraGpuUpperBytes", "observationDigest"]) || value.resource.extraHostUpperBytes !== 268435456 || !Array.isArray(value.resource.extraGpuUpperBytes) || value.resource.extraGpuUpperBytes.length !== 0 || !digest(value.resource.observationDigest)) invalid();
  const verdict = result(value.result);
  const qualified = verdict.correctUsefulTask && verdict.targetParity && verdict.acceptedDraftsEachPair && verdict.cleanRetirement && verdict.resourcePass && verdict.restartPreserved && verdict.positivePairs === 2;
  if (!qualified) invalid();
  const normalized = { v: 1, id: value.id, basis: exactBasis, basisDigest: value.basisDigest, modelSha256: value.modelSha256, implementationSourceCommit: value.implementationSourceCommit, sourceTree: tree, fixtureDigest: value.fixtureDigest, proofVersion: "h-production-v1", resource: { extraHostUpperBytes: 268435456, extraGpuUpperBytes: [], observationDigest: value.resource.observationDigest }, result: verdict, observationsDigest: value.observationsDigest, status: "qualified" };
  const { id, ...withoutId } = normalized;
  if (hash(withoutId) !== id || !Buffer.from(`${canonical(normalized)}\n`).equals(Buffer.from(bytes))) invalid();
  return Object.freeze(normalized);
}

export function matchQualification(record, basis) {
  if (record?.status !== "qualified") return false;
  try { return hash(basis) === record.basisDigest && canonical(basis) === canonical(record.basis); } catch { return false; }
}

export function evaluateQualification(observation, evidence) {
  return evaluateH(observation, evidence, {
    normalizeBasis: basis,
    normalizeSourceTree: sourceTree,
    parseRecord: parseQualificationRecord,
  });
}
