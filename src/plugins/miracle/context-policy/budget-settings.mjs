import { lstat, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile, syncDirectory } from "../../../lib/atomic-file.mjs";

const unavailable = (code = "CONTEXT_CONFIGURATION_UNAVAILABLE") => {
  const error = new Error(code); error.code = code; return error;
};
const clone = (value) => Object.freeze({ automatic: value.automatic, maximumOutputTokens: value.maximumOutputTokens, compactionHeadroomTokens: value.compactionHeadroomTokens });
const validInteger = (value, minimum = 0) => Number.isSafeInteger(value) && value >= minimum;

export function normalize(value) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).sort().join(",") !== "automatic,compactionHeadroomTokens,maximumOutputTokens" || typeof value.automatic !== "boolean") throw unavailable("CONTEXT_CONFIGURATION_INVALID");
  if (value.automatic) {
    // Old automatic records may contain their then-current derived values.
    // They are normalized in memory, never rewritten merely by reading.
    if (!(value.maximumOutputTokens === null || validInteger(value.maximumOutputTokens)) || !(value.compactionHeadroomTokens === null || validInteger(value.compactionHeadroomTokens))) throw unavailable("CONTEXT_CONFIGURATION_INVALID");
    return clone({ automatic: true, maximumOutputTokens: null, compactionHeadroomTokens: null });
  }
  if (!validInteger(value.maximumOutputTokens, 1) || !validInteger(value.compactionHeadroomTokens, 1)) throw unavailable("CONTEXT_CONFIGURATION_INVALID");
  return clone(value);
}

async function readableRegular(path, fsOps) {
  const stat = await fsOps.lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink()) throw unavailable("CONTEXT_CONFIGURATION_INVALID");
}

export function createBudgetSettings({ dataRoot, atomicReplaceFile: replace = atomicReplaceFile, syncDirectory: sync = syncDirectory, onInvalidatePrepared = () => {}, fsOps = { lstat, readFile, mkdir } } = {}) {
  if (typeof dataRoot !== "string" || !dataRoot || typeof replace !== "function" || typeof sync !== "function" || typeof onInvalidatePrepared !== "function") throw unavailable("CONTEXT_CONFIGURATION_INVALID");
  const path = join(dataRoot, "context-budget.json");
  let state = "unavailable", revision = 0, preferences = null, retiring = false, initialized = null, active = null, failure = null, verifiedBytes = undefined;
  const snapshot = () => Object.freeze({ state, revision, preferences });
  const assertReady = () => { if (retiring) throw unavailable("CONTEXT_CONFIGURATION_UNAVAILABLE"); if (state === "writing") throw unavailable("CONTEXT_CONFIGURATION_BUSY"); if (state !== "ready") throw unavailable(); };
  return Object.freeze({
    initialize() { return initialized ||= (async () => {
      if (retiring) throw unavailable();
      try {
        await readableRegular(path, fsOps);
        const bytes = Buffer.from(await fsOps.readFile(path));
        if (bytes.byteLength > 4096) throw unavailable("CONTEXT_CONFIGURATION_INVALID");
        preferences = normalize(JSON.parse(bytes.toString("utf8")));
        verifiedBytes = bytes; state = "ready"; revision = 0;
      } catch (error) {
        if (error?.code === "ENOENT") { preferences = clone({ automatic: true, maximumOutputTokens: null, compactionHeadroomTokens: null }); verifiedBytes = null; state = "ready"; revision = 0; }
        else { state = "unavailable"; preferences = null; }
      }
      return snapshot();
    })(); },
    snapshot,
    capture() { assertReady(); return Object.freeze({ revision, preferences }); },
    async update(input, signal) {
      assertReady(); signal?.throwIfAborted();
      if (active) throw unavailable("CONTEXT_CONFIGURATION_BUSY");
      const next = normalize(input);
      if (JSON.stringify(next) === JSON.stringify(preferences)) return snapshot();
      const previous = preferences;
      const previousBytes = verifiedBytes;
      let effects;
      state = "writing";
      active = (async () => {
      try {
        let currentBytes;
        try {
          await readableRegular(path, fsOps);
          currentBytes = Buffer.from(await fsOps.readFile(path));
        } catch (error) {
          if (error?.code === "ENOENT") currentBytes = null;
          else throw error;
        }
        if ((previousBytes === null) !== (currentBytes === null) || previousBytes && !previousBytes.equals(currentBytes)) {
          throw unavailable("CONTEXT_CONFIGURATION_STALE");
        }
        await fsOps.mkdir(dataRoot, { recursive: true, mode: 0o700 }); signal?.throwIfAborted();
        const bytes = Buffer.from(`${JSON.stringify(next)}\n`);
        effects = await replace(path, bytes, { signal });
        await readableRegular(path, fsOps);
        const actualBytes = Buffer.from(await fsOps.readFile(path));
        const actual = normalize(JSON.parse(actualBytes.toString("utf8")));
        if (JSON.stringify(actual) !== JSON.stringify(next)) throw unavailable("CONTEXT_CONFIGURATION_DURABILITY_UNCERTAIN");
        preferences = actual; verifiedBytes = actualBytes; revision += 1; state = "ready"; onInvalidatePrepared();
        return snapshot();
      } catch (error) {
        const renamed = effects?.renamed || error?.atomicFileEffects?.renamed;
        if (renamed) { state = "unavailable"; preferences = null; verifiedBytes = undefined; failure ??= error; throw unavailable("CONTEXT_CONFIGURATION_DURABILITY_UNCERTAIN"); }
        // R03-M: a before-rename write failure restores the prior ready
        // preferences/verified bytes/state and rejects with the original
        // error only — it is not a sticky quiesce failure. Renamed
        // (durability-uncertain) results remain unavailable and sticky.
        preferences = previous; verifiedBytes = previousBytes; state = "ready"; throw error;
      }})();
      try { return await active; } finally { active = null; }
    },
    beginRetire() { retiring = true; },
    async quiesce() {
      const settled = await Promise.allSettled(active ? [active] : []);
      const rejected = settled.find(value => value.status === "rejected");
      if (rejected) throw rejected.reason;
      if (failure) throw failure;
    },
  });
}
