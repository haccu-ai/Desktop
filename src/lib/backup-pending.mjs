// Settings a backup restore sets aside (O28). An owner holds its settings
// while MIRA runs, so a restore never writes under it: the restored value is
// kept under `<dataRoot>/chat-import/pending/<owner>/` with the SHA-256 the
// setting had then, and at the next start, before the owner reads its state,
// the owner's part puts it in place only if the setting still has that
// SHA-256. The value a restore replaced is kept under
// `<dataRoot>/chat-import/replaced/<jobId>/` for undo.
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { atomicReplaceFile, durableUnlink, VerifiedFile } from "./atomic-file.mjs";

export const ABSENT = "ABSENT";
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const JOB = /^[A-Za-z0-9-]{1,80}$/u;
const safe = path => typeof path === "string" && path.split("/").every(part => /^[a-zA-Z0-9._-]+$/u.test(part) && part !== "." && part !== "..");
const OWNER = /^[a-z][a-z0-9-]{0,40}$/u;
export const hashOf = (bytes) => (bytes === null ? ABSENT : bytes instanceof VerifiedFile ? bytes.digest : createHash("sha256").update(bytes).digest("hex"));
export const inventoryDigest = rows => hashOf(JSON.stringify(rows.map(({ relative, saved, restored }) => [relative, saved, restored])));
const slot = (relative) => createHash("sha256").update(relative).digest("hex").slice(0, 32);

async function readOrNull(path) {
  try { return await readFile(path); }
  catch (error) { if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null; throw error; }
}
async function records(path) {
  const body = await readOrNull(path);
  if (body === null) return [];
  const value = JSON.parse(body.toString("utf8"));
  if (!Array.isArray(value)) fail("MIRA_BACKUP_PART_INVALID");
  return value;
}
async function writeRecords(path, list, signal) {
  if (!list.length) { await rm(path, { force: true }); return; }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await atomicReplaceFile(path, Buffer.from(JSON.stringify(list)), { signal });
}
async function put(path, bytes, signal) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await atomicReplaceFile(path, bytes, { signal });
}

