import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { lstat, realpath, stat } from "node:fs/promises";
import {
  LOCATION_MARKER,
  failure,
  normalizeLocationInput,
  parseLocationRegistry,
} from "./location-registry.mjs";
import { mountIdentity } from "./location-mounts.mjs";

const deny = (code = "HOST_SCOPE_DENIED") => Object.assign(new Error(code), { code, status: 403 });
const inside = (value, root) => {
  const part = relative(root, value);
  return part === "" || (part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part));
};
const input = (value) => {
  try {
    return normalizeLocationInput(value);
  } catch {
    throw deny("HOST_INPUT_INVALID");
  }
};

export function createCurrentPolicy({ registry, mounts, controlRoots = [], mode = "chat" } = {}) {
  if (
    !["chat", "ask", "full"].includes(mode) ||
    !Array.isArray(mounts) ||
    !Array.isArray(controlRoots)
  )
    throw deny("HOST_STATE_UNAVAILABLE");
  const records = parseLocationRegistry(registry).locations,
    controls = controlRoots.map((root) => resolve(root));
  return Object.freeze({
    registry: records,
    mounts,
    controlRoots: Object.freeze(controls),
    mode,
    scopeForPath(path) {
      return scopeForPath(this, path);
    },
  });
}
export function scopeForPath(policy, path) {
  if (!policy || typeof path !== "string" || path.includes("\0")) throw deny("HOST_INPUT_INVALID");
  const target = resolve(path),
    identity = mountIdentity(target, policy.mounts);
  if (policy.controlRoots.some((root) => inside(target, root)))
    return Object.freeze({ state: "control", record: null, identity });
  const matches = (row) =>
    [row.displayPath, row.canonicalPath].filter(Boolean).some((root) => inside(target, root));
  const excluded = policy.registry.filter((row) => !row.included && matches(row));
  if (excluded.length)
    return Object.freeze({
      state: "excluded",
      record: excluded.sort((a, b) => b.displayPath.length - a.displayPath.length)[0],
      identity,
    });
  if (policy.fileScope) {
    return policy.fileScope(target, identity)
      ? Object.freeze({state:"included",record:null,identity})
      : Object.freeze({state:"excluded",record:null,identity});
  }
  const included = policy.registry.filter(
    (row) => row.included && row.status === "available" && matches(row),
  );
  return Object.freeze(
    included.length
      ? {
          state: "included",
          record: included.sort((a, b) => b.displayPath.length - a.displayPath.length)[0],
          identity,
        }
      : { state: "outside", record: null, identity },
  );
}
// R06-G (H-R9): the presentation-only lexical decision.  It reuses the
// retained pure normalization and the excluded-first/included-second ancestor
// decision of scopeForPath, but performs no lstat/realpath/mount/marker/
// descriptor work: a decision grants nothing; the actual effect paths
// revalidate independently.
export function lexicalLocationRequest(registry, value, { file = false } = {}) {
  if (!registry || !Array.isArray(registry.locations)) throw failure("HOST_STATE_UNAVAILABLE");
  const target = normalizeLocationInput(value);
  // A file request proposes its normalized parent.  Refuse a root-only file
  // and a parent that the include path's own trim would re-normalize.
  const path = file ? dirname(target) : target;
  const input = process.env.MIRA_WINDOWS_USER_HOME ? value.trim().replaceAll("\\", "/") : value.trim();
  if (
    file &&
    (input === "~" || input === "." || input.endsWith("/") || input.endsWith("/.") ||
      path === target ||
      path !== path.trim() ||
      (process.env.MIRA_WINDOWS_USER_HOME && /^\/mnt\/[a-z]$/.test(target)))
  )
    throw failure("HOST_LOCATION_INPUT_INVALID");
  const matches = (row) =>
    [row.displayPath, row.canonicalPath].filter(Boolean).some((root) => inside(target, root));
  if (registry.locations.some((row) => !row.included && matches(row)))
    return Object.freeze({ path, decision: "excluded" });
  if (registry.locations.some((row) => row.included && row.status === "available" && matches(row)))
    return Object.freeze({ path, decision: "included" });
  return Object.freeze({ path, decision: "unknown" });
}
export async function markerAncestor(policy, path) {
  const scope = scopeForPath(policy, path);
  if (scope.state !== "included") return null;
  let cursor = resolve(path),
    root = scope.record ? resolve(scope.record.canonicalPath ?? scope.record.displayPath) : "/";
  for (;;) {
    try {
      await lstat(join(cursor, LOCATION_MARKER));
      return cursor;
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw deny("HOST_STATE_UNAVAILABLE");
    }
    if (cursor === root) break;
    cursor = dirname(cursor);
  }
  return null;
}
export async function resolveExistingTarget(policy, value) {
  const displayPath = input(value);
  if (policy.fileScope && (scopeForPath(policy, displayPath).state !== "included" || await markerAncestor(policy, displayPath))) throw deny();
  const canonicalPath = await realpath(displayPath).catch(() => {
      throw deny();
    }),
    info = await lstat(canonicalPath, { bigint: true });
  const scope = scopeForPath(policy, canonicalPath);
  if (scope.state === "outside") throw Object.assign(deny(), { reason: "not-included" });
  if (scope.state !== "included" || (await markerAncestor(policy, canonicalPath))) throw deny();
  return Object.freeze({ displayPath, canonicalPath, stat: info, scope });
}
export async function resolveWriteTarget(policy, value) {
  const target = input(value);
  if (policy.fileScope && (scopeForPath(policy, target).state !== "included" || await markerAncestor(policy, target))) throw deny();
  const name = target.slice(target.lastIndexOf("/") + 1);
  if (!name || name.includes(sep)) throw deny("HOST_INPUT_INVALID");

  // A write may create descendants of an admitted location, but never gains
  // authority by doing so.  Find one real, approved ancestor first; every
  // missing component is subsequently created by confined-io through its
  // already-open parent descriptor.
  let cursor = dirname(target);
  const missing = [];
  for (;;) {
    try {
      await realpath(cursor);
      break;
    } catch (cause) {
      if (cause?.code !== "ENOENT") throw deny();
      const next = dirname(cursor);
      if (next === cursor) throw deny();
      missing.unshift(cursor.slice(next.length + 1));
      cursor = next;
    }
  }
  const parent = await resolveExistingTarget(policy, cursor);
  const targetPath = join(parent.canonicalPath, ...missing, name);
  const scope = scopeForPath(policy, targetPath);
  if (scope.state !== "included" || (await markerAncestor(policy, targetPath))) throw deny();
  return Object.freeze({ ...parent, name, targetPath, missingParents: Object.freeze(missing) });
}
