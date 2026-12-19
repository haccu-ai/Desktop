// Job folders: files an import is given are kept under
// <dataRoot>/chat-import/jobs/<job>/ only while the import runs, under names
// the job chooses; the names they arrived with are kept as data only (O11).
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

// Keep attribution on the host through the scan, not in the public report.
export const inputResult = (index, row) => Number.isInteger(index)
  ? Object.defineProperty(row, "inputIndex", { value: index }) : row;

const GiB = 1024 ** 3, MiB = 1024 ** 2;
export const JOB_LIMITS = Object.freeze({
  importBytes: 8 * GiB,       // files given to one import
  expandedBytes: 8 * GiB,     // archive contents once expanded
  archiveEntries: 100_000,
  elementBytes: 64 * MiB,     // one element of a top-level JSON array
  jsonBytes: 256 * MiB,       // any other JSON file
  lineBytes: 64 * MiB,        // one JSONL line
  databaseBytes: 8 * GiB,     // a program's database file
});

export class JobError extends Error {
  constructor(code, reason, message = code) { super(message); this.code = code; this.reason = reason; }
}

export const jobsRoot = dataRoot => join(dataRoot, "chat-import", "jobs");
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export const validJobId = value => typeof value === "string" && JOB_ID.test(value);

// A relative path as a browser or archive gives it: kept as data, never as a
// place to write. Absolute paths, `..` parts, empty parts and control
// characters are refused.
export function checkRelativePath(value) {
  if (typeof value !== "string" || !value || value.length > 4096 || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  const path = value.replaceAll("\\", "/");
  if (path.startsWith("/") || /^[A-Za-z]:/u.test(path)) return null;
  const parts = path.split("/").filter((part, index, all) => !(part === "" && index === all.length - 1));
  if (!parts.length || parts.some(part => part === "" || part === "." || part === "..")) return null;
  return parts.join("/");
}

// Removes every job folder left by an earlier run, and nothing else.
export async function removeLeftoverJobs(dataRoot) {
  const root = jobsRoot(dataRoot);
  let names;
  try { names = await readdir(root, { withFileTypes: true }); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  const removed = [];
  for (const entry of names) {
    if (!entry.isDirectory() || !validJobId(entry.name)) continue;
    await rm(join(root, entry.name), { recursive: true, force: true });
    removed.push(entry.name);
  }
  return removed;
}

function limitBytes(limit, onExceed) {
  let seen = 0;
  return new Transform({
    transform(chunk, _encoding, done) {
      seen += chunk.length;
      if (seen > limit) { done(onExceed()); return; }
      done(null, chunk);
    },
  });
}

export async function createJob({ dataRoot, limits = {}, id = randomUUID() }) {
  if (!validJobId(id)) throw new JobError("MIRA_CHAT_IMPORT_JOB", "reason.damaged");
  const settings = { ...JOB_LIMITS, ...limits };
  const dir = join(jobsRoot(dataRoot), id);
  await mkdir(join(dir, "in"), { recursive: true });
  await mkdir(join(dir, "x"), { recursive: true });
  let given = 0, expanded = 0, members = 0, counter = 0;
  const scans = new Map();
  const files = [];
  const nextName = folder => join(dir, folder, String(++counter).padStart(7, "0"));
  const job = {
    id, dir, limits: settings, files, refusedInputs: [],
    // Streams one given file into the job under a job-chosen name; its
    // relative path is validated and kept as data.
    async addFile(relativePath, source, { signal, reportLimit = false } = {}) {
      const path = checkRelativePath(relativePath);
      if (!path) throw new JobError("MIRA_CHAT_IMPORT_PATH", "reason.damaged");
      const staged = nextName("in");
      const hash = createHash("sha256");
      let bytes = 0;
      const count = new Transform({ transform(chunk, _e, done) { hash.update(chunk); bytes += chunk.length; given += chunk.length;
        if (given > settings.importBytes) { if (reportLimit) return done(); done(new JobError("MIRA_CHAT_IMPORT_TOO_LARGE", "reason.tooLarge")); return; } done(null, chunk); } });
      try { await pipeline(source, count, createWriteStream(staged, { flags: "wx" }), { signal }); }
      catch (error) { given -= bytes; await rm(staged, { force: true }); throw error; }
      if (given > settings.importBytes) {
        given -= bytes;
        await rm(staged, { force: true });
        const refused = { path, size: bytes, reason: "reason.tooLarge", container: null };
        job.refusedInputs.push(refused);
        return refused;
      }
      const file = { path, staged, size: bytes, sha256: hash.digest("hex") };
      files.push(file);
      return file;
    },
    async removeInput(file) {
      const index = files.indexOf(file);
      if (index < 0) return;
      files.splice(index, 1);
      given -= file.size;
      const previous = scans.get(file);
      if (previous) {
        expanded -= previous.bytes; members -= previous.members;
        scans.delete(file);
        for (const path of previous.staged) await rm(path, { force: true });
      }
      await rm(file.staged, { force: true });
    },
    // A new staging path for a file the reader writes (an archive entry or a
    // JSON element), counted against the expanded-contents limit.
    stagePath() { return nextName("x"); },
    scanOf: (file) => scans.get(file),
    remember(file, out) {
      expanded += out.bytes; members += out.members;
      scans.set(file, out);
    },
    admitMembers(out, count, onExceed) {
      out.members += count;
      if (members + out.members > settings.archiveEntries) throw onExceed();
    },
    expandedLimit(out, onExceed) {
      return new Transform({ transform(chunk, _e, done) {
        out.bytes += chunk.length;
        if (expanded + out.bytes > settings.expandedBytes) return done(onExceed());
        done(null, chunk);
      } });
    },
    async stageBuffer(buffer) {
      const staged = nextName("x");
      await writeFile(staged, buffer, { flag: "wx" });
      return staged;
    },
    limitBytes,
    async size(path) { return (await stat(path)).size; },
    async remove() { await rm(dir, { recursive: true, force: true }); },
  };
  return job;
}


// A closed job cannot accept more files. Keep its cleanup operation available
// to repeat DELETE and retirement until the directory has actually gone.
export function createCleanupQueue() {
  const pending = new Map();
  function run(id, remove) {
    if (remove && !pending.has(id)) pending.set(id,{remove});
    const item = pending.get(id);
    if (!item) return Promise.resolve();
    item.work ??= Promise.resolve().then(item.remove).then(() => { pending.delete(id); }, error => {
      item.work = null;
      throw error;
    });
    return item.work;
  }
  return {run, async settle() {
    const results = await Promise.allSettled([...pending.keys()].map(id => run(id)));
    const errors = results.filter(row=>row.status==="rejected").map(row=>row.reason);
    if (errors.length) throw new AggregateError(errors,"MIRA_CHAT_IMPORT_CLEANUP_FAILED");
  }};
}

export function guardJobOperations(api, state, fail) {
  // A job owns its files until the current operation settles, including on retirement.
  for (const name of ["site", "local", "addFile", "scan", "chooseFolder", "find", "manifest", "guide", "downloads", "manifestLink", "manifestCheck", "manifestChoice", "commit", "batch", "confirm", "saveReplaced", "saveReplacedSettings", "done"]) {
    const action = api[name];
    api[name] = async (id, ...args) => {
      const mine = state(id);
      if (mine.active || mine.finishing) fail("MIRA_CHAT_IMPORT_BUSY");
      if (mine.transfer && ["site", "local", "addFile", "scan", "chooseFolder", "find", "manifestLink", "manifestCheck", "manifestChoice", "commit"].includes(name)) fail("MIRA_CHAT_IMPORT_BUSY");
      const work = action.call(api, id, ...args);
      if (name === "done") mine.finishing = work;
      else mine.active = work;
      let original;
      try { return await work; }
      catch (error) { original = error; throw error; }
      finally {
        mine.active = null; mine.finishing = null;
        // Never wait for our own active promise inside discard. Release
        // admission only after staging cleanup, retaining durable effects.
        if (mine.commitFailed) {
          try { await api.cancel(id); }
          catch (cleanup) {
            throw Object.assign(new AggregateError([original,cleanup], cleanup.message, { cause: original }), { code: original?.code });
          }
        }
      }
    };
  }
  return Object.freeze(api);
}
