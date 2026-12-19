import { lstat, open, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";

// A repeatable, bounded source for large replacements. Recheck the bytes
// while copying, before rename, and read back the published file by digest.
async function fileDigest(path, signal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, {signal})) hash.update(chunk);
  return hash.digest("hex");
}
export class VerifiedFile {
  static async from(path, signal) { return new VerifiedFile(path, await fileDigest(path, signal)); }
  constructor(path, digest) { this.path = path; this.digest = digest; Object.freeze(this); }
  async *chunks(signal) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(this.path, {signal})) {
      hash.update(chunk);
      yield chunk;
    }
    if (hash.digest("hex") !== this.digest) throw new Error("MIRA_ATOMIC_FILE_SOURCE_CHANGED");
  }
}

const nativeFsOps = () => ({ lstat, open, readFile, rename, unlink });
const cancelled = (signal) => {
  if (signal?.aborted) throw signal.reason || new Error("MIRA_FILE_OPERATION_ABORTED");
};
const cleanupFailure = (error, cleanup, kind, temporary) => {
  const failures = error.cleanupErrors ? [...error.cleanupErrors] : [];
  failures.push(cleanup);
  error.cleanupErrors = failures;
  // Secret-free facts only: which cleanup step failed and the temporary's own name.
  error.cleanupFacts = Object.freeze([...(error.cleanupFacts ?? []), Object.freeze({ kind, temporary: temporary && basename(temporary) })]);
};

export async function syncDirectory(path, { fsOps } = {}) {
  const ops = { ...nativeFsOps(), ...fsOps };
  const directory = await ops.open(path, "r");
  let failure;
  try { await directory.sync(); } catch (error) { failure = error; }
  try { await directory.close(); } catch (close) {
    // A subsequent sync opens a different handle and cannot prove this close.
    failure ??= Object.assign(new Error("MIRA_DIRECTORY_CLOSE_FAILED", { cause: close }), { code: close.code });
    cleanupFailure(failure, close, "handle-close");
  }
  if (failure) throw failure;
}

export async function atomicReplaceFile(canonicalPath, bytes, { signal, fsOps } = {}) {
  fsOps = { ...nativeFsOps(), ...fsOps };
  const stream = bytes instanceof VerifiedFile;
  const content = stream ? bytes.chunks(signal) : Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const temporary = join(dirname(canonicalPath), `.${basename(canonicalPath)}.mira-${randomBytes(16).toString("hex")}.tmp`);
  const effects = { temporary, written: false, fileSynced: false, closed: false, renamed: false, directorySynced: false, readbackVerified: false };
  let handle, identity, renameAttempted = false;
  try {
    cancelled(signal);
    handle = await fsOps.open(temporary, "wx", 0o600);
    const stat = await handle.stat();
    identity = { dev: stat.dev, ino: stat.ino, uid: stat.uid, nlink: stat.nlink };
    await handle.writeFile(content); effects.written = true;
    await handle.sync(); effects.fileSynced = true;
    try { await handle.close(); effects.closed = true; }
    catch (close) {
      // Node can invalidate FileHandle.fd before native close rejects. A
      // later best-effort close may then be a no-op, not proof of release.
      const failure = Object.assign(new Error("MIRA_TEMP_CLOSE_FAILED", { cause: close }), { code: close.code });
      cleanupFailure(failure, close, "handle-close", temporary);
      throw failure;
    }
    handle = undefined;
    cancelled(signal);
    renameAttempted = true;
    await fsOps.rename(temporary, canonicalPath); effects.renamed = true;
    await syncDirectory(dirname(canonicalPath), { fsOps }); effects.directorySynced = true;
    if (stream ? await fileDigest(canonicalPath, signal) !== bytes.digest : !Buffer.from(await fsOps.readFile(canonicalPath)).equals(content)) throw new Error("MIRA_ATOMIC_FILE_READBACK_FAILED");
    effects.readbackVerified = true;
    return Object.freeze({ ...effects });
  } catch (error) {
    if (!effects.renamed && renameAttempted) {
      try {
        const current = await fsOps.lstat(canonicalPath);
        if (current.isFile() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino && current.nlink === 1) effects.renamed = true;
      } catch (inspection) {
        if (inspection.code !== "ENOENT") cleanupFailure(error, inspection, "destination-inspect", temporary);
      }
    }
    if (handle && !identity) {
      // Exclusive creation succeeded but stat failed. Do not unlink by name.
      cleanupFailure(error, new Error("MIRA_ATOMIC_TEMP_UNVERIFIED"), "temp-inspect", temporary);
    }
    error.atomicFileEffects = Object.freeze({ ...effects });
    if (handle) {
      try { await handle.close(); } catch (cleanup) { cleanupFailure(error, cleanup, "handle-close", temporary); }
      handle = undefined;
    }
    if (!effects.renamed && identity) {
      const recordRollback = (cleanup, step) => {
        cleanupFailure(error, cleanup, step, temporary);
        for (const [i, fact] of (cleanup.cleanupFacts ?? []).entries()) {
          if (fact.kind === "handle-close") cleanupFailure(error, cleanup.cleanupErrors[i], fact.kind, temporary);
        }
      };
      let step = "temp-inspect";
      try {
        const current = await fsOps.lstat(temporary);
        const uid = typeof process.getuid === "function" ? process.getuid() : identity.uid;
        step = "temp-ownership";
        if (!current.isFile() || current.isSymbolicLink() || current.dev !== identity.dev || current.ino !== identity.ino || current.uid !== uid || current.nlink !== 1) throw new Error("MIRA_ATOMIC_TEMP_OWNERSHIP_AMBIGUOUS");
        step = "temp-unlink";
        await fsOps.unlink(temporary);
        step = "directory-sync";
        await syncDirectory(dirname(canonicalPath), { fsOps });
      } catch (cleanup) {
        if (step !== "directory-sync" && cleanup?.code === "ENOENT") {
          try { await syncDirectory(dirname(canonicalPath), { fsOps }); }
          catch (syncError) { recordRollback(syncError, "directory-sync"); }
        } else recordRollback(cleanup, step);
      }
    }
    throw error;
  }
}

export async function durableUnlink(path, { signal, fsOps } = {}) {
  fsOps = { ...nativeFsOps(), ...fsOps };
  const effects = { unlinked: false, directorySynced: false, absenceVerified: false };
  try {
    cancelled(signal);
    await fsOps.unlink(path); effects.unlinked = true;
    await syncDirectory(dirname(path), { fsOps }); effects.directorySynced = true;
    try {
      await fsOps.lstat(path);
      throw new Error("MIRA_DURABLE_UNLINK_PATH_PRESENT");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    effects.absenceVerified = true;
    return Object.freeze({ ...effects });
  } catch (error) {
    if (!effects.unlinked) {
      try { await fsOps.lstat(path); }
      catch (observed) { if (observed?.code === "ENOENT") effects.unlinked = true; }
    }
    error.durableUnlinkEffects = Object.freeze({ ...effects });
    throw error;
  }
}
