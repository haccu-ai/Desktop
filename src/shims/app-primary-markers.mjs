import { readCheckedFile } from "../lib/checked-read.mjs";
import { randomBytes } from "node:crypto";
import { lstat, open, unlink } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";

const cleanupDebt = () => new Error("MIRA_CONTAINMENT_CLEANUP_DEBT");
const markerIo = (cause) => Object.assign(new Error("MIRA_CONTAINMENT_MARKER_IO"), { cause });

export const probeLegacySocket = (path, signal, socketFactory = connect) =>
  new Promise((resolveProbe) => {
    const socket = socketFactory(path);
    let terminal = false;
    let result;
    let closed = false;
    const complete = () => {
      if (terminal && closed) {
        socket.off("close", onClose);
        resolveProbe(result);
      }
    };
    const terminate = (value, destroy = true) => {
      if (terminal) return;
      terminal = true;
      result = value;
      clearTimeout(timer);
      socket.off("connect", onConnect);
      socket.off("error", onError);
      signal?.removeEventListener("abort", onAbort);
      if (destroy && !socket.destroyed) socket.destroy();
      complete();
    };
    const onConnect = () => terminate("live");
    const onError = () => terminate("ambiguous");
    const onAbort = () => terminate("abort");
    const onClose = () => {
      closed = true;
      if (!terminal) terminate("ambiguous", false);
      complete();
    };
    const timer = setTimeout(() => terminate("ambiguous"), 1000);
    socket.on("connect", onConnect);
    socket.on("error", onError);
    socket.on("close", onClose);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

// Every read is taken from the live capability projection.  This helper owns no
// incarnation decision or mutable ledger; AppProcess supplies the named mutations.
export function createPrimaryMarkers({
  state,
  markerPrepared,
  markerInstalled,
  markerCleared,
  markerDurability,
  legacyInstalled,
  probeLegacySocket,
} = {}) {
  const current = () => state();
  const markerBytes = () => {
    const { legacyDigest, markerNonce } = current();
    return `MIRA_CONTAINMENT_DEBT_V1\nroot=${legacyDigest}\nnonce=${markerNonce}\n`;
  };
  const syncDataRoot = async () => {
    const { markerOps, dataRoot } = current();
    const directory = await markerOps.open(dataRoot, "r");
    let failure;
    try {
      await directory.sync();
    } catch (error) {
      failure = error;
    }
    try {
      await directory.close();
    } catch (error) {
      failure ??= error;
    }
    if (failure) throw failure;
  };
  const markerExists = async () => {
    const { markerOps, markerPath } = current();
    try {
      await markerOps.lstat(markerPath);
      return true;
    } catch (error) {
      if (error?.code === "ENOENT") return false;
      throw error;
    }
  };
  const removeLocalPartialMarker = async (identity) => {
    const { markerOps, markerPath } = current();
    const before = await markerOps.lstat(markerPath);
    if (!before.isFile() || before.dev !== identity.dev || before.ino !== identity.ino)
      throw cleanupDebt();
    await markerOps.unlink(markerPath);
    try {
      await markerOps.lstat(markerPath);
      throw new Error("MIRA_CONTAINMENT_MARKER_STILL_PRESENT");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    await syncDataRoot();
    markerDurability(false);
  };
  const createMarker = async () => {
    const { markerOps, dataRoot } = current();
    const path = join(dataRoot, "containment.debt");
    const nonce = randomBytes(32).toString("hex");
    markerPrepared(path, nonce);
    const bytes = markerBytes();
    let handle;
    let identity;
    try {
      handle = await markerOps.open(path, "wx", 0o600);
      const stat = await handle.stat();
      if (!stat.isFile()) throw cleanupDebt();
      identity = { dev: stat.dev, ino: stat.ino, bytes };
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await syncDataRoot();
      markerInstalled(identity);
      markerDurability(true);
    } catch (error) {
      await handle?.close().catch(() => {});
      if (!identity) throw error;
      try {
        await removeLocalPartialMarker(identity);
      } catch (cleanupError) {
        throw markerIo(Object.assign(error, { cleanupError }));
      }
      throw error;
    }
  };
  const checkExactMarker = async (identity, remove) => {
    const { markerOps, markerPath, markerIdentity: currentIdentity } = current();
    identity ??= currentIdentity;
    if (!identity) throw cleanupDebt();
    try {
      const before = await markerOps.lstat(markerPath);
      if (
        !before.isFile() ||
        before.dev !== identity.dev ||
        before.ino !== identity.ino
      )
        throw cleanupDebt();
      const bytes = await markerOps.readFile(markerPath, "utf8", before);
      const again = await markerOps.lstat(markerPath);
      if (
        bytes !== identity.bytes ||
        !again.isFile() ||
        again.dev !== before.dev ||
        again.ino !== before.ino
      )
        throw cleanupDebt();
      if (!remove) return;
      await markerOps.unlink(markerPath);
      try {
        await markerOps.lstat(markerPath);
        throw new Error("MIRA_CONTAINMENT_MARKER_STILL_PRESENT");
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      await syncDataRoot();
      markerCleared();
      markerDurability(true);
    } catch (error) {
      if (error?.message === "MIRA_CONTAINMENT_CLEANUP_DEBT") throw error;
      markerDurability(false);
      throw markerIo(error);
    }
  };
  const legacyBytes = () => `MIRA_LEGACY_GUARD_V1\nroot=${current().legacyDigest}\n`;
  const writeLegacySentinel = async () => {
    const { socketPath } = current();
    const handle = await open(socketPath, "wx", 0o600);
    let stat;
    try {
      stat = await handle.stat();
      await handle.writeFile(legacyBytes());
      await handle.sync();
      await handle.close();
    } catch (error) {
      await handle.close().catch(() => {});
      try {
        const entry = await lstat(socketPath);
        if (entry.isFile() && entry.dev === stat?.dev && entry.ino === stat?.ino)
          await unlink(socketPath);
      } catch {}
      throw error;
    }
    legacyInstalled(socketPath, { dev: stat.dev, ino: stat.ino });
  };
  const acquireLegacyGuard = async () => {
    const { dataRoot, parentSignal } = current();
    const socketPath = join(dataRoot, "incarnation.sock");
    legacyInstalled(socketPath, undefined);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await writeLegacySentinel();
        return;
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      const stat = await lstat(socketPath);
      if (stat.isSocket()) {
        const result = await probeLegacySocket(socketPath, parentSignal);
        if (result === "abort") throw parentSignal.reason || new Error("PHASE2_START_ABORTED");
        throw new Error(
          result === "live" ? "MIRA_INCARNATION_LIVE" : "MIRA_LEGACY_LEASE_AMBIGUOUS",
        );
      }
      if (!stat.isFile()) throw new Error("LEASE_PATH_AMBIGUOUS");
      const bytes = await readCheckedFile(socketPath, stat, "utf8");
      const again = await lstat(socketPath);
      if (!again.isFile()) throw new Error("LEASE_PATH_AMBIGUOUS");
      const rechecked = await readCheckedFile(socketPath, again, "utf8");
      if (
        bytes !== legacyBytes() ||
        rechecked !== legacyBytes() ||
        attempt ||
        again.dev !== stat.dev ||
        again.ino !== stat.ino
      )
        throw new Error("LEASE_PATH_AMBIGUOUS");
      await unlink(socketPath);
    }
  };
  return Object.freeze({
    markerExists,
    markerBytes,
    syncDataRoot,
    createMarker,
    removeLocalPartialMarker,
    verifyExactMarker: () => checkExactMarker(undefined, false),
    removeExactMarker: identity => checkExactMarker(identity, true),
    legacyBytes,
    writeLegacySentinel,
    acquireLegacyGuard,
  });
}
