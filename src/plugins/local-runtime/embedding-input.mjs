import { createHash } from "node:crypto";
import { constants, fstatSync, lstatSync } from "node:fs";
import { open, realpath } from "node:fs/promises";

const unavailable = code => Object.assign(new Error(code), { code });
const same = (left, right) => left.dev === right.dev && left.ino === right.ino &&
  left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
const identity = stat => Object.freeze({
  dev: stat.dev,
  ino: stat.ino,
  size: stat.size,
  mtimeNs: stat.mtimeNs,
  ctimeNs: stat.ctimeNs,
});

function validArtifact(value) {
  return Object.isFrozen(value) && value && typeof value === "object" &&
    Object.keys(value).sort().join(",") === "bytes,id,path,sha256" &&
    typeof value.id === "string" && value.path.startsWith("/") && !value.path.includes("\0") &&
    Number.isSafeInteger(value.bytes) && value.bytes >= 0 && /^[a-f0-9]{64}$/.test(value.sha256);
}

// This is an input/descriptor lifetime only.  The owner supplies beforeClose so
// a transferred descriptor cannot be closed while its real readers are live.
export async function holdEmbeddingModel(value, { assertCurrent, signal, beforeClose } = {}) {
  if (typeof assertCurrent !== "function" || typeof beforeClose !== "function" || !validArtifact(value)) {
    throw unavailable("MIRA_EMBEDDING_ARTIFACT_INVALID");
  }
  signal?.throwIfAborted();
  assertCurrent();
  if (await realpath(value.path) !== value.path) throw unavailable("MIRA_EMBEDDING_ARTIFACT_INVALID");

  let handle;
  try {
    handle = await open(value.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size !== BigInt(value.bytes)) throw unavailable("MIRA_EMBEDDING_ARTIFACT_INVALID");
    const hash = createHash("sha256");
    const block = Buffer.allocUnsafe(1024 * 1024);
    for (let position = 0; position < value.bytes;) {
      signal?.throwIfAborted();
      assertCurrent();
      const { bytesRead } = await handle.read(block, 0, Math.min(block.length, value.bytes - position), position);
      if (!bytesRead) throw unavailable("MIRA_EMBEDDING_ARTIFACT_INVALID");
      hash.update(block.subarray(0, bytesRead));
      position += bytesRead;
    }
    const retained = identity(before);
    const after = await handle.stat({ bigint: true });
    if (hash.digest("hex") !== value.sha256 || !same(retained, identity(after))) {
      throw unavailable("MIRA_EMBEDDING_ARTIFACT_INVALID");
    }
    let releasePromise;
    return Object.freeze({
      role: "model",
      path: value.path,
      bytes: value.bytes,
      sha256: value.sha256,
      handle,
      assertCurrent() {
        assertCurrent();
        signal?.throwIfAborted();
        const disk = identity(lstatSync(value.path, { bigint: true }));
        const opened = identity(fstatSync(handle.fd, { bigint: true }));
        if (!same(retained, disk) || !same(retained, opened)) {
          throw unavailable("MIRA_EMBEDDING_ARTIFACT_STALE");
        }
      },
      release() {
        releasePromise ||= Promise.resolve()
          .then(() => beforeClose())
          .then(() => handle.close());
        return releasePromise;
      },
    });
  } catch (error) {
    let closeError;
    try { await handle?.close(); } catch (cause) { closeError = cause; }
    if (closeError) {
      const combined = new AggregateError([error, closeError], "MIRA_EMBEDDING_INPUT_CLEANUP_DEBT");
      combined.cleanupErrors = [closeError];
      throw combined;
    }
    throw error;
  }
}
