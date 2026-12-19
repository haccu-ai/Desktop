import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rmdir, unlink } from "node:fs/promises";
import { resolve } from "node:path";

const ID = /^[0-9a-f]{32}$/;
const CLAIM = /^[0-9a-f]{32}\.claim$/;
const FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const at = (parent, name) => `/proc/self/fd/${parent.fd}/${name}`;
const invalid = () => { throw Object.assign(new Error("MIRA_REPLAY_EPOCH_INVALID"), { code: "MIRA_REPLAY_EPOCH_INVALID" }); };
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;

// Keep each parent pinned until its child settles. ENOENT is optional only at
// the namespace lookup itself, never during inspection or removal of a child.
async function directory(path, run, missing) {
  let handle;
  try { handle = await open(path, FLAGS); }
  catch (error) {
    if (missing && error.code === "ENOENT") return missing();
    if (error.code === "ENOTDIR" || error.code === "ELOOP") invalid();
    throw error;
  }
  let failure;
  try { return await run(handle); }
  catch (error) { failure = error; throw error; }
  finally {
    try { await handle.close(); }
    catch (error) {
      if (failure) throw new AggregateError([failure, error], "MIRA_REPLAY_EPOCH_INVALID");
      throw error;
    }
  }
}

// Composition supplies the acquired canonical data root. Never reopen a
// descendant through its original spelling, even for a bottom-up rmdir.
function withProjects(dataRoot, create, run) {
  const parts = resolve(dataRoot).split("/").filter(Boolean);
  const descend = async (parent, index) => {
    if (index < parts.length) return directory(at(parent, parts[index]), child => descend(child, index + 1));
    const path = at(parent, "projects-rag");
    if (create) {
      try { await mkdir(path, { mode: 0o700 }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
    }
    return directory(path, run);
  };
  return directory("/", root => descend(root, 0));
}

// Only replay-claims.mjs's fixed-depth layout is disposable. Interrupted
// creation can leave empty directories and short or empty tombstones.
async function walk(parent, name, depth, device, remove) {
  const path = at(parent, name);
  await directory(path, async handle => {
    const held = await handle.stat({ bigint: true });
    if (held.dev !== device) invalid();
    for (const entry of await readdir(at(handle, "."))) {
      if (depth === 2) {
        if (!CLAIM.test(entry)) invalid();
        const file = at(handle, entry);
        const info = await lstat(file, { bigint: true });
        if (!info.isFile() || info.nlink !== 1n || info.dev !== device) invalid();
        if (remove) await unlink(file);
      } else {
        if (depth === 0 ? entry !== "invocations" : !ID.test(entry)) invalid();
        await walk(handle, entry, depth + 1, device, remove);
      }
    }
    if (remove) {
      if (!same(held, await lstat(path, { bigint: true }))) invalid();
      await rmdir(path);
    }
  });
}

// Preflight the entire namespace before launching preparation or removing
// even one claim. A missing namespace never authorizes an alternate path.
async function withReplayTrees(projects, identity, run) {
  if (!same(identity, await projects.stat({ bigint: true }))) invalid();
  const path = at(projects, "scope-epochs");
  return directory(path, async namespace => {
    const held = await namespace.stat({ bigint: true });
    if (held.dev !== identity.dev) invalid();
    const names = (await readdir(at(namespace, "."))).sort();
    for (const name of names) {
      if (!ID.test(name)) invalid();
      await walk(namespace, name, 0, identity.dev, false);
    }
    // Both passes use the same namespace descriptor. Re-open descendants
    // no-follow; never pass a checked pathname to a recursive remover.
    const remove = async name => {
      if (!same(held, await lstat(path, { bigint: true }))) invalid();
      await walk(namespace, name, 0, identity.dev, true);
    };
    const result = await run(names, remove);
    if (!same(held, await lstat(path, { bigint: true }))) invalid();
    return result;
  }, () => run([]));
}

export async function prepareReplayEpoch(dataRoot, prepare) {
  let preparationFailure;
  try {
    return await withProjects(dataRoot, true, async projects => {
      const identity = await projects.stat({ bigint: true });
      return withReplayTrees(projects, identity, async (names, remove) => {
        let launch;
        try { launch = await prepare(); }
        catch (error) { preparationFailure = error; throw error; }
        const epoch = launch.launcherEpoch;
        if (!ID.test(epoch)) invalid();
        for (const name of names) if (name !== epoch) await remove(name);
        return { launch, replay: { epoch, identity } };
      });
    });
  } catch (cause) {
    if (cause === preparationFailure) throw cause;
    const code = "MIRA_MCP_PREPARATION_STALE_REPLAY";
    throw Object.assign(new Error(code, { cause }), { code });
  }
}

export function removeCurrentReplayEpoch(dataRoot, { epoch, identity }) {
  if (!ID.test(epoch)) invalid();
  return withProjects(dataRoot, false, projects =>
    withReplayTrees(projects, identity, async (names, remove) => {
      if (!names.includes(epoch)) return false;
      await remove(epoch);
      return true;
    }));
}
