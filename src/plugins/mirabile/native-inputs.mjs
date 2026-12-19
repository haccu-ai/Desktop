import { createHash } from "node:crypto";
import { constants, fstatSync, lstatSync } from "node:fs";
import { open, realpath } from "node:fs/promises";

const fail = code => Object.assign(new Error(code), { code });
const ROLES = Object.freeze(["model", "projector", "input"]);
const same = (left, right) => left.dev === right.dev && left.ino === right.ino &&
  left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
const identity = stat => Object.freeze({
  dev: stat.dev,
  ino: stat.ino,
  size: stat.size,
  mtimeNs: stat.mtimeNs,
  ctimeNs: stat.ctimeNs,
});

function validFacts(value) {
  return Object.isFrozen(value) && value && typeof value === "object" &&
    Object.keys(value).sort().join(",") === "bytes,id,path,sha256" &&
    typeof value.id === "string" && value.id && value.path.startsWith("/") && !value.path.includes("\0") &&
    Number.isSafeInteger(value.bytes) && value.bytes >= 0 && /^[a-f0-9]{64}$/.test(value.sha256);
}

// A retained input descriptor for one selected file fact.  The semantic parent
// (incarnation/operation) stays in the supplied assertCurrent; this helper owns
// only the descriptor lifetime, its hash verification and its currentness.
export async function holdNativeInput(facts, { role, signal, assertCurrent } = {}) {
  if (!ROLES.includes(role) || typeof assertCurrent !== "function" || !validFacts(facts)) throw fail("MIRA_NATIVE_INPUT_INVALID");
  signal?.throwIfAborted();
  assertCurrent();
  if (await realpath(facts.path) !== facts.path) throw fail("MIRA_NATIVE_INPUT_INVALID");
  let handle;
  try {
    handle = await open(facts.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size !== BigInt(facts.bytes)) throw fail("MIRA_NATIVE_INPUT_INVALID");
    const hash = createHash("sha256");
    const block = Buffer.allocUnsafe(1024 * 1024);
    for (let position = 0; position < facts.bytes;) {
      signal?.throwIfAborted();
      assertCurrent();
      const { bytesRead } = await handle.read(block, 0, Math.min(block.length, facts.bytes - position), position);
      if (!bytesRead) throw fail("MIRA_NATIVE_INPUT_INVALID");
      hash.update(block.subarray(0, bytesRead));
      position += bytesRead;
    }
    const retained = identity(before);
    const after = await handle.stat({ bigint: true });
    if (hash.digest("hex") !== facts.sha256 || !same(retained, identity(after))) throw fail("MIRA_NATIVE_INPUT_INVALID");
    let releasePromise;
    return Object.freeze({
      role,
      path: facts.path,
      bytes: facts.bytes,
      sha256: facts.sha256,
      handle,
      assertCurrent() {
        assertCurrent();
        signal?.throwIfAborted();
        const disk = identity(lstatSync(facts.path, { bigint: true }));
        const opened = identity(fstatSync(handle.fd, { bigint: true }));
        if (!same(retained, disk) || !same(retained, opened)) throw fail("MIRA_NATIVE_INPUT_STALE");
      },
      release() {
        releasePromise ||= handle.close();
        return releasePromise;
      },
    });
  } catch (error) {
    let closeError;
    try { await handle?.close(); } catch (cause) { closeError = cause; }
    if (closeError) {
      const combined = new AggregateError([error, closeError], "MIRA_NATIVE_INPUT_CLEANUP_DEBT");
      combined.cleanupErrors = [closeError];
      throw combined;
    }
    throw error;
  }
}
