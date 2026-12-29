import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { atomicReplaceFile, syncDirectory } from "../../lib/atomic-file.mjs";
import { durableSelectionRecord, serializeSelection, selectionBytesDigest } from "./selection-state.mjs";

const fail = (code) => { throw new Error(code); };
const checkSignal = (signal) => { if (signal?.aborted) throw signal.reason || new Error("PHASE3_CYCLE_C_RETIRED"); };
const exactKeys = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).join(",") === keys.join(",");
const digest = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const uuid = (value) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const text = (value) => typeof value === "string";
const strings = (value) => Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype && !Object.hasOwn(value, "toJSON") && value.every(text);
const canonicalBytes = (record) => Buffer.from(`${JSON.stringify(record)}\n`, "utf8");
const uid = () => typeof process.getuid === "function" ? process.getuid() : undefined;
const identityEquals = (left, right) => left.dev === right.dev && left.ino === right.ino && left.mode === right.mode && left.uid === right.uid && left.nlink === right.nlink && left.size === right.size;

export const JOURNAL_PHASES = Object.freeze([
  "PREPARED", "PREVIOUS_UNLOAD_SENT", "PREVIOUS_UNLOADED", "CANDIDATE_FIT_COMPLETE", "CANDIDATE_PRESET_STAGED", "CANDIDATE_CATALOGUE_RELOADED", "CANDIDATE_LOAD_SENT", "CANDIDATE_LOADED", "PI_PROJECTED", "SELECTION_COMMITTING", "COMMITTED", "FORWARD_BLOCKED",
  "ROLLBACK_BEGIN", "FAILED_CANDIDATE_UNLOAD_SENT", "FAILED_CANDIDATE_UNLOADED", "PREVIOUS_PRESET_RESTORED", "PREVIOUS_LOAD_SENT", "PREVIOUS_LOADED", "PREVIOUS_PI_PROJECTED", "ROLLBACK_COMPLETE", "ROLLBACK_BLOCKED"
]);
const phaseSet = new Set(JOURNAL_PHASES);
const precommit = new Set(JOURNAL_PHASES.slice(0, 9));
const rollback = new Set(JOURNAL_PHASES.slice(12));

async function secureRead(path, limit, { signal, fsOps = { lstat, open } } = {}) {
  checkSignal(signal);
  let before;
  try { before = await fsOps.lstat(path); }
  catch (error) { if (error?.code === "ENOENT") return null; throw error; }
  if (!before.isFile() || before.isSymbolicLink() || before.uid !== uid() || before.nlink !== 1 || before.size > limit) fail("PHASE3_CYCLE_C_CANONICAL_FILE_UNSAFE");
  let handle;
  try {
    handle = await fsOps.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = await handle.stat();
    if (!opened.isFile() || opened.uid !== uid() || opened.nlink !== 1 || opened.size > limit || !identityEquals(before, opened)) fail("PHASE3_CYCLE_C_CANONICAL_FILE_CHANGED");
    const raw = await handle.readFile();
    const afterRead = await handle.stat();
    await handle.close(); handle = undefined;
    const afterPath = await fsOps.lstat(path);
    if (raw.length !== opened.size || !identityEquals(opened, afterRead) || !identityEquals(afterRead, afterPath)) fail("PHASE3_CYCLE_C_CANONICAL_FILE_CHANGED");
    checkSignal(signal);
    return raw;
  } finally { if (handle) await handle.close(); }
}

export async function readSelectionSnapshot({ dataRoot, path = dataRoot && join(dataRoot, "local-runtime/model-selection.json"), signal, fsOps } = {}) {
  if (!path) fail("PHASE3_CYCLE_C_SELECTION_PATH_INVALID");
  const raw = await secureRead(path, 1024 * 1024, { signal, fsOps });
  if (raw === null) return Object.freeze({ kind: "absent", raw: null, sha256: null, selection: null });
  const sha256 = selectionBytesDigest(raw);
  try {
    const selection = durableSelectionRecord(JSON.parse(raw.toString("utf8")));
    if (!serializeSelection(selection).equals(raw)) throw new Error("NONCANONICAL");
    return Object.freeze({ kind: "valid", raw, sha256, selection: Object.freeze(selection) });
  } catch {
    return Object.freeze({ kind: "invalid", raw, sha256, selection: null });
  }
}

