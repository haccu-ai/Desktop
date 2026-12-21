import { readCheckedFile } from "../lib/checked-read.mjs";
import { randomBytes } from "node:crypto";
import { mkdir, open, lstat, unlink } from "node:fs/promises";
import { join } from "node:path";

const debt = () =>
  Object.assign(new Error("MIRA_AUXILIARY_CLEANUP_DEBT"), { code: "MIRA_AUXILIARY_CLEANUP_DEBT" });
const content = (root, nonce) => `MIRA_CONTAINMENT_DEBT_V1\nroot=${root}\nnonce=${nonce}\n`;

export function createAuxiliaryMarkerOps({ dataRoot, rootDigest }) {
  if (typeof dataRoot !== "string" || typeof rootDigest !== "function") throw debt();
  const directory = join(dataRoot, "auxiliary-containment");
  const retained = [];
  const live = new Map();
  let serial = Promise.resolve();
  const exclusive = (work) => {
    const result = serial.then(() => work());
    serial = result.catch(() => {});
    return result;
  };
  async function withHandle(path, flags, operation, identity) {
    const held = { path, identity, handle: await open(path, flags, 0o600) };
    let value, primary;
    try {
      value = await operation(held.handle, held);
    } catch (error) {
      primary = error;
    }
    try {
      await held.handle.close();
      held.handle = null;
    } catch (error) {
      primary = primary ? new AggregateError([primary, error], primary.message) : error;
    }
    if (primary) {
      held.error = primary;
      retained.push(held);
      throw primary;
    }
    return value;
  }
  const syncDirectory = (path) => withHandle(path, "r", (handle) => handle.sync());
  async function assertStartupClear(allowLive = false) {
    if (retained.length)
      throw Object.assign(debt(), { errors: retained.map((held) => held.error) });
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const entry = await lstat(directory);
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      entry.uid !== process.getuid() ||
      entry.mode & 0o077
    )
      throw debt();
    const names = await (await import("node:fs/promises")).readdir(directory);
    // A resident encoder legitimately coexists with another specialist.
    // Only markers owned by this exact incarnation may be present; an
    // orphan, replacement or missing live marker still fences admission.
    if (!allowLive && names.length) throw debt();
    if (names.length !== live.size || names.some(name => !live.has(join(directory, name)))) throw debt();
    for (const marker of live.values()) await marker.assertCurrent();
  }
  async function create({ nonce }) {
    await assertStartupClear(true);
    if (!/^[0-9a-f]{64}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(rootDigest())) throw debt();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, `${randomBytes(16).toString("hex")}.debt`),
      bytes = content(rootDigest(), nonce);
    const creation = { path, identity: Object.freeze({ root: rootDigest(), nonce }) };
    try {
      const stat = await withHandle(
        path,
        "wx",
        async (handle, held) => {
          await handle.writeFile(bytes);
          await handle.sync();
          const stat = await handle.stat();
          held.identity = creation.identity = Object.freeze({
            dev: stat.dev,
            ino: stat.ino,
            root: rootDigest(),
            nonce,
          });
          return stat;
        },
        creation.identity,
      );
      await syncDirectory(directory);
      const identity = Object.freeze({ dev: stat.dev, ino: stat.ino, root: rootDigest(), nonce });
      const marker = Object.freeze({
        path,
        identity,
        async assertCurrent() {
          const first = await lstat(path),
            actual = await readCheckedFile(path, first, "utf8"),
            second = await lstat(path);
          if (
            !first.isFile() ||
            first.dev !== identity.dev ||
            first.ino !== identity.ino ||
            !second.isFile() ||
            second.dev !== identity.dev ||
            second.ino !== identity.ino ||
            actual !== content(identity.root, identity.nonce)
          )
            throw debt();
        },
      });
      await marker.assertCurrent();
      live.set(path, marker);
      return marker;
    } catch (error) {
      creation.error = error;
      retained.push(creation);
      throw error;
    }
  }
  async function removeAfterSettled(marker) {
    try {
      if (live.get(marker?.path) !== marker) throw debt();
      await marker?.assertCurrent?.();
      await unlink(marker.path);
      try {
        await lstat(marker.path);
        throw debt();
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      await syncDirectory(directory);
      live.delete(marker.path);
    } catch (error) {
      retained.push({ marker, path: marker?.path, identity: marker?.identity, error });
      throw error;
    }
  }
  return Object.freeze({
    assertStartupClear: () => exclusive(assertStartupClear),
    create: (options) => exclusive(() => create(options)),
    removeAfterSettled: (marker) => exclusive(() => removeAfterSettled(marker)),
  });
}
