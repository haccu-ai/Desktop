import { constants } from "node:fs";
import { lstat, mkdir, open, readdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { STORE_LIMIT_BYTES, profileError, serializeProfileStore, validateProfileStore } from "./profile-schema.mjs";
export { validateProfileStore } from "./profile-schema.mjs";
const unavailable = () => profileError("PROVIDER_PROFILE_STATE_UNAVAILABLE", 503);
const TEMP_NAME = /^\.profiles\.json\.mira-[0-9a-f]{32}\.tmp$/u;
// Only these kinds are proven by the absence of the named temporary; handle-close and unknown never are.
const TEMP_KINDS = new Set(["temp-inspect", "temp-ownership", "temp-unlink", "directory-sync", "destination-inspect"]);
const settlementChecks = new WeakMap();

function debtFacts(error) {
  const facts = (Array.isArray(error.cleanupFacts) ? error.cleanupFacts : []).map((fact) =>
    fact?.kind === "handle-close" ? Object.freeze({ kind: "handle-close" }) :
    typeof fact?.kind === "string" && typeof fact.temporary === "string" && TEMP_NAME.test(fact.temporary)
      ? Object.freeze({ kind: fact.kind, temporary: fact.temporary }) : Object.freeze({ kind: "unknown" }));
  while (facts.length < error.cleanupErrors.length) facts.push(Object.freeze({ kind: "unknown" }));
  return Object.freeze(facts);
}

// Positive evidence only: each named temporary lstat-ENOENT and the directory durably synced.
// Never lists the directory; any other error, present temporary, or unknown kind keeps the debt.
export async function confirmProfileStoreCleanup(debt, signal) {
  const check = debt && typeof debt === "object" ? settlementChecks.get(debt) : undefined;
  if (!check || check.facts.length === 0) return false;
  const names = new Set();
  for (const fact of check.facts) {
    if (!TEMP_KINDS.has(fact.kind) || !TEMP_NAME.test(fact.temporary)) return false;
    names.add(fact.temporary);
  }
  try {
    for (const name of names) {
      signal?.throwIfAborted();
      try { await check.lstatFile(join(check.directory, name)); return false; }
      catch (error) { if (error?.code !== "ENOENT") return false; }
    }
    signal?.throwIfAborted();
    await check.syncDirectory(check.directory);
    signal?.throwIfAborted();
    return true;
  } catch (error) {
    // If this attempt incurred new handle debt, no future retry can settle it.
    if (error?.cleanupErrors?.length) settlementChecks.delete(debt);
    if (signal?.aborted) throw error;
    return false;
  }
}
const cancel = (signal) => { if (signal?.aborted) throw profileError("PROVIDER_OPERATION_CANCELLED", 409); };
function paths(dataRoot) {
  if (typeof dataRoot !== "string" || !isAbsolute(dataRoot)) throw unavailable();
  const directory = join(dataRoot, "provider-profiles");
  return { directory, canonical: join(directory, "profiles.json") };
}
async function privateDirectory(directory, create) {
  let created = false;
  if (create) {
    try { await mkdir(directory, { mode: 0o700 }); created = true; }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  let stat;
  try { stat = await lstat(directory); }
  catch (error) { if (!create && error.code === "ENOENT") return false; throw error; }
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700) throw unavailable();
  return { created };
}
function requirePrivateFile(stat) {
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600 || stat.size > STORE_LIMIT_BYTES) throw unavailable();
}
async function readPrivateBytes(handle, signal) {
  requirePrivateFile(await handle.stat());
  const chunks = []; let size = 0;
  while (true) {
    cancel(signal);
    const chunk = Buffer.alloc(Math.min(65536, STORE_LIMIT_BYTES + 1 - size));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
    if (!bytesRead) break;
    size += bytesRead;
    if (size > STORE_LIMIT_BYTES) throw unavailable();
    chunks.push(chunk.subarray(0, bytesRead));
  }
  cancel(signal);
  return Buffer.concat(chunks, size);
}

// Keep the atomic writer's byte comparison. Own the profile readback handle
// explicitly: a path-only read can combine read and close errors.
export async function readPrivateProfileBytes(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try { return await readPrivateBytes(handle); }
  finally {
    try { await handle.close(); } catch (close) {
      throw Object.assign(new Error("PROVIDER_PROFILE_READBACK_CLOSE_FAILED"), {
        cleanupErrors: [close], cleanupFacts: [{ kind: "handle-close" }],
      });
    }
  }
}

