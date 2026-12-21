import { readCheckedFile } from "../../lib/checked-read.mjs";
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseStoredBasis } from "./context-native.mjs";
import { normalizeExecutionConfig } from "./execution-config.mjs";

const invalid = () => { throw new Error("PHASE3_CYCLE_B_SELECTION_INVALID"); };
const string = (value) => { if (typeof value !== "string") invalid(); return value; };
const finite = (value) => { if (typeof value !== "number" || !Number.isFinite(value)) invalid(); return value; };
const integer = (value, minimum = 0) => { if (!Number.isSafeInteger(value) || value < minimum) invalid(); return value; };
const boolean = (value) => { if (typeof value !== "boolean") invalid(); return value; };
const digest = (value) => { if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) invalid(); return value; };
const version = (value) => { if (value !== undefined && value !== 1) invalid(); return 1; };
const strings = (value) => {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || Object.hasOwn(value, "toJSON")) invalid();
  return Array.from(value, string);
};
const bytes = (record) => Buffer.from(JSON.stringify(record), "utf8");
export const selectionBytesDigest = (value) => createHash("sha256").update(value).digest("hex");

// These serialize product records; native model inspection remains vendor-owned.
// Native ECMAScript escaping is authoritative, with no generic JSON normalizer.
export function fileFactRecord(facts) {
  if (!facts || !Array.isArray(facts.members) || !facts.members.length) invalid();
  return {
    v: version(facts.v),
    canonicalFile: string(facts.canonicalFile),
    members: Array.from(facts.members, (member) => ({ path: string(member.path), dev: finite(member.dev), ino: finite(member.ino), size: finite(member.size), mtimeMs: finite(member.mtimeMs) })),
    fileBytes: finite(facts.fileBytes), tensorBytes: integer(facts.tensorBytes), nativeContext: integer(facts.nativeContext, 1),
    layerCount: integer(facts.layerCount), expertCount: integer(facts.expertCount), architecture: string(facts.architecture),
    pooling: string(facts.pooling), attentionCausal: boolean(facts.attentionCausal), hasDecoder: boolean(facts.hasDecoder),
    hasEncoder: boolean(facts.hasEncoder), description: string(facts.description)
  };
}
// Exportable catalogue match, independent of the installation path and fit profile.
export function portableModelKey(facts) {
  const members = facts.members.map(member => [basename(member.path), member.size]);
  return selectionBytesDigest(bytes([1, members, facts.architecture, facts.tensorBytes, facts.nativeContext, facts.layerCount]));
}

export function fileFactDigest(facts) {
  const record = fileFactRecord(facts);
  // Preserve the old byte representation everywhere except verified Windows drives.
  for (const [i, member] of facts.members.entries()) {
    if (member.drive) record.members[i].dev = "drvfs:" + member.drive;
  }
  return selectionBytesDigest(bytes(record));
}

export function sameLiveFileFacts(a, b) {
  return fileFactDigest(a) === fileFactDigest(b) && a.members.every((m,i) => m.dev === b.members[i].dev);
}

export function qualifiedSelectionRecord(input) {
  if (!input) invalid();
  return {
    v: version(input.v), file: string(input.file), fileFactDigest: digest(input.fileFactDigest), profile: string(input.profile),
    context: integer(input.context, 1), devices: strings(input.devices), fitOutputDigest: digest(input.fitOutputDigest),
    artifactIdentity: digest(input.artifactIdentity)
  };
}
export function qualifiedSelectionDigest(input) { return selectionBytesDigest(bytes(qualifiedSelectionRecord(input))); }
export function qualifiedSelectionRecord2(input) {
  const base = qualifiedSelectionRecord({ ...input, v: 1 });
  const execution = normalizeExecutionConfig(input.execution);
  // Intent receipt revision records preference provenance, but is deliberately
  // outside the native executable identity.
  const executionDigest = selectionBytesDigest(bytes({ v: 1, acceleration: execution.acceleration, qualification: execution.qualification }));
  return { v: 2, file: base.file, fileFactDigest: base.fileFactDigest, profile: base.profile, context: base.context, devices: base.devices, fitOutputDigest: base.fitOutputDigest, artifactIdentity: base.artifactIdentity, executionDigest };
}
export function qualifiedSelectionDigest2(input) { return selectionBytesDigest(bytes(qualifiedSelectionRecord2(input))); }
export function routerIdentity(fullDigest) { return `mira-local-${digest(fullDigest).slice(0, 24)}`; }
export function publicSelectionIdentity(fullDigest) { return `mt1.${bytes({ v: 1, k: "l", d: digest(fullDigest) }).toString("base64url")}`; }

