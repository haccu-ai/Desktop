import { randomBytes } from "node:crypto";
import { basename, relative, resolve } from "node:path";

const fail = (code = "MIRA_EXPORT_DENIED", extra = {}) =>
  Object.assign(new Error(code), { code, ...extra });

// R07 same-owner extraction: private descriptor-relative path validation,
// temp identity and close-cleanup helpers under the native-export-write
// mechanics. No file-action/policy owner: the writer performs the copy/commit
// action; these helpers allocate nothing durable and expose no writer state.
export function createNativeExportPath({ fsOps }) {
  const contained = (path, root) => {
    const part = relative(resolve(root), path);
    return part === "" || (!part.startsWith("../") && part !== "..");
  };
  const reserved = (path) => basename(path) === ".agentdenied";
  const close = async (handle) => {
    try {
      await handle?.close();
    } catch (error) {
      return error;
    }
    return null;
  };
  const tempNameFor = () => `.mira-export-${randomBytes(16).toString("hex")}.tmp`;
  const fdPath = (fd, name) => `/proc/self/fd/${fd}/${name}`;
  const cleanupTemporary = async ({ parent, tempName, tempIdentity }) => {
    if (!tempIdentity || !parent) return;
    const path = fdPath(parent.fd, tempName);
    let entry;
    try {
      entry = await fsOps.lstat(path, { bigint: true });
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    if (
      !entry.isFile() ||
      entry.isSymbolicLink() ||
      entry.dev !== tempIdentity.dev ||
      entry.ino !== tempIdentity.ino
    )
      throw fail("MIRA_EXPORT_CLEANUP_DEBT");
    await fsOps.unlink(path);
  };
  // FAT can defer writing the final directory entry's size after rename.
  const syncBackup = async (target, identity, bytes, flags) => {
    const verify = (entry) => {
      if (!entry.isFile() || entry.dev !== identity.dev || entry.ino !== identity.ino ||
          entry.size !== BigInt(bytes)) throw fail();
    };
    verify(await fsOps.lstat(target, { bigint: true }));
    const file = await fsOps.open(target, flags);
    try {
      verify(await file.stat({ bigint: true }));
      await file.sync();
    } finally {
      await file.close();
    }
    verify(await fsOps.lstat(target, { bigint: true }));
  };
  return Object.freeze({ syncBackup, contained, reserved, close, tempNameFor, fdPath, cleanupTemporary });
}

export function validExportName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 255 &&
    !/[\0\r\n\\/<>:"|?*]/.test(name) && ![".", ".."].includes(name);
}