export async function readProfileStore({ dataRoot, signal }) {
  cancel(signal);
  const { directory, canonical } = paths(dataRoot);
  let handle, result, failure;
  try {
    if (!await privateDirectory(directory, false)) { cancel(signal); return validateProfileStore({ schemaVersion: 1, profiles: [] }); }
    cancel(signal);
    // After a process restart there is no in-memory receipt. An orphan in
    // the writer namespace bars activation; its name never authorizes removal.
    if ((await readdir(directory)).some(name => TEMP_NAME.test(name))) {
      throw profileError("PROVIDER_PROFILE_CLEANUP_REQUIRED", 503);
    }
    cancel(signal);
    try { handle = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if (error.code === "ENOENT") { cancel(signal); return validateProfileStore({ schemaVersion: 1, profiles: [] }); } throw error; }
    const bytes = await readPrivateBytes(handle, signal);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    result = validateProfileStore(JSON.parse(text));
  } catch (error) {
    if (error?.code === "PROVIDER_PROFILE_CLEANUP_REQUIRED") throw error;
    failure = signal?.aborted ? profileError("PROVIDER_OPERATION_CANCELLED", 409) : unavailable();
  } finally {
    if (handle) try { await handle.close(); } catch {
      // Neither another read nor cancellation settles a failed close.
      failure = profileError("PROVIDER_PROFILE_CLEANUP_REQUIRED", 503);
      failure.cleanupRequired = true;
      failure.cleanupDebt = Object.freeze({ scope: "profile-store", operation: "read", count: 1,
        kinds: Object.freeze(["handle-close"]), settled: false });
    }
  }
  if (failure) throw failure;
  cancel(signal);
  return result;
}

function checkCleanup(error, effect, directory, syncDirectory, lstatFile) {
  if (Array.isArray(error.cleanupErrors) && error.cleanupErrors.length > 0) {
    const failure = profileError("PROVIDER_PROFILE_CLEANUP_REQUIRED", 503, effect);
    // Safe operation kinds/count only. Raw errors/temporary paths never leave this helper.
    failure.cleanupRequired = true;
    const facts = debtFacts(error);
    failure.cleanupDebt = Object.freeze({ scope: "profile-store", operation: "atomic-replace", count: error.cleanupErrors.length,
      kinds: Object.freeze([...new Set(facts.map((fact) => fact.kind))].sort()), settled: false });
    settlementChecks.set(failure.cleanupDebt, { directory, facts, syncDirectory, lstatFile });
    throw failure;
  }
}

// Inject the exact existing src/lib/atomic-file.mjs export, never a second writer.
export async function writeProfileStore({ dataRoot, value, signal, atomicReplaceFile, syncDirectory, lstatFile = lstat }) {
  const bytes = serializeProfileStore(value); // Full replacement validation before effects.
  if (typeof atomicReplaceFile !== "function" || typeof syncDirectory !== "function") throw unavailable();
  cancel(signal);
  const { directory, canonical } = paths(dataRoot);
  try {
    await privateDirectory(directory, true);
    // A previous failed attempt may have created this directory without syncing its parent.
    await syncDirectory(dataRoot);
    try {
      const stat = await lstat(canonical);
      if (stat.isSymbolicLink()) throw unavailable();
      requirePrivateFile(stat);
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    cancel(signal);
  } catch (error) {
    checkCleanup(error, "not_renamed", directory, syncDirectory, lstatFile);
    cancel(signal); throw unavailable();
  }
  try {
    const effects = await atomicReplaceFile(canonical, bytes, { signal, fsOps: { readFile: readPrivateProfileBytes } });
    // Successful return is committed, even if cancellation arrived during sync/readback.
    if (effects?.renamed !== true || effects?.directorySynced !== true || effects?.readbackVerified !== true) throw unavailable();
    return Object.freeze({ committed: true, readbackVerified: true });
  } catch (error) {
    const effect = error.atomicFileEffects?.renamed === false ? "not_renamed" : "renamed_unconfirmed";
    checkCleanup(error, effect, directory, syncDirectory, lstatFile);
    if (!error.atomicFileEffects || error.atomicFileEffects.renamed !== false) {
      throw profileError("PROVIDER_PROFILE_DURABILITY_UNCERTAIN", 503, "renamed_unconfirmed");
    }
    throw profileError(signal?.aborted ? "PROVIDER_OPERATION_CANCELLED" : "PROVIDER_OPERATION_FAILED", signal?.aborted ? 409 : 502, "not_renamed");
  }
}