export function conversationSelectionIdentity(candidate) {
  return publicSelectionIdentity(candidate.conversationDigest ?? candidate.qualifiedSelectionDigest);
}

export function durableSelectionRecord(input) {
  const storageVersion = input?.v === undefined ? 1 : input.v;
  if (storageVersion !== 1 && storageVersion !== 2 && storageVersion !== 3) invalid();
  const qualified = qualifiedSelectionRecord({ ...input, v: 1 }), fitArgs = strings(input.fitArgs);
  if (storageVersion >= 2 && !new Set(["quick", "everyday", "long"]).has(qualified.profile)) invalid();
  if (fitArgs[0] !== "--ctx-size" || fitArgs[1] !== String(qualified.context) || fitArgs[2] !== "--n-gpu-layers" || !/^(?:-1|0|[1-9][0-9]*)$/.test(fitArgs[3] || "")) invalid();
  try { parseStoredBasis(fitArgs); } catch { invalid(); }
  if (!/^[0-9a-f]{40}$/.test(input.llamaPin || "")) invalid();
  const fullDigest = digest(input.qualifiedSelectionDigest);
  if ((storageVersion === 3 ? qualifiedSelectionDigest2({ ...qualified, execution: input.execution }) : qualifiedSelectionDigest(qualified)) !== fullDigest || input.routerId !== routerIdentity(fullDigest)) invalid();
  const record = {
    v: 1, file: qualified.file, profile: qualified.profile, context: qualified.context, fileFactDigest: qualified.fileFactDigest,
    devices: qualified.devices, fitArgs, fitOutputDigest: qualified.fitOutputDigest, llamaPin: input.llamaPin,
    artifactIdentity: qualified.artifactIdentity, piArtifactIdentity: digest(input.piArtifactIdentity),
    qualifiedSelectionDigest: fullDigest, routerId: input.routerId
  };
  if (storageVersion === 1) return record;
  const recovery = input.recovery;
  if (!recovery || Object.getPrototypeOf(recovery) !== Object.prototype || Object.keys(recovery).join(",") !== "devices" || !Array.isArray(recovery.devices) || Object.getPrototypeOf(recovery.devices) !== Array.prototype || Object.hasOwn(recovery.devices, "toJSON")) invalid();
  const seen = new Set();
  const devices = recovery.devices.map((device) => {
    if (!device || Object.getPrototypeOf(device) !== Object.prototype || Object.keys(device).join(",") !== "id,name,description,type,totalBytes") invalid();
    const normalized = { id: string(device.id), name: string(device.name), description: string(device.description), type: integer(device.type), totalBytes: integer(device.totalBytes) };
    if (seen.has(normalized.id)) invalid();
    seen.add(normalized.id);
    return normalized;
  }).sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  if (new Set(record.devices).size !== record.devices.length || record.devices.some((id) => !seen.has(id))) invalid();
  const recovered = { ...record, v: 2, recovery: { devices } };
  if (storageVersion === 2) return recovered;
  const execution = normalizeExecutionConfig(input.execution);
  const selection = { ...recovered, v: 3, execution, qualifiedSelectionDigest: fullDigest, routerId: input.routerId };
  if (input.conversationDigest !== undefined) selection.conversationDigest = digest(input.conversationDigest);
  return selection;
}
export async function buildFittedSelection({ qualified, execution, fitArgs, artifacts, operation, rememberedModels }) {
  const fullDigest = qualifiedSelectionDigest2({ ...qualified, execution });
  const conversationDigest = operation.conversationDigest ?? (operation.reconfigure ? operation.previousReady?.candidate.conversationDigest : undefined)
    ?? await rememberedModels.conversationDigest(qualified);
  return durableSelectionRecord({
    ...qualified, v: 3, fitArgs, execution, conversationDigest,
    llamaPin: artifacts.llama.manifest.recipeIdentity.llamaPin, piArtifactIdentity: artifacts.pi.artifactId,
    qualifiedSelectionDigest: fullDigest, routerId: routerIdentity(fullDigest), recovery: operation.journal.intent.recovery,
  });
}