// One owner's settings files: what each holds now, what a restore set aside,
// what it replaced, and putting the set-aside ones in place at start.
export function createPendingStore({ dataRoot, readImportRecovery, owner, identify = () => null, validate = () => false }) {
  if (typeof dataRoot !== "string" || !dataRoot || typeof owner !== "string" || !OWNER.test(owner)) fail("MIRA_BACKUP_PART_INVALID");
  const pendingDir = join(dataRoot, "chat-import", "pending", owner);
  const record = join(pendingDir, "pending.json");
  // Keep competing jobs' payloads separate. Only the ledger's durable finish
  // can publish an import. Direct owner operations and undo remain immediate.
  const payload = row => join(pendingDir, slot(row.gated ? JSON.stringify([row.jobId, row.relative, row.digest]) : row.relative));
  function recoveryView() {
    if (typeof readImportRecovery !== "function") fail("MIRA_BACKUP_PART_INVALID");
    return readImportRecovery();
  }
  async function committed(list) {
    const current = new Map();
    const recovery = list.some(row => row?.gated) && await recoveryView();
    for (const row of list) {
      if (row?.gated && !recovery.published(row.jobId)) continue;
      current.set(row?.relative, row);
    }
    return [...current.values()];
  }
  const replacedDir = (jobId) => { if (!JOB.test(jobId)) fail("MIRA_BACKUP_PART_INVALID"); return join(dataRoot, "chat-import", "replaced", jobId, owner); };
  async function load(relative, path) {
    if (owner !== "conversation-product" || !relative.startsWith("pi/sessions/")) return readOrNull(path);
    try { return await VerifiedFile.from(path); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }
  const now = (relative) => safe(relative) ? load(relative, join(dataRoot, relative)) : fail("MIRA_BACKUP_PART_INVALID");
  async function discard(matches, signal) {
    const list = await records(record);
    const kept = list.filter(entry => !matches(entry));
    if (kept.length === list.length) return false;
    await writeRecords(record, kept, signal);
    for (const row of list) if (matches(row)) await rm(payload(row), { force: true });
    return true;
  }
  return Object.freeze({
    now,
    async hash(relative) { return hashOf(await now(relative)); },
    // Keep the undo baseline once per job and file; return the live SHA-256.
    async keep(jobId, relative, restored, signal, expected, gated = false, beforeIndex, { adoptRemoval = false } = {}) {
      if (!safe(relative) || !await validate(relative, restored, signal)) fail("MIRA_BACKUP_PART_INVALID");
      const dir = replacedDir(jobId), list = await records(join(dir, "replaced.json"));
      const current = await now(relative), observed = hashOf(current);
      if (expected !== undefined && observed !== expected) fail("MIRA_CHAT_IMPORT_STALE");
      // Reusing identical bytes due for removal is logically a creation.
      // Guard against the live file, but Undo must return to absence.
      const saved = adoptRemoval ? ABSENT : observed;
      const prior = list.find(entry => entry.relative === relative);
      const before = beforeIndex && inventoryDigest(list);
      if (prior && gated && prior.saved !== saved) {
        // A finished predecessor may have reached disk between staging and
        // retry. Only a still-unpublished job may replace its undo baseline.
        const recovery = await recoveryView();
        if (!recovery.canRebase(jobId) || prior.restored !== hashOf(restored) || expected !== saved) fail("MIRA_CHAT_IMPORT_STALE");
        if (current !== null) await put(join(dir,slot(JSON.stringify([relative,saved]))),current,signal);
        prior.saved = saved;
        prior.versioned = true;
      } else if (!prior) {
        if (saved !== ABSENT) await put(join(dir, slot(relative)), current, signal);
        list.push({ relative, saved, restored: hashOf(restored) });
      } else for (const entry of list) if (entry.relative === relative) entry.restored = hashOf(restored);
      if (beforeIndex) {
        const after = inventoryDigest(list);
        if (before !== after) await beforeIndex(before, after);
      }
      await writeRecords(join(dir, "replaced.json"), list, signal);
      return observed;
    },
    // What one job replaced: `[{ relative, saved, restored, bytes }]`, `bytes` null for a file that was absent.
    async replaced(jobId) {
      const dir = replacedDir(jobId);
      return Promise.all((await records(join(dir, "replaced.json"))).map(async (entry) => {
        if (!safe(entry.relative)) fail("MIRA_BACKUP_PART_INVALID");
        const bytes = entry.saved === ABSENT ? null : await load(entry.relative, join(dir, slot(entry.versioned ? JSON.stringify([entry.relative,entry.saved]) : entry.relative)));
        if (hashOf(bytes) !== entry.saved) fail("MIRA_BACKUP_PART_INVALID");
        return { ...entry, bytes };
      }));
    },
    // Preview the same committed winner as apply(), without treating the
    // live file and a conflicting next-start value as two valid matches.
    async version(relative, observed) {
      const current = observed ?? hashOf(await now(relative));
      const row = (await committed(await records(record))).find(item => item.relative === relative);
      if (!row || row.expected !== current) return { current, next: current, pending: null };
      const bytes = row.remove ? null : await load(relative, payload(row));
      if ((!row.remove && bytes === null) || hashOf(bytes) !== row.digest)
        return { current, next: current, pending: null };
      return { current, next: row.digest, pending: row.jobId };
    },
    // Enumerate published creations once, not each job's superseded payloads.
    async *stagedCreations(accept, signal) {
      for (const row of await committed(await records(record))) {
        signal?.throwIfAborted();
        if (!safe(row?.relative) || !accept(row.relative) || row.remove || row.expected !== ABSENT) continue;
        if (await now(row.relative) !== null) continue;
        const bytes = await load(row.relative, payload(row));
        if (bytes && hashOf(bytes) === row.digest) yield { relative: row.relative, bytes };
      }
    },
    // Sets `bytes` (null: the file is to be removed) aside for the next start, to go in place only while the file's SHA-256 is `expected`.
    async setAside(jobId, relative, bytes, expected, signal, gated = false, refusal) {
      if (!JOB.test(jobId) || !safe(relative)) fail("MIRA_BACKUP_PART_INVALID");
      if (!await validate(relative, bytes, signal, refusal?.companion, refusal)) {
        if (refusal?.unavailable) return;
        fail("MIRA_BACKUP_PART_INVALID");
      }
      const list = (await records(record)).filter(entry => entry.relative !== relative || (gated && entry.jobId !== jobId));
      const row = { jobId, relative, expected, digest: hashOf(bytes), remove: bytes === null, gated };
      if (bytes !== null) await put(payload(row), bytes, signal);
      list.push(row);
      await writeRecords(record, list, signal);
    },
    // Only cancel the forward write. A retry may find the reverse write
    // for the same job and path, including one queued by an older version.
    dropForward(jobId, { relative, saved, restored }, signal) {
      return discard(entry => entry.jobId === jobId && entry.relative === relative &&
        entry.expected === saved && entry.digest === restored, signal);
    },
    dropRetired(jobId, paths, signal) {
      return discard(entry => entry.gated && entry.jobId === jobId && paths.has(entry.relative), signal);
    },
    async pending() { return records(record); },
    // At start: each set-aside value goes in place while its file is unchanged; every set-aside copy is removed either way.
    async apply(signal, { newestFirst = false } = {}) {
      const applied = [], kept = [], rows = [];
      let list;
      try { list = await records(record); }
      catch (error) {
        if (!(error instanceof SyntaxError) && error.code !== "MIRA_BACKUP_PART_INVALID") throw error;
        const bytes = await readOrNull(record);
        if (!bytes) throw error;
        const id = hashOf(owner + hashOf(bytes));
        await writeRecords(join(dataRoot, "chat-import", "results", id + ".json"), failedSetting(), signal);
        signal?.throwIfAborted();
        // Leave the damaged record available locally, outside future pending selections.
        await rename(record, join(pendingDir, id + ".rejected"));
        return { applied, kept };
      }
      if (!list.length) return { applied, kept };
      const retry = [];
      let ready = await committed(list);
      // A later job may reuse an earlier path. Map insertion order is not
      // the order of its final writes; use the durable journal for priority.
      if (newestFirst) {
        const selected = new Set(ready);
        ready = list.filter(row => selected.has(row)).reverse();
      }
      const byPath = new Map(ready.map(row => [row.relative,row]));
      // Owners may need the rest of a setting to validate this file.
      const companion = async relative => {
        if (!safe(relative)) fail("MIRA_BACKUP_PART_INVALID");
        const row = byPath.get(relative), current = await now(relative);
        if (!row) return current;
        const bytes = row.remove ? null : await readOrNull(payload(row));
        if (row.digest !== hashOf(bytes) || ![row.expected,row.digest].includes(hashOf(current))) fail("MIRA_CHAT_IMPORT_STALE");
        return bytes;
      };
      for (const entry of ready) {
        signal?.throwIfAborted();
        const relative = entry?.relative;
        let labelKey = "report.kindSettings", result = "report.settingRejected";
        try {
          if (safe(relative) && typeof entry.jobId === "string" && JOB.test(entry.jobId) && typeof entry.remove === "boolean") {
            labelKey = await identify(relative) || labelKey;
            const bytes = entry.remove ? null : await load(relative, payload(entry));
            if (!entry.remove && bytes === null) result = "report.settingFailed";
            else if (entry.digest === hashOf(bytes) && await validate(relative, bytes, signal, companion)) {
              const target = join(dataRoot, relative);
              const current = hashOf(await now(relative));
              if (current === entry.digest) result = "report.settingApplied";
              else if (current !== entry.expected) result = "report.settingChanged";
              else {
                signal?.throwIfAborted();
                if (entry.remove) await durableUnlink(target, { signal });
                else await put(target, bytes, signal);
                result = "report.settingApplied";
              }
            }
          }
        } catch { signal?.throwIfAborted(); result = "report.settingFailed"; }
        (result === "report.settingApplied" ? applied : kept).push(relative);
        if (result === "report.settingFailed") retry.push(entry);
        rows.push({ labelKey, result });
      }
      const id = hashOf(JSON.stringify({ owner, list }));
      await writeRecords(join(dataRoot, "chat-import", "results", id + ".json"), rows, signal);
      if (retry.length) await writeRecords(record, newestFirst ? retry.reverse() : retry, signal);
      else await rm(pendingDir, { recursive: true, force: true });
      return { applied, kept };
    },
  });
}

const failedSetting = () => [{ labelKey: "report.kindSettings", result: "report.settingFailed" }];

// One damaged owner must not mask the outcome of another owner at startup.
export async function applyPendingParts(dataRoot, owners, signal, fallback = new Map()) {
  for (const [owner, part] of Object.entries(owners)) {
    signal.throwIfAborted();
    try { await part.applyPending(signal); }
    catch {
      signal.throwIfAborted();
      const id = hashOf("pending:" + owner);
      try { await writeRecords(join(dataRoot, "chat-import", "results", id + ".json"), failedSetting(), signal); }
      catch {
        signal.throwIfAborted();
        fallback.set(id, failedSetting());
      }
    }
  }
  return fallback;
}

// Only owner-defined labels and outcomes cross the window boundary.
const labels = new Set(["report.kindSettings", "report.kindChats", "backup.window", "backup.roles", "backup.endpoints",
  "backup.folders", "backup.gpu", "backup.remembered"]);
const outcomes = new Set(["report.settingApplied", "report.settingChanged", "report.settingRejected", "report.settingFailed"]);
export async function settingResults(dataRoot, seen = [], fallback = new Map()) {
  const dir = join(dataRoot, "chat-import", "results");
  const reports = [];
  let files;
  try { files = await readdir(dir); }
  catch (error) { if (!fallback.size && error.code !== "ENOENT") throw error; files = []; }
  for (const [id, rows] of fallback) {
    if (seen.includes(id)) fallback.delete(id);
    else reports.push({ id, rows });
  }
  for (const name of files.sort()) {
    if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue;
    const path = join(dir, name), bytes = await readOrNull(path);
    if (bytes === null) continue;
    const id = hashOf(name + hashOf(bytes));
    let rows;
    try { rows = JSON.parse(bytes.toString("utf8")); } catch { rows = null; }
    if (!Array.isArray(rows)) rows = failedSetting();
    if (seen.includes(id)) await rm(path, { force: true });
    else reports.push({ id, rows: rows.filter(row => labels.has(row?.labelKey) && outcomes.has(row?.result))
      .map(({ labelKey, result }) => ({ labelKey, result })) });
  }
  return reports;
}
