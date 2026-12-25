import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";

const EXECUTABLE = "/usr/bin/bwrap";
const BYTES = process.arch === "arm64" ? 67816 : 72160;
// Exact distribution builds qualified for the existing Host Shield contract.
// Package/version claims alone never grant executable authority.
const PACKAGES = Object.freeze(process.arch === "arm64" ? {
  "cd6b143283b464baf078ab09ca19dadc5bcc2423b833c4f9dd7e83f9ba1b640b": "0.9.0-1ubuntu0.3",
} : process.arch === "x64" ? {
  "52231e1caf55bcbc667b269f49c63599a6f7db4767ae6a039580d0ff853db712": "0.9.0-1ubuntu0.1",
  "e318903862396f96de3df57264e0158682b952fd3fb53ac23d876413e7b30f71": "0.9.0-1ubuntu0.3",
} : {});
const fail = (cause) => Object.assign(new Error("HOST_SANDBOX_UNAVAILABLE"), { code: "HOST_SANDBOX_UNAVAILABLE", cause });

async function inspect(signal) {
  signal?.throwIfAborted();
  let handle, primary;
  try {
    handle = await open(EXECUTABLE, constants.O_RDONLY | constants.O_NOFOLLOW);
    signal?.throwIfAborted();
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size !== BigInt(BYTES) || before.uid !== 0n || before.gid !== 0n ||
      (before.mode & 0o7777n) !== 0o755n) throw fail();
    const hash = createHash("sha256"), buffer = Buffer.alloc(65536);
    let offset = 0;
    while (offset < BYTES) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, BYTES - offset), offset);
      signal?.throwIfAborted();
      if (!bytesRead) throw fail();
      hash.update(buffer.subarray(0, bytesRead)); offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const sha256 = hash.digest("hex");
    if (!Object.hasOwn(PACKAGES, sha256) || ["dev", "ino", "size", "mtimeNs", "ctimeNs", "mode", "uid", "gid"].some((key) => before[key] !== after[key])) throw fail();
    return Object.freeze({ dev: before.dev, ino: before.ino, size: before.size, mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs, mode: before.mode, uid: before.uid, gid: before.gid,
      sha256, packageVersion: PACKAGES[sha256] });
  } catch (error) { primary = error; throw error?.code === "HOST_SANDBOX_UNAVAILABLE" ? error : fail(error); }
  finally {
    try { await handle?.close(); }
    catch (error) { if (primary) throw new AggregateError([primary, error], "HOST_SANDBOX_UNAVAILABLE"); throw fail(error); }
  }
}

export async function verifyHostCommandPrerequisite({ signal } = {}) {
  const identity = await inspect(signal);
  return Object.freeze({
    executable: EXECUTABLE, packageVersion: identity.packageVersion, sha256: identity.sha256, bytes: BYTES,
    async revalidate(nextSignal) {
      const current = await inspect(nextSignal);
      if (["dev", "ino", "size", "mtimeNs", "ctimeNs"].some((key) => identity[key] !== current[key])) throw fail();
      return true;
    },
  });
}
