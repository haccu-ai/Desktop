import { constants } from "node:fs";
import { open, readdir, lstat, link, mkdir, realpath, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { readConfinedFile, HOST_READ_MAXIMUM_BYTES } from "./confined-read.mjs";
import { markerAncestor, resolveExistingTarget, resolveWriteTarget } from "./location-policy.mjs";

const error = (code) => Object.assign(new Error(code), { code, status: 403 });
// Check the descriptor we actually acquired, not just the pathname that was
// approved before open. A moved parent must not redirect a subsequent write.
async function assertBound(policy, handle, expected) {
  if (!policy.fileScope) return;
  const path = await realpath(`/proc/self/fd/${handle.fd}`);
  if (path !== expected || policy.scopeForPath(path).state !== "included" || await markerAncestor(policy,path))
    throw error("HOST_SCOPE_DENIED");
}
export async function listHost({ policy, path, lease, expectedPath, includeEntry }) {
  lease.assertCurrent();
  const target = await resolveExistingTarget(policy, path);
  lease.assertCurrent();
  if ((expectedPath && target.canonicalPath!==expectedPath) || !target.stat.isDirectory()) throw error("HOST_SCOPE_DENIED");
  let handle;
  try {
    handle = await open(
      target.canonicalPath,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    const current = await handle.stat({ bigint: true });
    if (current.dev !== target.stat.dev || current.ino !== target.stat.ino)
      throw error("HOST_SCOPE_DENIED");
    await assertBound(policy, handle, target.canonicalPath);
    const rows = await readdir(`/proc/self/fd/${handle.fd}`, { withFileTypes: true }),
      visible = [];
    let truncated = false;
    for (const row of rows) {
      if (
        row.name === ".agentdenied" ||
        row.isSymbolicLink() ||
        (includeEntry && !includeEntry(row)) ||
        policy.scopeForPath(`${target.canonicalPath}/${row.name}`).state !== "included"
      )
        continue;
      if (visible.length === 500) {
        truncated = true;
        continue;
      }
      if (includeEntry) visible.push({name:row.name, kind:row.isDirectory() ? "directory" : "file"});
      else visible.push(`${row.isDirectory() ? "d" : "f"}\t${row.name}`);
    }
    lease.assertCurrent();
    if (includeEntry) return {entries:visible, truncated};
    return Object.freeze({
      text: visible.join("\n") || "Directory is empty.",
      path: target.canonicalPath,
      truncated,
    });
  } finally {
    await handle?.close();
  }
}
export async function readHost({ policy, path, maxBytes = 1024 * 1024, offset, limit, lease }) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > HOST_READ_MAXIMUM_BYTES)
    throw error("HOST_INPUT_INVALID");
  lease.assertCurrent();
  const target = await resolveExistingTarget(policy, path);
  if (!target.stat.isFile()) throw error("HOST_SCOPE_DENIED");
  const handle = await open(target.canonicalPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await assertBound(policy, handle, target.canonicalPath);
    if (policy.fileScope && target.stat.nlink > 1n) throw error("HOST_SCOPE_DENIED");
  } catch (cause) {
    await handle.close();
    throw cause;
  }
  return readConfinedFile(
    {
      handle,
      kind: "read",
      path: target.canonicalPath,
      identity: target.stat,
      signal: lease.signal,
      assertCurrent: () => lease.assertCurrent(),
    },
    maxBytes, { offset, limit },
  );
}
export async function writeHost({ policy, path, content, overwrite = false, lease }) {
  if (
    typeof content !== "string" ||
    Buffer.byteLength(content) > 10 * 1024 * 1024 ||
    typeof overwrite !== "boolean"
  )
    throw error("HOST_INPUT_INVALID");
  lease.assertCurrent();
  const target = await resolveWriteTarget(policy, path);
  lease.assertCurrent();
  let parent = await open(
    target.canonicalPath,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    let expected = target.canonicalPath;
    await assertBound(policy, parent, expected);
    for (const component of target.missingParents) {
      lease.assertCurrent();
      if (
        policy.scopeForPath(target.targetPath).state !== "included" ||
        (await markerAncestor(policy, target.targetPath))
      )
        throw error("HOST_SCOPE_DENIED");
      await assertBound(policy, parent, expected);
      const childPath = `/proc/self/fd/${parent.fd}/${component}`;
      await mkdir(childPath, { mode: 0o700 }).catch((cause) =>
        cause?.code === "EEXIST" ? undefined : Promise.reject(cause),
      );
      lease.assertCurrent();
      if (
        policy.scopeForPath(target.targetPath).state !== "included" ||
        (await markerAncestor(policy, target.targetPath))
      )
        throw error("HOST_SCOPE_DENIED");
      const child = await open(
        childPath,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      await parent.close();
      parent = child;
      expected = join(expected, component);
    }
    await assertBound(policy, parent, dirname(target.targetPath));
  } catch (cause) {
    await parent.close().catch(() => {});
    throw cause;
  }
  const temporaryName = `.mira-${randomBytes(16).toString("hex")}.tmp`,
    temporary = `/proc/self/fd/${parent.fd}/${temporaryName}`,
    destination = `/proc/self/fd/${parent.fd}/${target.name}`;
  let temporaryIdentity,
    committed = false,
    primary;
  const assertParent = async () => {
    await assertBound(policy, parent, dirname(target.targetPath));
    const current = await parent.stat({ bigint: true });
    if (
      !current.isDirectory() ||
      (await markerAncestor(policy, target.targetPath)) ||
      policy.scopeForPath(target.targetPath).state !== "included"
    )
      throw error("HOST_SCOPE_DENIED");
    lease.assertCurrent();
  };
  const unlinkOwnedTemporary = async () => {
    if (!temporaryIdentity) return;
    let entry;
    try {
      entry = await lstat(temporary, { bigint: true });
    } catch (cause) {
      if (cause?.code === "ENOENT") return;
      throw cause;
    }
    if (
      !entry.isFile() ||
      entry.isSymbolicLink() ||
      entry.dev !== temporaryIdentity.dev ||
      entry.ino !== temporaryIdentity.ino
    )
      throw error("HOST_SCOPE_DENIED");
    await unlink(temporary);
  };
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile()) throw error("HOST_SCOPE_DENIED");
      temporaryIdentity = Object.freeze({ dev: stat.dev, ino: stat.ino });
      const bytes = Buffer.from(content);
      let written = 0;
      while (written < bytes.length) {
        lease.assertCurrent();
        const result = await handle.write(bytes, written, bytes.length - written, written);
        if (!result.bytesWritten) throw error("HOST_WRITE_FAILED");
        written += result.bytesWritten;
      }
      await assertParent();
      const existing = await lstat(destination, { bigint: true }).catch((value) =>
        value.code === "ENOENT" ? null : Promise.reject(value),
      );
      if (existing && (!existing.isFile() || (overwrite && existing.nlink !== 1n)))
        throw error("HOST_SCOPE_DENIED");
      if (existing && !overwrite) throw error("HOST_WRITE_EXISTS");
      // Carry ordinary permissions only. Never grant set-id bits to replacement content.
      if (existing) await handle.chmod(Number(existing.mode & 0o777n));
      await handle.sync();
      const staged = await lstat(temporary, { bigint: true });
      if (staged.dev !== stat.dev || staged.ino !== stat.ino || staged.nlink !== 1n)
        throw error("HOST_SCOPE_DENIED");
      if (existing) {
        const current = await lstat(destination, { bigint: true });
        if (existing.dev !== current.dev || existing.ino !== current.ino ||
            existing.ctimeNs !== current.ctimeNs || current.nlink !== 1n)
          throw error("HOST_SCOPE_DENIED");
      }
    } finally {
      await handle.close();
    }
    await assertParent();
    if (!overwrite) {
      await link(temporary, destination);
      committed = true;
      await unlinkOwnedTemporary();
    } else {
      await rename(temporary, destination);
      committed = true;
    }
    temporaryIdentity = undefined;
    await parent.sync();
    return Object.freeze({
      text: `Wrote ${Buffer.byteLength(content)} bytes to ${target.targetPath}`,
      path: target.targetPath,
      bytes: Buffer.byteLength(content),
      committed,
    });
  } catch (cause) {
    primary = cause;
    if (committed) cause.committed = true;
    throw cause;
  } finally {
    const cleanup = [];
    try {
      await unlinkOwnedTemporary();
    } catch (cause) {
      cleanup.push(cause);
    }
    try {
      await parent.close();
    } catch (cause) {
      cleanup.push(cause);
    }
    if (cleanup.length) {
      if (primary) throw new AggregateError([primary, ...cleanup], primary.message);
      throw new AggregateError(cleanup, "HOST_WRITE_CLEANUP_FAILED");
    }
  }
}
