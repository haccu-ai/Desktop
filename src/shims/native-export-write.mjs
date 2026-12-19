import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute } from "node:path";
import { lstat, open, realpath, rename, unlink } from "node:fs/promises";
import { createNativeExportPath } from "./native-export-path.mjs";

const fail = (code = "MIRA_EXPORT_DENIED", extra = {}) =>
  Object.assign(new Error(code), { code, ...extra });

export function createNativeExportWriter({
  controlRoots = [],
  openArtifact,
  assertFileAction,
  fsOps = { lstat, open, realpath, rename, unlink },
} = {}) {
  if (typeof openArtifact !== "function" || typeof assertFileAction !== "function") throw fail();
  const path = createNativeExportPath({ fsOps });
  return Object.freeze({
    async write({ action, artifactId, destination, signal } = {}) {
      if (
        !isAbsolute(destination || "") ||
        destination.includes("\0") ||
        path.reserved(destination) ||
        controlRoots.some((root) => path.contained(destination, root))
      )
        throw fail();
      let source,
        parent,
        temp,
        primary,
        committed = false,
        tempName,
        tempIdentity,
        ownerAction;
      try {
        ownerAction = assertFileAction(action, { artifactId, destination });
        signal?.throwIfAborted();
        if (!ownerAction || !["archive-export", "export", "backup-export"].includes(ownerAction.kind)) throw fail();
        source = await openArtifact(artifactId, action);
        if (
          !source ||
          !Object.isFrozen(source) ||
          Object.keys(source).sort().join(",") !==
            "bytes,fileName,handle,mediaType,release,sha256" ||
          !source.handle ||
          !Number.isSafeInteger(source.bytes) ||
          source.bytes < 0 || (ownerAction.kind === "backup-export" && !source.bytes) ||
          !/^[0-9a-f]{64}$/.test(source.sha256) ||
          typeof source.mediaType !== "string" ||
          !source.mediaType ||
          typeof source.fileName !== "string" ||
          !source.fileName ||
          typeof source.release !== "function"
        )
          throw fail();
        const ceiling =
          ownerAction.kind === "backup-export" ? 8 * 1024 * 1024 * 1024 : ownerAction.kind === "archive-export" ? 528 * 1024 * 1024 : 64 * 1024 * 1024;
        const sourceStat = await source.handle.stat({ bigint: true });
        if (
          !sourceStat.isFile() ||
          sourceStat.size !== BigInt(source.bytes) ||
          source.bytes > ceiling
        )
          throw fail();
        const canonicalParent = await fsOps.realpath(dirname(destination));
        if (
          !isAbsolute(canonicalParent) ||
          controlRoots.some((root) => path.contained(canonicalParent, root))
        )
          throw fail();
        parent = await fsOps.open(
          canonicalParent,
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        );
        const parentStat = await parent.stat({ bigint: true });
        tempName = path.tempNameFor();
        const targetName = basename(destination);
        if (!targetName || targetName === "." || targetName === "..") throw fail();
        const tempPath = path.fdPath(parent.fd, tempName),
          targetPath = path.fdPath(parent.fd, targetName);
        temp = await fsOps.open(
          tempPath,
          constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
          0o600,
        );
        const tempStat = await temp.stat({ bigint: true });
        if (!tempStat.isFile()) throw fail();
        tempIdentity = Object.freeze({ dev: tempStat.dev, ino: tempStat.ino });
        const hash = createHash("sha256"),
          buffer = Buffer.alloc(65536);
        let offset = 0;
        while (offset < source.bytes) {
          signal?.throwIfAborted();
          assertFileAction(action, { artifactId, destination });
          const { bytesRead } = await source.handle.read(
            buffer,
            0,
            Math.min(buffer.length, source.bytes - offset),
            offset,
          );
          if (!bytesRead) throw fail();
          hash.update(buffer.subarray(0, bytesRead));
          let written = 0;
          while (written < bytesRead) {
            const result = await temp.write(buffer, written, bytesRead - written, offset + written);
            if (!result.bytesWritten) throw fail();
            written += result.bytesWritten;
          }
          offset += bytesRead;
        }
        const tail = await source.handle.read(Buffer.alloc(1), 0, 1, offset);
        if (tail.bytesRead || hash.digest("hex") !== source.sha256) throw fail();
        await temp.sync();
        signal?.throwIfAborted();
        assertFileAction(action, { artifactId, destination });
        const existing = await fsOps
          .lstat(targetPath)
          .catch((error) => (error?.code === "ENOENT" ? null : Promise.reject(error)));
        if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw fail();
        const currentParent = await parent.stat({ bigint: true });
        if (
          !currentParent.isDirectory() ||
          currentParent.dev !== parentStat.dev ||
          currentParent.ino !== parentStat.ino ||
          (await fsOps.realpath(`/proc/self/fd/${parent.fd}`)) !== canonicalParent
        )
          throw fail();
        signal?.throwIfAborted();
        assertFileAction(action, { artifactId, destination });
        await temp.close();
        temp = null;
        signal?.throwIfAborted();
        await fsOps.rename(tempPath, targetPath);
        committed = true;
        try {
          if (ownerAction.kind === "backup-export")
            await path.syncBackup(targetPath, tempIdentity, source.bytes, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
          await parent.sync();
        } catch (error) {
          throw fail("MIRA_EXPORT_COMMIT_UNCERTAIN", { committed: true, cause: error });
        }
        return Object.freeze({ savedAs: true });
      } catch (error) {
        primary = error;
        if (committed) primary.committed = true;
        throw primary;
      } finally {
        const cleanup = [];
        if (temp) {
          const closeError = await path.close(temp);
          if (closeError) cleanup.push(closeError);
        }
        if (!committed) {
          try {
            await path.cleanupTemporary({ parent, tempName, tempIdentity });
          } catch (error) {
            cleanup.push(error);
          }
        }
        const parentError = await path.close(parent);
        if (parentError) cleanup.push(parentError);
        try {
          await source?.release();
        } catch (error) {
          cleanup.push(error);
        }
        if (cleanup.length) {
          try {
            ownerAction?.markCleanupDebt?.(new AggregateError(cleanup, "MIRA_EXPORT_CLEANUP_DEBT"));
          } catch (debtError) {
            cleanup.push(debtError);
          }
          if (primary) throw new AggregateError([primary, ...cleanup], primary.message);
          throw new AggregateError(cleanup, "MIRA_EXPORT_CLEANUP_FAILED");
        }
      }
    },
  });
}
