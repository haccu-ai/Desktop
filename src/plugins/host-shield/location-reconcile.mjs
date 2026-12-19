import { constants } from "node:fs";
import { open, lstat, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { LOCATION_MARKER, parseLocationRegistry } from "./location-registry.mjs";
import { mountIdentity, readMountSnapshot } from "./location-mounts.mjs";

const unavailable = (code) =>
  ["ENOENT", "ENOTDIR"].includes(code)
    ? "unavailable"
    : ["EACCES", "EROFS"].includes(code)
      ? "read_only"
      : "error";
const markerContents = "Protected by the application.\n";
const inside = (path, root) => {
  const part = relative(root, path);
  return part === "" || (part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part));
};
const sameIdentity = (left, right) =>
  left &&
  right &&
  left.dev === right.dev &&
  left.ino === right.ino &&
  JSON.stringify(left.mount) === JSON.stringify(right.mount);

async function ensureDeniedMarker(directory) {
  const path = `/proc/self/fd/${directory.fd}/${LOCATION_MARKER}`;
  try {
    await lstat(path);
  } catch (cause) {
    if (cause?.code !== "ENOENT") throw cause;
    await writeFile(path, markerContents, { flag: "wx", mode: 0o600 });
    const marker = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      await marker.sync();
    } finally {
      await marker.close();
    }
    await directory.sync();
  }
}

// Reconciliation is deliberately conservative: any uncertain inspection preserves an
// existing exclusion, and any extant marker object is a denial (never followed).
export async function reconcileLocationRegistry({
  registry,
  mounts,
  controlRoots = [],
  identities = new Map(),
  signal,
  assertCurrent = () => {},
  deny = () => {},
} = {}) {
  const current = parseLocationRegistry(registry),
    currentMounts = mounts ?? (await readMountSnapshot()),
    errors = [],
    locations = [],
    nextIdentities = new Map();
  for (const row of current.locations) {
    signal?.throwIfAborted();
    assertCurrent();
    let directory;
    const next = { ...row, error: null };
    try {
      directory = await open(
        row.displayPath,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      const stat = await directory.stat({ bigint: true });
      const canonical = await realpath(`/proc/self/fd/${directory.fd}`),
        mount = mountIdentity(canonical, currentMounts);
      const actualIdentity = Object.freeze({ dev: stat.dev, ino: stat.ino, mount });
      if (
        controlRoots.some((root) => inside(canonical, root)) ||
        (row.canonicalPath && row.canonicalPath !== canonical) ||
        (identities.has(row.id) && !sameIdentity(identities.get(row.id), actualIdentity))
      ) {
        next.status = "error";
        next.error = "Location identity changed.";
        deny([row.displayPath, row.canonicalPath, canonical].filter(Boolean));
        locations.push(Object.freeze(next));
        continue;
      }
      const marker = await lstat(`/proc/self/fd/${directory.fd}/${LOCATION_MARKER}`)
        .then(() => true)
        .catch((error) => {
          if (error?.code === "ENOENT") return false;
          throw error;
        });
      next.canonicalPath = canonical;
      next.status = "available";
      // A marker is evaluated on the descriptor path after canonical identity has
      // been established, so a replacement cannot restore inclusion mid-refresh.
      if (marker) {
        next.included = false;
        next.error = "Location is denied.";
        deny([row.displayPath, canonical]);
      } else if (!next.included) {
        await ensureDeniedMarker(directory);
        next.error = "Location is denied.";
        deny([row.displayPath, canonical]);
      }
      nextIdentities.set(row.id, actualIdentity);
    } catch (error) {
      next.status = unavailable(error?.code);
      next.error = `Location is unavailable (${error?.code ?? "error"}).`;
      errors.push(
        Object.freeze({
          path: row.displayPath,
          action: "inspect",
          error: error?.code ?? error.message,
        }),
      );
      if (!row.included) deny([row.displayPath, row.canonicalPath].filter(Boolean));
    } finally {
      try {
        await directory?.close();
      } catch (error) {
        errors.push(
          Object.freeze({ path: row.displayPath, action: "close", error: error.message }),
        );
        next.status = "error";
      }
    }
    locations.push(Object.freeze(next));
  }
  return Object.freeze({
    registry: Object.freeze({ version: 1, locations: Object.freeze(locations) }),
    identities: nextIdentities,
    errors: Object.freeze(errors),
    changed: JSON.stringify(current.locations) !== JSON.stringify(locations),
  });
}
