import { assertPlannedProjector } from "./projector-fit.mjs";
import { findModelProjector } from "./model-companion.mjs";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join } from "node:path";
import { assertCycleAModelFactsCurrent } from "./model-facts.mjs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const identity = (entry) => Object.freeze({ dev: entry.dev, ino: entry.ino });
const sameIdentity = (entry, expected) => expected && entry.dev === expected.dev && entry.ino === expected.ino;
const ambiguous = () => { throw new Error("LOCAL_MODEL_ALIASES_AMBIGUOUS"); };
const drift = () => { throw new Error("PHASE3_CYCLE_A_FILE_DRIFT"); };
const leafNames = (count) => count === 1 ? ["model.gguf"] : Array.from({ length: count }, (_, i) => `model-${String(i + 1).padStart(5, "0")}-of-${String(count).padStart(5, "0")}.gguf`);

export function createModelPathAliases({ uid, directoryIdentityDigest, vendorProjector, fsOps = fs } = {}) {
  if (!Number.isSafeInteger(uid) || uid < 0 || !/^[0-9a-f]{64}$/.test(directoryIdentityDigest)) ambiguous();
  const rootName = `mira-model-aliases-${uid}-${directoryIdentityDigest}`;
  const root = join("/tmp", rootName);
  const marker = join(root, "owner.json"), markerBytes = Buffer.from(`${JSON.stringify({ v: 1, uid, directoryIdentityDigest })}\n`);
  const records = new Map(), handles = new WeakMap(), pending = new Set();
  let rootIdentity, markerIdentity, initialized = false, initialization, retired = false, disposal;

  const directory = (entry) => { if (!entry.isDirectory() || entry.isSymbolicLink() || entry.uid !== uid || (entry.mode & 0o7777) !== 0o700) ambiguous(); return entry; };
  async function missing(path) { try { await fsOps.lstat(path); return false; } catch (error) { if (error.code === "ENOENT") return true; throw error; } }
  async function checkedRoot() {
    const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
    const temp = await fsOps.open("/tmp", flags);
    let pinned;
    try {
      pinned = await fsOps.open(`/proc/self/fd/${temp.fd}/${rootName}`, flags);
      if (!sameIdentity(directory(await pinned.stat()), rootIdentity)) ambiguous();
      const handle = await fsOps.open(`/proc/self/fd/${pinned.fd}/owner.json`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const owner = await handle.stat();
        if (!owner.isFile() || owner.uid !== uid || (owner.mode & 0o7777) !== 0o600 || !sameIdentity(owner, markerIdentity) ||
            !(await handle.readFile()).equals(markerBytes)) ambiguous();
      } finally { await handle.close(); }
    } finally { try { await pinned?.close(); } finally { await temp.close(); } }
  }
  function operation(work) {
    if (retired || !initialized) return Promise.reject(new Error("LOCAL_MODEL_ALIASES_UNAVAILABLE"));
    const promise = Promise.resolve().then(work); pending.add(promise);
    promise.then(() => pending.delete(promise), () => pending.delete(promise)); return promise;
  }
  async function checkedDirectory(record) {
    await checkedRoot();
    if (!sameIdentity(directory(await fsOps.lstat(record.directory)), record.directoryIdentity)) ambiguous();
  }
  async function checkedLink(member, follow = false) {
    const entry = await fsOps.lstat(member.path);
    if (!entry.isSymbolicLink() || entry.uid !== uid || !sameIdentity(entry, member)) ambiguous();
    if (await fsOps.readlink(member.path) !== member.target.path) drift();
    if (follow) {
      const target = await fsOps.stat(member.path);
      if (!target.isFile() || !sameIdentity(target, member.target) || target.size !== member.target.size || target.mtimeMs !== member.target.mtimeMs) drift();
    }
  }
  async function preflight(record, follow = false) {
    if (record.removed) { if (!(await missing(record.directory))) ambiguous(); return; }
    await checkedDirectory(record);
    const expected = record.members.filter((member) => !member.removed);
    const names = await fsOps.readdir(record.directory);
    if (names.length !== expected.length || expected.some((member) => !names.includes(member.name))) ambiguous();
    for (const member of expected) await checkedLink(member, follow);
  }
  async function removeRecord(record) {
    await preflight(record);
    if (record.removed) { records.delete(record.directory); return; }
    for (const member of record.members.filter((item) => !item.removed)) {
      await checkedDirectory(record); await checkedLink(member);
      try { await fsOps.unlink(member.path); member.removed = true; }
      catch (error) { if (await missing(member.path)) member.removed = true; throw error; }
    }
    await checkedDirectory(record);
    if ((await fsOps.readdir(record.directory)).length) ambiguous();
    try { await fsOps.rmdir(record.directory); record.removed = true; }
    catch (error) { if (await missing(record.directory)) record.removed = true; throw error; }
    if (!(await missing(record.directory))) ambiguous();
    records.delete(record.directory);
  }
  async function inspectStale(name) {
    if (!uuid.test(name)) ambiguous();
    const path = join(root, name), entry = directory(await fsOps.lstat(path));
    const entries = await fsOps.readdir(path);
    const names = entries.filter(name => name !== "mmproj.gguf").sort();
    if (names.length > 1024) ambiguous();
    if (names.length && names[0] !== "model.gguf") {
      let total;
      for (const name of names) {
        const part = /^model-([0-9]{5})-of-([0-9]{5})\.gguf$/.exec(name);
        if (!part || +part[2] < 2 || +part[2] > 1024 || +part[1] < 1 || +part[1] > +part[2] || (total !== undefined && total !== +part[2])) ambiguous();
        total = +part[2];
      }
    } else if (names.length > 1) ambiguous();
    const record = { directory: path, directoryIdentity: identity(entry), members: [], removed: false };
    for (const name of entries) {
      const leaf = join(path, name), stat = await fsOps.lstat(leaf);
      if (!stat.isSymbolicLink() || stat.uid !== uid) ambiguous();
      const target = await fsOps.readlink(leaf); if (!isAbsolute(target) || target.includes("\0")) ambiguous();
      record.members.push({ name, path: leaf, ...identity(stat), target: { path: target }, removed: false });
    }
    return record;
  }
  async function initializeRoot() {
    const temp = await fsOps.lstat("/tmp"); if (!temp.isDirectory() || temp.isSymbolicLink()) ambiguous();
    try { await fsOps.mkdir(root, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") throw error; }
    rootIdentity = identity(directory(await fsOps.lstat(root)));
    if (await missing(marker)) {
      if ((await fsOps.readdir(root)).length) ambiguous();
      let handle;
      try {
        handle = await fsOps.open(marker, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        await handle.writeFile(markerBytes); await handle.sync();
      } finally { await handle?.close(); }
    }
    const owner = await fsOps.lstat(marker);
    if (!owner.isFile() || owner.isSymbolicLink() || owner.uid !== uid || (owner.mode & 0o7777) !== 0o600) ambiguous();
    markerIdentity = identity(owner); await checkedRoot();
    const names = await fsOps.readdir(root), stale = [];
    // No removal starts until every child in the whole root has passed.
    for (const name of names) if (name !== "owner.json") stale.push(await inspectStale(name));
    await checkedRoot();
    for (const record of stale) { await preflight(record); records.set(record.directory, record); }
    for (const record of stale) await removeRecord(record);
    initialized = true;
  }
  const resolveProjector = async (facts, signal) => {
    signal?.throwIfAborted();
    const path = await vendorProjector?.(facts.canonicalFile, signal);
    signal?.throwIfAborted();
    const result = await findModelProjector(facts, fsOps, path);
    signal?.throwIfAborted();
    return result;
  };
  async function prepareSet({ transactionId, facts, expectedProjector, signal }) {
    // A text-only qualification deliberately omits even a present but rejected file.
    const projector = expectedProjector === null ? null : await resolveProjector(facts, signal);
    assertPlannedProjector(expectedProjector, projector);
    if (!uuid.test(transactionId) || !facts || !Array.isArray(facts.members) || facts.members.length < 1 || facts.members.length > 1024 || facts.canonicalFile !== facts.members[0]?.path) ambiguous();
    for (const member of facts.members) if (!isAbsolute(member.path) || member.path.includes("\0")) ambiguous();
    await checkedRoot();
    const path = join(root, transactionId);
    const record = { directory: path, directoryIdentity: undefined, members: [], removed: false };
    if (!(await missing(path))) ambiguous();
    // A failed filesystem promise can follow a completed effect. Keep the
    // attempted allocation reachable until absence or its identity is known.
    records.set(path, record);
    try { await fsOps.mkdir(path, { mode: 0o700 }); }
    catch (error) {
      if (await missing(path)) records.delete(path);
      else if (error.code !== "EEXIST") {
        try { record.directoryIdentity = identity(directory(await fsOps.lstat(path))); } catch {}
      }
      throw error;
    }
    try { record.directoryIdentity = identity(directory(await fsOps.lstat(path))); }
    catch (error) {
      try { record.directoryIdentity = identity(directory(await fsOps.lstat(path))); } catch {}
      throw error;
    }
    const names = leafNames(facts.members.length);
    const targets = [...facts.members];
    if (projector) { names.push("mmproj.gguf"); targets.push(projector); }
    for (let i = 0; i < names.length; i++) {
      await checkedDirectory(record);
      const leaf = join(path, names[i]), target = Object.freeze({ ...targets[i] });
      const member = { name: names[i], path: leaf, target, removed: false };
      record.members.push(member);
      try { await fsOps.symlink(target.path, leaf); }
      catch (error) {
        if (await missing(leaf)) member.removed = true;
        else if (error.code !== "EEXIST") {
          try {
            const entry = await fsOps.lstat(leaf);
            if (entry.isSymbolicLink() && entry.uid === uid && await fsOps.readlink(leaf) === target.path) Object.assign(member, identity(entry));
          } catch {}
        }
        throw error;
      }
      try { Object.assign(member, identity(await fsOps.lstat(leaf))); }
      catch (error) {
        try { Object.assign(member, identity(await fsOps.lstat(leaf))); } catch {}
        throw error;
      }
      await checkedLink(member, true);
    }
    await preflight(record, true); await assertCycleAModelFactsCurrent(facts);
    const members = Object.freeze(record.members.map(({ path, dev, ino, target }) => Object.freeze({ path, dev, ino, target })));
    const handle = Object.freeze({ directory: path, directoryIdentity: record.directoryIdentity, modelPath: join(path, names[0]), ...(projector && { projectorPath: join(path, "mmproj.gguf") }), members });
    handles.set(handle, record); return handle;
  }
  function owned(handle) { const record = handles.get(handle); if (!record || !records.has(record.directory)) ambiguous(); return record; }
  return {
    initialize() {
      if (retired) return Promise.reject(new Error("LOCAL_MODEL_ALIASES_UNAVAILABLE"));
      initialization ??= initializeRoot(); return initialization;
    },
    resolveProjector,
    prepare(input) { return operation(() => prepareSet(input)); },
    validate(handle, facts) { return operation(async () => {
      const record = owned(handle); await preflight(record, true);
      if (!facts || facts.canonicalFile !== record.members[0]?.target.path || facts.members?.length !== record.members.length - (handle.projectorPath ? 1 : 0)) drift();
      for (let i = 0; i < facts.members.length; i++) {
        const target = record.members[i].target, current = facts.members[i];
        if (target.path !== current.path || !sameIdentity(current, target) || target.size !== current.size || target.mtimeMs !== current.mtimeMs) drift();
      }
      await assertCycleAModelFactsCurrent(facts); return handle;
    }); },
    remove(handle) { return operation(() => removeRecord(owned(handle))); },
    dispose() {
      retired = true;
      disposal ??= (async () => {
        if (initialization) await initialization;
        await Promise.allSettled([...pending]);
        if (!initialized) return;
        const remaining = [...records.values()];
        for (const record of remaining) await preflight(record);
        for (const record of remaining) await removeRecord(record);
        await checkedRoot();
        if (JSON.stringify((await fsOps.readdir(root)).sort()) !== JSON.stringify(["owner.json"])) ambiguous();
      })();
      return disposal;
    },
  };
}
