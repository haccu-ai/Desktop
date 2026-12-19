import { lstat, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";

const unavailable = code => Object.assign(new Error(code), { code });
export const valid = value => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).sort().join(",") === "enabled,revision,schemaVersion" && value.schemaVersion === 1 &&
  typeof value.enabled === "boolean" && Number.isSafeInteger(value.revision) && value.revision >= 0;

export function createMiracleConfig({ dataRoot, assertIncarnation, retirementSignal, suspendSessions, joinSessions, resumeSessions, fsOps = { lstat, mkdir, readFile }, replace = atomicReplaceFile } = {}) {
  if (typeof dataRoot !== "string" || !dataRoot || typeof assertIncarnation !== "function" ||
    typeof suspendSessions !== "function" || typeof joinSessions !== "function" ||
    typeof resumeSessions !== "function" || typeof replace !== "function") throw unavailable("MIRACLE_CONFIGURATION_INVALID");
  const path = join(dataRoot, "plugins", "miracle", "config.json");
  let value = null, state = "unavailable", retiring = false, initialized, active = null, failure = null, verifiedBytes = undefined;
  const intent = () => Object.freeze({ schemaVersion: 1, revision: value?.revision ?? null, enabled: value?.enabled ?? null, effectiveEnabled: !retiring && state === "ready" && value?.enabled === true, configState: retiring ? "retiring" : state });
  const assertLive = () => { if (retiring || retirementSignal?.aborted) throw unavailable("MIRACLE_CONFIGURATION_UNAVAILABLE"); assertIncarnation(); };
  const load = async () => {
    assertLive();
    try {
      const stat = await fsOps.lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink()) throw unavailable("MIRACLE_CONFIGURATION_INVALID");
      const bytes = Buffer.from(await fsOps.readFile(path));
      if (bytes.byteLength > 4096) throw unavailable("MIRACLE_CONFIGURATION_INVALID");
      const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (!valid(parsed)) throw unavailable("MIRACLE_CONFIGURATION_INVALID");
      value = Object.freeze(parsed); verifiedBytes = bytes; state = "ready";
    } catch (error) {
      if (error?.code === "ENOENT") { value = Object.freeze({ schemaVersion: 1, revision: 0, enabled: true }); verifiedBytes = null; state = "ready"; }
      else { value = null; state = "unavailable"; failure = error; }
    }
    return intent();
  };
  return Object.freeze({
    initialize() { return initialized ||= load(); },
    readIntent: intent,
    async setEnabled({ enabled, expectedRevision }, signal) {
      assertLive(); await (initialized ||= load());
      if (state !== "ready" || !value) throw unavailable("MIRACLE_CONFIGURATION_UNAVAILABLE");
      if (active) throw unavailable("MIRACLE_CONFIGURATION_BUSY");
      if (typeof enabled !== "boolean" || !Number.isSafeInteger(expectedRevision) || expectedRevision !== value.revision) throw unavailable("MIRACLE_CONFIGURATION_STALE");
      if (enabled === value.enabled) return intent();
      if (value.revision === Number.MAX_SAFE_INTEGER) throw unavailable("MIRACLE_CONFIGURATION_EXHAUSTED");
      state = "writing";
      const previous = value;
      const previousBytes = verifiedBytes;
      active = (async () => {
        let effects;
        let joined = false;
        let primary = null;
        try {
          suspendSessions("configuration");
          await joinSessions();
          joined = true;
          const next = Object.freeze({ schemaVersion: 1, revision: previous.revision + 1, enabled });
          const bytes = Buffer.from(`${JSON.stringify(next)}\n`);
          // Compare the last verified file/absence immediately before the
          // mutation.  A drift is never reinterpreted as a fresh default.
          let currentBytes;
          try {
            const current = await fsOps.lstat(path);
            if (!current.isFile() || current.isSymbolicLink()) throw unavailable("MIRACLE_CONFIGURATION_STALE");
            currentBytes = Buffer.from(await fsOps.readFile(path));
          } catch (error) {
            if (error?.code === "ENOENT") currentBytes = null;
            else throw error;
          }
          if ((previousBytes === null) !== (currentBytes === null) || previousBytes && !previousBytes.equals(currentBytes)) {
            throw unavailable("MIRACLE_CONFIGURATION_STALE");
          }
          await fsOps.mkdir(join(dataRoot, "plugins", "miracle"), { recursive: true, mode: 0o700 });
          effects = await replace(path, bytes, { signal });
          const stat = await fsOps.lstat(path);
          const actual = Buffer.from(await fsOps.readFile(path));
          if (!stat.isFile() || stat.isSymbolicLink() || !Buffer.from(actual).equals(bytes)) throw unavailable("MIRACLE_CONFIG_DURABILITY_UNCERTAIN");
          value = next; verifiedBytes = actual; state = "ready";
          return intent();
        } catch (error) {
          const renamed = effects?.renamed || error?.atomicFileEffects?.renamed;
          if (renamed) {
            // Durable uncertainty changes the state decision, not the
            // identity of the original write-side failure.  A later resume
            // failure must retain both actual causes.
            primary = error;
            failure ||= primary;
            value = null; verifiedBytes = undefined; state = "unavailable"; throw primary;
          }
          // A proved-clean failure before durable mutation restores the prior
          // intent.  A failed suspend/join is itself retained owner failure;
          // a stale preimage after a clean join is an ordinary rejected
          // request, not invented cleanup debt.
          primary = error;
          if (!joined) { value = null; verifiedBytes = undefined; state = "unavailable"; failure ||= primary; throw primary; }
          value = previous; verifiedBytes = previousBytes; state = "ready";
          throw primary;
        } finally {
          if (!retiring && joined) {
            try { resumeSessions("configuration"); }
            catch (error) {
              // A failed resume means the runtime join is not proved clean.
              // Retain the committed bytes as evidence, but make the owner
              // unavailable and override any otherwise-successful mutation.
              const combined = primary ? new AggregateError([primary, error], primary.message) : error;
              // Enrich this mutation's retained primary rather than losing
              // its resume cause to the earlier first-failure assignment.
              failure = combined;
              state = "unavailable";
              throw combined;
            }
          }
        }
      })();
      try { return await active; } finally { active = null; }
    },
    retire() { retiring = true; },
    async quiesce() { const result = await Promise.allSettled(active ? [active] : []); const rejected = result.find(value => value.status === "rejected"); if (rejected) throw rejected.reason; if (failure) throw failure; },
  });
}