const normalizeDevice = (device) => {
  if (!exactKeys(device, ["id", "name", "description", "type", "totalBytes"]) || !text(device.id) || !text(device.name) || !text(device.description) || !Number.isSafeInteger(device.type) || device.type < 0 || !Number.isSafeInteger(device.totalBytes) || device.totalBytes < 0) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  return { id: device.id, name: device.name, description: device.description, type: device.type, totalBytes: device.totalBytes };
};
const normalizeRecovery = (recovery) => {
  if (!exactKeys(recovery, ["devices"]) || !Array.isArray(recovery.devices)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  const seen = new Set();
  const devices = recovery.devices.map(normalizeDevice).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const device of devices) { if (seen.has(device.id)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID"); seen.add(device.id); }
  return { devices };
};
const normalizePrevious = (previous) => {
  if (!exactKeys(previous, ["kind", "rawBase64", "sha256", "selection", "restorable"]) || !["absent", "valid", "invalid"].includes(previous.kind) || typeof previous.restorable !== "boolean") fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  if (previous.kind === "absent") {
    if (previous.rawBase64 !== null || previous.sha256 !== null || previous.selection !== null || previous.restorable) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
    return { kind: "absent", rawBase64: null, sha256: null, selection: null, restorable: false };
  }
  if (!text(previous.rawBase64) || !digest(previous.sha256)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  const raw = Buffer.from(previous.rawBase64, "base64");
  if (raw.toString("base64") !== previous.rawBase64 || selectionBytesDigest(raw) !== previous.sha256) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  if (previous.kind === "invalid") {
    if (previous.selection !== null || previous.restorable) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
    try { if (serializeSelection(durableSelectionRecord(JSON.parse(raw.toString("utf8")))).equals(raw)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID"); } catch (error) { if (error?.message === "PHASE3_CYCLE_C_JOURNAL_INVALID") throw error; }
    return { kind: "invalid", rawBase64: previous.rawBase64, sha256: previous.sha256, selection: null, restorable: false };
  }
  const selection = durableSelectionRecord(previous.selection);
  if (!serializeSelection(selection).equals(raw)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  return { kind: "valid", rawBase64: previous.rawBase64, sha256: previous.sha256, selection, restorable: previous.restorable };
};
const normalizeIntent = (intent) => {
  if (!exactKeys(intent, ["file", "profile", "fileFactDigest", "devices", "artifactIdentity", "piArtifactIdentity", "recovery"]) || !text(intent.file) || !["quick", "everyday", "long"].includes(intent.profile) || !digest(intent.fileFactDigest) || !strings(intent.devices) || !digest(intent.artifactIdentity) || !digest(intent.piArtifactIdentity)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  const recovery = normalizeRecovery(intent.recovery);
  const ids = new Set(recovery.devices.map((device) => device.id));
  if (new Set(intent.devices).size !== intent.devices.length || intent.devices.some((id) => !ids.has(id))) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  return { file: intent.file, profile: intent.profile, fileFactDigest: intent.fileFactDigest, devices: [...intent.devices], artifactIdentity: intent.artifactIdentity, piArtifactIdentity: intent.piArtifactIdentity, recovery };
};
const candidateMatchesIntent = (candidate, intent) => {
  const common = candidate.file === intent.file && candidate.profile === intent.profile && candidate.fileFactDigest === intent.fileFactDigest && JSON.stringify(candidate.devices) === JSON.stringify(intent.devices) && candidate.artifactIdentity === intent.artifactIdentity && candidate.piArtifactIdentity === intent.piArtifactIdentity;
  if (!common) return false;
  if (candidate.v === 2 || candidate.v === 3) return JSON.stringify(candidate.recovery) === JSON.stringify(intent.recovery);
  return candidate.v === 1 && candidate.devices.length === 0 && intent.recovery.devices.length === 0;
};

export function parseJournal(value) {
  const raw = Buffer.isBuffer(value) ? value : Buffer.from(value);
  let input;
  try { input = JSON.parse(raw.toString("utf8")); } catch { fail("PHASE3_CYCLE_C_JOURNAL_INVALID"); }
  if (input?.v === 1) {
    if (!exactKeys(input, ["v", "transactionId", "phase", "priorSelectionDigest", "candidate"]) || !uuid(input.transactionId) || !["PREPARED", "COMMITTED"].includes(input.phase) || !(input.priorSelectionDigest === null || digest(input.priorSelectionDigest))) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
    let candidate;
    if (input.phase === "PREPARED") {
      if (!exactKeys(input.candidate, ["file", "profile", "fileFactDigest", "devices", "artifactIdentity", "piArtifactIdentity"]) || !text(input.candidate.file) || !text(input.candidate.profile) || !digest(input.candidate.fileFactDigest) || !strings(input.candidate.devices) || !digest(input.candidate.artifactIdentity) || !digest(input.candidate.piArtifactIdentity)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
      candidate = { file: input.candidate.file, profile: input.candidate.profile, fileFactDigest: input.candidate.fileFactDigest, devices: [...input.candidate.devices], artifactIdentity: input.candidate.artifactIdentity, piArtifactIdentity: input.candidate.piArtifactIdentity };
    } else {
      candidate = durableSelectionRecord(input.candidate);
      if (candidate.v !== 1) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
    }
    const record = { v: 1, transactionId: input.transactionId, phase: input.phase, priorSelectionDigest: input.priorSelectionDigest, candidate };
    if (!canonicalBytes(record).equals(raw)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
    return Object.freeze(record);
  }
  if (!exactKeys(input, ["v", "transactionId", "mode", "phase", "previous", "intent", "candidate", "lastError"]) || ![2, 3].includes(input.v) || !uuid(input.transactionId) || !["SELECT", "RECONFIGURE", "RESTORE_COMMITTED"].includes(input.mode) || !phaseSet.has(input.phase) || !(input.lastError === null || (text(input.lastError) && /^[A-Z0-9_]+$/.test(input.lastError) && input.lastError.length <= 128))) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  const previous = normalizePrevious(input.previous), intent = normalizeIntent(input.intent);
  let candidate = null;
  if (input.candidate !== null) {
    candidate = durableSelectionRecord(input.candidate);
    if (["SELECT", "RECONFIGURE"].includes(input.mode) && candidate.v !== input.v) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
    if (input.mode === "RESTORE_COMMITTED" && candidate.v !== 3 && candidate.v !== 2 && !(candidate.v === 1 && candidate.devices.length === 0 && intent.recovery.devices.length === 0)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
    if (!candidateMatchesIntent(candidate, intent)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  }
  if (precommit.has(input.phase) && candidate !== null && !["CANDIDATE_FIT_COMPLETE", "CANDIDATE_PRESET_STAGED", "CANDIDATE_CATALOGUE_RELOADED", "CANDIDATE_LOAD_SENT", "CANDIDATE_LOADED", "PI_PROJECTED"].includes(input.phase)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  if (["PREPARED", "PREVIOUS_UNLOAD_SENT", "PREVIOUS_UNLOADED"].includes(input.phase) && candidate !== null) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  if (["CANDIDATE_FIT_COMPLETE", "CANDIDATE_PRESET_STAGED", "CANDIDATE_CATALOGUE_RELOADED", "CANDIDATE_LOAD_SENT", "CANDIDATE_LOADED", "PI_PROJECTED", "SELECTION_COMMITTING", "COMMITTED", "FORWARD_BLOCKED"].includes(input.phase) && candidate === null) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  if (["PREVIOUS_PRESET_RESTORED", "PREVIOUS_LOAD_SENT", "PREVIOUS_LOADED", "PREVIOUS_PI_PROJECTED"].includes(input.phase) && (previous.kind !== "valid" || !previous.restorable)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  if (input.mode === "RESTORE_COMMITTED") {
    if (!["COMMITTED", "FORWARD_BLOCKED"].includes(input.phase) || previous.kind !== "valid" || candidate === null || !serializeSelection(candidate).equals(Buffer.from(previous.rawBase64, "base64"))) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  }
  const record = { v: input.v, transactionId: input.transactionId, mode: input.mode, phase: input.phase, previous, intent, candidate, lastError: input.lastError };
  if (!canonicalBytes(record).equals(raw)) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  return Object.freeze(record);
}

export function serializeJournal(input) {
  if (input?.v === 1) {
    if (!exactKeys(input, ["v", "transactionId", "phase", "priorSelectionDigest", "candidate"])) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
    return canonicalBytes(parseJournal(canonicalBytes(input)));
  }
  if (!exactKeys(input, ["v", "transactionId", "mode", "phase", "previous", "intent", "candidate", "lastError"])) fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  const previous = normalizePrevious(input.previous), intent = normalizeIntent(input.intent);
  const candidate = input.candidate === null ? null : durableSelectionRecord(input.candidate);
  const record = { v: input.v, transactionId: input.transactionId, mode: input.mode, phase: input.phase, previous, intent, candidate, lastError: input.lastError ?? null };
  return canonicalBytes(parseJournal(canonicalBytes(record)));
}

export async function readJournalSnapshot({ dataRoot, path = dataRoot && join(dataRoot, "local-runtime/model-transaction.json"), signal, fsOps } = {}) {
  const raw = await secureRead(path, 4 * 1024 * 1024, { signal, fsOps });
  if (raw === null) return Object.freeze({ kind: "absent", raw: null, sha256: null, journal: null });
  try { return Object.freeze({ kind: "valid", raw, sha256: selectionBytesDigest(raw), journal: parseJournal(raw) }); }
  catch { return Object.freeze({ kind: "invalid", raw, sha256: selectionBytesDigest(raw), journal: null }); }
}

const snapshotRawEquals = (snapshot, raw) => snapshot.kind === "absent" ? raw === null : raw !== null && Buffer.from(snapshot.raw).equals(raw);
const previousMatches = (snapshot, previous) => previous.kind === "absent" ? snapshot.kind === "absent" : snapshot.kind === previous.kind && snapshotRawEquals(snapshot, Buffer.from(previous.rawBase64, "base64"));
const candidateMatches = (snapshot, candidate) => candidate !== null && snapshotRawEquals(snapshot, serializeSelection(candidate));

export function classifyTransaction(selectionSnapshot, journalSnapshot) {
  const journal = journalSnapshot && Object.hasOwn(journalSnapshot, "journal") ? journalSnapshot.journal : journalSnapshot;
  if (!journal) {
    if (journalSnapshot?.kind === "invalid") return Object.freeze({ decision: "AMBIGUOUS", expected: null });
    return Object.freeze({ decision: selectionSnapshot.kind === "absent" ? "EMPTY" : selectionSnapshot.kind === "valid" ? "COMMITTED" : "INVALID_INTENT", expected: selectionSnapshot.raw });
  }
  if (journal.v === 1) {
    if (journal.phase === "PREPARED") {
      const matches = journal.priorSelectionDigest === null ? selectionSnapshot.kind === "absent" : selectionSnapshot.raw !== null && selectionBytesDigest(selectionSnapshot.raw) === journal.priorSelectionDigest;
      return Object.freeze({ decision: matches ? "PRIOR_COMPAT" : "AMBIGUOUS", expected: matches ? selectionSnapshot.raw : null });
    }
    const raw = serializeSelection(journal.candidate), matches = snapshotRawEquals(selectionSnapshot, raw);
    return Object.freeze({ decision: matches ? "COMMITTED_COMPAT" : "AMBIGUOUS", expected: matches ? raw : null });
  }
  const prior = previousMatches(selectionSnapshot, journal.previous), candidate = candidateMatches(selectionSnapshot, journal.candidate);
  if (journal.phase === "SELECTION_COMMITTING") return Object.freeze({ decision: candidate ? "COMMITTED" : prior ? "PRIOR" : "AMBIGUOUS", expected: candidate ? serializeSelection(journal.candidate) : prior ? selectionSnapshot.raw : null });
  if (["COMMITTED", "FORWARD_BLOCKED"].includes(journal.phase)) return Object.freeze({ decision: candidate ? "COMMITTED" : "AMBIGUOUS", expected: candidate ? serializeSelection(journal.candidate) : null });
  if (precommit.has(journal.phase) || rollback.has(journal.phase)) return Object.freeze({ decision: prior ? "PRIOR" : "AMBIGUOUS", expected: prior ? selectionSnapshot.raw : null });
  return Object.freeze({ decision: "AMBIGUOUS", expected: null });
}

export async function cleanupSelectionTemps({ dataRoot, signal, fsOps = { lstat, readdir, unlink } } = {}) {
  const directory = join(dataRoot, "local-runtime");
  const names = (await fsOps.readdir(directory)).filter((name) => /^\.(?:model-selection\.json|model-transaction\.json|models\.ini)\.mira-[0-9a-f]{32}\.tmp$/.test(name));
  const entries = [];
  for (const name of names) {
    checkSignal(signal);
    const path = join(directory, name), stat = await fsOps.lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== uid() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600) fail("PHASE3_CYCLE_C_TEMP_OWNERSHIP_AMBIGUOUS");
    entries.push({ path, stat });
  }
  for (const entry of entries) {
    checkSignal(signal);
    const current = await fsOps.lstat(entry.path);
    if (!identityEquals(current, entry.stat)) fail("PHASE3_CYCLE_C_TEMP_OWNERSHIP_AMBIGUOUS");
    await fsOps.unlink(entry.path);
  }
  if (entries.length) await syncDirectory(directory, { fsOps: { ...fsOps, open } });
  return entries.length;
}

export async function preflightSelectionState({ dataRoot, signal, guardOnly = false } = {}) {
  const directory = join(dataRoot, "local-runtime");
  let stat;
  try { stat = await lstat(directory); }
  catch (error) {
    if (error?.code !== "ENOENT") throw error;
    if (guardOnly) return;
    await mkdir(directory, { mode: 0o700 });
    await syncDirectory(dirname(directory));
    stat = await lstat(directory);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid() || ![0o700, 0o755].includes(stat.mode & 0o777)) fail("PHASE3_CYCLE_C_STATE_DIRECTORY_UNSAFE");
  const journalSnapshot = await readJournalSnapshot({ dataRoot, signal });
  if (guardOnly && journalSnapshot.kind === "absent") return;
  const selectionSnapshot = await readSelectionSnapshot({ dataRoot, signal });
  if (journalSnapshot.kind === "invalid") fail("PHASE3_CYCLE_C_JOURNAL_INVALID");
  const decision = classifyTransaction(selectionSnapshot, journalSnapshot);
  if (decision.decision === "AMBIGUOUS") fail("LOCAL_MODEL_TRANSACTION_BLOCKED");
  if (guardOnly) return;
  await cleanupSelectionTemps({ dataRoot, signal });
  return Object.freeze({ selectionSnapshot, journalSnapshot, decision });
}

const sameSnapshot = (actual, expected, field) => actual.kind === expected.kind && actual.sha256 === expected.sha256 && (actual.raw === null ? expected.raw === null : expected.raw !== null && actual.raw.equals(expected.raw)) && JSON.stringify(actual[field]) === JSON.stringify(expected[field]);
export async function publishStartupPreset({ dataRoot, expectedSnapshot, signal } = {}) {
  const selectionSnapshot = await readSelectionSnapshot({ dataRoot, signal });
  const journalSnapshot = await readJournalSnapshot({ dataRoot, signal });
  if (!sameSnapshot(selectionSnapshot, expectedSnapshot.selectionSnapshot, "selection") || !sameSnapshot(journalSnapshot, expectedSnapshot.journalSnapshot, "journal")) fail("PHASE3_CYCLE_C_PREFLIGHT_CHANGED");
  const path = join(dataRoot, "local-runtime/models.ini");
  await atomicReplaceFile(path, Buffer.alloc(0), { signal });
  return Object.freeze({ path, bytes: Buffer.alloc(0) });
}

export function selectionSnapshotFromPrevious(previous) {
  if (previous.kind === "absent") return Object.freeze({ kind: "absent", raw: null, sha256: null, selection: null });
  const raw = Buffer.from(previous.rawBase64, "base64");
  return Object.freeze({ kind: previous.kind, raw, sha256: previous.sha256, selection: previous.selection });
}

export function previousFromSnapshot(snapshot, restorable = false) {
  if (snapshot.kind === "absent") return { kind: "absent", rawBase64: null, sha256: null, selection: null, restorable: false };
  return { kind: snapshot.kind, rawBase64: snapshot.raw.toString("base64"), sha256: snapshot.sha256, selection: snapshot.selection, restorable: snapshot.kind === "valid" && Boolean(restorable) };
}

export async function readTransactionState(options) {
  const selectionSnapshot = await readSelectionSnapshot(options);
  const journalSnapshot = await readJournalSnapshot(options);
  return {selectionSnapshot, journalSnapshot, classification:classifyTransaction(selectionSnapshot, journalSnapshot)};
}

export async function persistJournal(path, journal, effects, signal) {
    const bytes = serializeJournal(journal);
    let result;
    try { result = await atomicReplaceFile(path, bytes, { signal }); }
    catch (error) {
      if (journal.phase === "PREPARED") { effects.preparedReplaced = Boolean(error.atomicFileEffects?.renamed); effects.preparedVerified = Boolean(error.atomicFileEffects?.readbackVerified); }
      if (journal.phase === "COMMITTED") { effects.committedReplaced = Boolean(error.atomicFileEffects?.renamed); effects.committedVerified = Boolean(error.atomicFileEffects?.readbackVerified); }
      throw error;
    }
    if (journal.phase === "PREPARED") effects.preparedReplaced = result.renamed;
    if (journal.phase === "COMMITTED") effects.committedReplaced = result.renamed;
    if (!Buffer.from(await readFile(path)).equals(bytes)) fail("PHASE3_CYCLE_C_JOURNAL_READBACK_FAILED");
    if (journal.phase === "PREPARED") effects.preparedVerified = true;
    if (journal.phase === "COMMITTED") effects.committedVerified = true;
}
