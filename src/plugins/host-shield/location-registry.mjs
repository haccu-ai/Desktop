import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { readFile, mkdir, lstat, open, unlink, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { ensureDeniedMarker, markerContents, reconcileLocationRegistry } from "./location-reconcile.mjs";
import { mountIdentity, readMountSnapshot } from "./location-mounts.mjs";

export const LOCATION_REGISTRY_VERSION = 1;
export const LOCATION_MARKER = ".agentdenied";
export const failure = (code, cause) => Object.assign(new Error(code), { code, cause });
const validPath = (value) => typeof value === "string" && value === resolve(value) && isAbsolute(value) && !value.includes("\0") && !value.split("/").includes(LOCATION_MARKER);
const clone = (record) =>
  Object.freeze({
    id: record.id,
    displayPath: record.displayPath,
    canonicalPath: record.canonicalPath,
    included: record.included,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    error: record.error,
  });

// The registry owns the durable spelling of a newly admitted root.  Keep this
// deliberately lexical: resolving symlinks is an observation made later by
// reconciliation through a held descriptor, never an authority grant here.
export function normalizeLocationInput(value) {
  if (typeof value !== "string") throw failure("HOST_LOCATION_INPUT_INVALID");
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 4096 || trimmed.includes("\0"))
    throw failure("HOST_LOCATION_INPUT_INVALID");
  if (trimmed.split(/[\\/]/u).some((component) => component === ".." || component === LOCATION_MARKER)) throw failure("HOST_LOCATION_INPUT_INVALID");
  const windowsHome = process.env.MIRA_WINDOWS_USER_HOME;
  if (windowsHome && (/^[\\/]{2}/.test(trimmed) || /^[a-z]:(?![\\/])/i.test(trimmed))) throw failure("HOST_LOCATION_INPUT_INVALID");
  const home = windowsHome || homedir();
  const path = windowsHome ? trimmed.replaceAll("\\", "/").replace(/^([a-z]):\//i, (_, drive) => "/mnt/" + drive.toLowerCase() + "/") : trimmed;
  const raw =
    path === "~"
      ? home
      : path.startsWith("~/") || path.startsWith("~\\")
        ? join(home, path.slice(2))
        : path;
  const result = resolve(home, raw);
  if (!validPath(result)) throw failure("HOST_LOCATION_INPUT_INVALID");
  return result;
}

export function parseLocationRegistry(value) {
  const object = typeof value === "string" ? JSON.parse(value) : value;
  if (
    !object ||
    Object.keys(object).sort().join(",") !== "locations,version" ||
    object.version !== LOCATION_REGISTRY_VERSION ||
    !Array.isArray(object.locations)
  )
    throw failure("HOST_LOCATION_REGISTRY_INVALID");
  const ids = new Set(),
    paths = new Set();
  const locations = object.locations.map((row) => {
    if (
      !row ||
      Object.keys(row).sort().join(",") !==
        "canonicalPath,createdAt,displayPath,error,id,included,status,updatedAt" ||
      typeof row.id !== "string" ||
      !row.id ||
      ids.has(row.id) ||
      !validPath(row.displayPath) ||
      !(row.canonicalPath === null || validPath(row.canonicalPath)) ||
      typeof row.included !== "boolean" ||
      !["available", "unavailable", "read_only", "error"].includes(row.status) ||
      typeof row.createdAt !== "string" ||
      typeof row.updatedAt !== "string" ||
      !(row.error === null || typeof row.error === "string")
    )
      throw failure("HOST_LOCATION_REGISTRY_INVALID");
    const rowPaths = new Set([row.displayPath, row.canonicalPath].filter(Boolean));
    for (const path of rowPaths) {
      if (paths.has(path)) throw failure("HOST_LOCATION_REGISTRY_INVALID");
    }
    for (const path of rowPaths) paths.add(path);
    ids.add(row.id);
    return clone(row);
  });
  return Object.freeze({ version: LOCATION_REGISTRY_VERSION, locations: Object.freeze(locations) });
}
export async function loadLocationRegistry(path) {
  try {
    return parseLocationRegistry(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT")
      return Object.freeze({ version: 1, locations: Object.freeze([]) });
    if (error?.code === "HOST_LOCATION_REGISTRY_INVALID") throw error;
    throw failure("HOST_LOCATION_REGISTRY_UNAVAILABLE", error);
  }
}
export async function mutateLocationRegistry({ path, current, mutate, signal, fsOps } = {}) {
  if (typeof path !== "string" || typeof mutate !== "function")
    throw failure("HOST_LOCATION_REGISTRY_INVALID");
  signal?.throwIfAborted();
  const base = parseLocationRegistry(current),
    next = parseLocationRegistry(await mutate(base));
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  signal?.throwIfAborted();
  await atomicReplaceFile(path, `${JSON.stringify(next)}\n`, { signal, fsOps });
  return next;
}
export function newLocation({ displayPath, canonicalPath, included = true, now = new Date().toISOString() } = {}) {
  if (!validPath(displayPath) || !validPath(canonicalPath))
    throw failure("HOST_LOCATION_INPUT_INVALID");
  return clone({
    id: randomUUID(),
    displayPath,
    canonicalPath,
    included,
    status: "available",
    createdAt: now,
    updatedAt: now,
    error: null,
  });
}

// The durable registry is the sole mutation/refresh slot. Its public surface has no
// generic filesystem capability: all paths arrive through the Host Shield owner.
export function createLocationRegistry({ file, controlRoots = [], assertIncarnation = () => {}, retirementSignal, reconcileFolders, cancelEffects, joinEffects } = {}) {
  if (
    typeof file !== "string" ||
    !file ||
    typeof cancelEffects !== "function" ||
    typeof joinEffects !== "function"
  )
    throw failure("HOST_LOCATION_REGISTRY_INVALID");
  let registry = Object.freeze({ version: 1, locations: Object.freeze([]) });
  let initialized = false,
    retiring = false,
    slot = null,
    retainedDebt = null, folderDebt = null,
    revision = 0,
    available = true,
    loadError = null,
    runtimeIdentities = new Map();
  const ensureLive = () => {
    assertIncarnation();
    if (retiring || retirementSignal?.aborted) throw failure("HOST_LOCATION_REGISTRY_UNAVAILABLE");
  };
  async function markerDirectory(path) {
    return open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  }
  async function createDeniedMarker(path) {
    const directory = await markerDirectory(path);
    try {
      await ensureDeniedMarker(directory);
    } finally {
      await directory.close();
    }
  }
  async function removeDeniedMarker(path) {
    const directory = await markerDirectory(path);
    try {
      const marker = `/proc/self/fd/${directory.fd}/${LOCATION_MARKER}`;
      let handle;
      try {
        handle = await open(marker, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      } catch (cause) {
        if (cause?.code === "ENOENT") return;
        if (cause?.code === "ELOOP") throw failure("HOST_LOCATION_REGISTRY_INVALID", cause);
        throw cause;
      }
      try {
        const entry = await handle.stat();
        const matches = item => item.isFile() && item.dev === entry.dev && item.ino === entry.ino &&
          item.size === Buffer.byteLength(markerContents) && item.nlink === 1;
        if (!matches(entry) || await handle.readFile("utf8") !== markerContents ||
            !matches(await lstat(marker))) throw failure("HOST_LOCATION_REGISTRY_INVALID");
      } finally { await handle.close(); }
      await unlink(marker);
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
  const snapshot = () =>
    Object.freeze({
      available,
      revision,
      mutating: slot !== null,
      blocked: retainedDebt !== null || folderDebt !== null,
      registry: Object.freeze({
        version: registry.version,
        locations: Object.freeze(registry.locations.map(clone)),
      }),
      error: loadError,
    });
  const serialized = async (work) => {
    ensureLive();
    if (slot) throw failure("HOST_OPERATION_BUSY");
    // Keep effects fenced through native settlement, even on cancellation
    // after the picker. A failed acknowledgement is retried on refresh.
    slot = Promise.resolve().then(!reconcileFolders ? work : async () => {
      let result, presentation;
      try { result = await work(); }
      finally {
        if (initialized && available) {
          try {
            presentation = await reconcileFolders(registry.locations);
            folderDebt = null;
          } catch (error) { folderDebt = error; throw error; }
        }
      }
      // Never substitute a host display name in policy or persistence.
      return presentation && result?.registry ? Object.freeze({
        ...result, blocked: snapshot().blocked,
        registry: Object.freeze({ ...result.registry, locations: Object.freeze(presentation.map(clone)) }),
      }) : result;
    });
    try {
      return await slot;
    } finally {
      slot = null;
    }
  };
  async function initialize() {
    if (initialized) return snapshot();
    return serialized(async () => {
      if (!initialized) {
        try {
          registry = await loadLocationRegistry(file);
          available = true;
          loadError = null;
        } catch (error) {
          available = false;
          loadError = error?.code ?? "HOST_LOCATION_REGISTRY_UNAVAILABLE";
          throw error;
        }
        initialized = true;
      }
      return snapshot();
    });
  }
  async function refresh({ signal } = {}) {
    await initialize();
    return serialized(async () => {
      signal?.throwIfAborted();
      ensureLive();
      const affected = new Set();
      const reconciled = await reconcileLocationRegistry({
        registry,
        mounts: await readMountSnapshot(),
        controlRoots,
        identities: runtimeIdentities,
        signal,
        assertCurrent: ensureLive,
        deny: (paths) => {
          for (const lease of cancelEffects((_lease, entry) => entry.scope?.paths?.some((path) => paths.some((root) => path === root || path.startsWith(`${root}/`))), failure("HOST_SCOPE_DENIED")))
            affected.add(lease);
        },
      });
      // Reconciliation is a revocation boundary too.  Do not publish its
      // refreshed snapshot while an affected operation has not reported.
      try {
        await joinEffects([...affected]);
      } catch (error) {
        retainedDebt ??= error;
      }
      const changed = JSON.stringify(reconciled.registry) !== JSON.stringify(registry);
      if (changed) {
        registry = await mutateLocationRegistry({
          path: file,
          current: reconciled.registry,
          mutate: async (value) => value,
          signal,
        });
        revision += 1;
      }
      runtimeIdentities = reconciled.identities;
      return snapshot();
    });
  }
  async function mutate(body, { signal } = {}) {
    await initialize();
    return serialized(async () => {
      ensureLive();
      signal?.throwIfAborted();
      if (!body || typeof body !== "object") throw failure("HOST_LOCATION_REGISTRY_INVALID");
      // Optional UI revision is a compare-and-swap precondition, never a new authority.
      if (body.expectedRevision !== undefined && body.expectedRevision !== revision)
        throw failure("HOST_LOCATION_STALE");
      const locations = [...registry.locations];
      if (body.action === "include_path") {
        if (typeof body.path !== "string") throw failure("HOST_LOCATION_INPUT_INVALID");
        const path = normalizeLocationInput(body.path);
        const value = newLocation({ displayPath: path, canonicalPath: path, included: true });
        locations.push(value);
      } else {
        const index = locations.findIndex((row) => row.id === body.id);
        if (index < 0) throw failure("HOST_LOCATION_UNKNOWN");
        const old = locations[index];
        if (body.action === "exclude") {
          // Denial becomes observable before cancellation and persistence.
          locations[index] = Object.freeze({ ...old, included: false, updatedAt: new Date().toISOString() });
          registry = Object.freeze({ version: 1, locations: Object.freeze(locations) });
          const affected = cancelEffects(
            (_lease, entry) => entry.scope?.paths?.some((path) => path === old.canonicalPath || path.startsWith(`${old.canonicalPath}/`)),
            failure("HOST_SCOPE_DENIED"),
          );
          try {
            await joinEffects(affected);
          } catch (error) {
            retainedDebt ??= error;
          }
          const next = Object.freeze({ version: 1, locations: Object.freeze(locations) });
          registry = await mutateLocationRegistry({
            path: file,
            current: next,
            mutate: async (value) => value,
            signal,
          });
          revision += 1;
          await createDeniedMarker(old.canonicalPath ?? old.displayPath);
          return snapshot();
        } else if (body.action === "include") {
          // The old denial remains effective in memory and on disk until the
          // new durable inclusion has committed; it remains marker-enforced
          // until that marker is removed through the held directory handle.
          locations[index] = Object.freeze({ ...old, included: true, updatedAt: new Date().toISOString() });
          const next = Object.freeze({ version: 1, locations: Object.freeze(locations) });
          const persisted = await mutateLocationRegistry({
            path: file,
            current: next,
            mutate: async (value) => value,
            signal,
          });
          await removeDeniedMarker(old.canonicalPath ?? old.displayPath);
          registry = persisted;
          revision += 1;
          return snapshot();
        } else if (body.action === "remove") {
          if (!old.included) throw failure("HOST_LOCATION_REGISTRY_INVALID");
          locations.splice(index, 1);
        } else throw failure("HOST_LOCATION_REGISTRY_INVALID");
      }
      const next = Object.freeze({ version: 1, locations: Object.freeze(locations) });
      registry = await mutateLocationRegistry({
        path: file,
        current: next,
        mutate: async (value) => value,
        signal,
      });
      revision += 1;
      return snapshot();
    });
  }
  // R06-F/H: one canonical admission check shared by picker output and
  // include_path.  The same descriptor-open, canonical realpath, mount
  // identity, marker, control-root and Excluded rules the registry writer
  // already owns; there is no second algorithm.
  async function admitIncluded({ path, signal }) {
    signal?.throwIfAborted();
    const locations = [...registry.locations];
    const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const stat = await directory.stat({ bigint: true });
      const canonical = await realpath(`/proc/self/fd/${directory.fd}`);
      const marker = await lstat(`/proc/self/fd/${directory.fd}/${LOCATION_MARKER}`)
        .then(() => true)
        .catch((cause) => (cause?.code !== "ENOENT" ? Promise.reject(cause) : false));
      const inside = (root, target) => { const part = relative(root, target); return part === "" || (part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part)); };
      const matches = (row) =>
        [row.displayPath, row.canonicalPath].filter(Boolean).some((root) => inside(root, canonical));
      if (locations.some((row) => !row.included && matches(row))) throw failure("HOST_SCOPE_DENIED");
      if (controlRoots.some((root) => inside(resolve(root), canonical))) throw failure("HOST_SCOPE_DENIED");
      if (marker) throw failure("HOST_SCOPE_DENIED");
      // An equivalent existing Included available directory is a no-op: no
      // write, no revision change.
      if (locations.some((row) => row.included && row.status === "available" && ((row.canonicalPath ?? row.displayPath) === canonical || row.displayPath === canonical)))
        return snapshot();
      const value = newLocation({ displayPath: canonical, canonicalPath: canonical, included: true });
      // Seed the observed identity so the next reconciliation compares
      // against this exact admission, never against an empty baseline.
      runtimeIdentities.set(value.id, Object.freeze({ dev: stat.dev, ino: stat.ino, mount: mountIdentity(canonical, await readMountSnapshot()) }));
      const next = Object.freeze({ version: 1, locations: Object.freeze([...locations, value]) });
      registry = await mutateLocationRegistry({ path: file, current: next, mutate: async (item) => item, signal });
      revision += 1;
      return snapshot();
    } finally {
      await directory.close();
    }
  }
  async function pickIncluded({ chooseDirectory, signal, expectedRevision } = {}) {
    await initialize();
    return serialized(async () => {
      ensureLive();
      signal?.throwIfAborted();
      if (typeof chooseDirectory !== "function") throw failure("HOST_LOCATION_INPUT_INVALID");
      // The serialized slot is acquired before the chooser is awaited: the
      // whole pick + canonical checks + publication window is one mutation.
      if (expectedRevision !== undefined && expectedRevision !== revision) throw failure("HOST_LOCATION_STALE");
      const chosen = await chooseDirectory({ signal });
      if (!chosen || chosen.cancelled === true || typeof chosen.path !== "string" || !chosen.path)
        return Object.freeze({ ...snapshot(), cancelled: true });
      signal?.throwIfAborted();
      return admitIncluded({ path: normalizeLocationInput(chosen.path), signal });
    });
  }
  async function includePath({ path, signal, expectedRevision } = {}) {
    await initialize();
    return serialized(async () => {
      ensureLive();
      signal?.throwIfAborted();
      if (expectedRevision !== undefined && expectedRevision !== revision) throw failure("HOST_LOCATION_STALE");
      return admitIncluded({ path: normalizeLocationInput(path), signal });
    });
  }
  function beginRetire() {
    retiring = true;
  }
  async function quiesce() {
    if (slot) await Promise.allSettled([slot]);
    if (retainedDebt || folderDebt) throw retainedDebt ?? folderDebt;
  }
  return Object.freeze({ identity:id=>runtimeIdentities.get(id), initialize, snapshot, refresh, mutate, pickIncluded, includePath, beginRetire, quiesce });
}