export function serializeSelection(input) { return Buffer.concat([bytes(durableSelectionRecord(input)), Buffer.from("\n")]); }

// Intent equality is only one necessary part of exact-current. The caller must
// additionally prove journal absence, current llama/Pi truth and owned aliases.
export function matchesSelectionIntent(selection, { facts, profile, selectedDeviceIds, artifactIdentity, piArtifactIdentity, context, basis }) {
  if (!selection) return false;
  const current = durableSelectionRecord(selection), factDigest = fileFactDigest(facts);
  if (current.file !== facts.canonicalFile || current.fileFactDigest !== factDigest || current.profile !== profile ||
      current.artifactIdentity !== artifactIdentity || current.piArtifactIdentity !== piArtifactIdentity ||
      JSON.stringify(current.devices) !== JSON.stringify(selectedDeviceIds)) return false;
  if (context !== undefined && current.context !== context) return false;
  if (basis !== undefined) {
    try { if (parseStoredBasis(current.fitArgs) !== basis) return false; } catch { return false; }
  }
  const input = {
    v: 1, file: facts.canonicalFile, fileFactDigest: factDigest, profile, context: current.context,
    devices: selectedDeviceIds, fitOutputDigest: current.fitOutputDigest, artifactIdentity
  };
  return current.qualifiedSelectionDigest === (current.v === 3 ? qualifiedSelectionDigest2({ ...input, execution: current.execution }) : qualifiedSelectionDigest(input));
}

// A journal is a stop sign in Cycle B, never an invitation to recover, delete,
// rewrite a preset, or infer Ready. Even an unreadable/malformed journal blocks.
export async function inspectSelectionStartup(dataRoot) {
  const path = join(dataRoot, "local-runtime/model-transaction.json");
  let entry;
  try { entry = await lstat(path); }
  catch (error) {
    if (error.code === "ENOENT") return Object.freeze({ blocked: false, journalPresent: false });
    return Object.freeze({ blocked: true, journalPresent: null, error });
  }
  let journalBytes, error;
  if (entry.isFile() && !entry.isSymbolicLink()) {
    try { journalBytes = await readCheckedFile(path, entry); } catch (cause) { error = cause; }
  }
  return Object.freeze({ blocked: true, journalPresent: true, journalBytes, error });
}

// Exact in-process selection identity helpers; no state or effects.
export const uniqueOwned = (values) => {
  const owned = [];
  for (const candidate of values.filter((value) => value?.routerId && value?.qualifiedSelectionDigest)) {
    const prior = owned.find((value) => value.routerId === candidate.routerId);
    if (prior && prior.qualifiedSelectionDigest !== candidate.qualifiedSelectionDigest) throw new Error("LOCAL_ROUTER_ID_COLLISION");
    if (!prior) owned.push(candidate);
  }
  return owned;
};
export const sameBasisCandidate = (left, right) => Boolean(left && right && left.routerId === right.routerId && left.qualifiedSelectionDigest === right.qualifiedSelectionDigest && left.context === right.context && JSON.stringify(left.fitArgs) === JSON.stringify(right.fitArgs));
