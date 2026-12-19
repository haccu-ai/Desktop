// R22 U1 — one Pi-backed committed reasoning-preference owner.
// Pi SettingsManager is the sole durable preference mechanic (R6 §2.1). This
// owner keeps one process-memory committed projection and one serialized
// mutation/migration queue; every write — clean or errored — reconciles
// through a fresh Pi manager and an exact complete-global pre/post
// comparison (R6 §2.3-4). No second durable store, no changed-key-only
// reconciliation, no automatic malformed-state repair.
import { join } from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { isReasoningLevel } from "./reasoning.mjs";

const fail = (code, status) => Object.assign(new Error(code), { code, status });
const UNAVAILABLE = () => fail("MIRA_REASONING_UNAVAILABLE", 409);
const INVALID = () => fail("MIRA_REASONING_INVALID", 400);
const RETIRED = () => fail("MIRA_REASONING_RETIRED", 503);
const NOCHANGE = () => fail("MIRA_REASONING_WRITE_NOCHANGE", 503);
const UNCERTAIN = () => fail("MIRA_REASONING_WRITE_UNCERTAIN", 503);


const isTarget = (provider, modelId) => typeof provider === "string" && !!provider
  && typeof modelId === "string" && !!modelId;
const modelKey = (provider, modelId) => `${provider}/${modelId}`;

// Canonical deep equality over complete global settings snapshots.
const canonical = (value) => JSON.stringify(value, (_, entries) => (
  entries && typeof entries === "object" && !Array.isArray(entries)
    ? Object.keys(entries).sort().reduce((ordered, key) => { ordered[key] = entries[key]; return ordered; }, {})
    : entries
));
const sameGlobal = (a, b) => canonical(a) === canonical(b);

// Complete raw modelThinkingLevels shape validation (RP01-RP03): absent is a
// valid empty map; anything non-object/array or carrying an unknown token is
// malformed vendor state this owner never adopts or repairs.
const validateThinkingMap = (value) => {
  if (value === undefined) return Object.freeze({ ok: true, map: {} });
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false };
  const map = {};
  for (const [key, level] of Object.entries(value)) {
    if (typeof key !== "string" || !key || !isReasoningLevel(level)) return { ok: false };
    map[key] = level;
  }
  return Object.freeze({ ok: true, map: Object.freeze(map) });
};

// A backup may carry MIRA's per-model preferences and the earlier Pi default,
// but must not enable unrelated Pi settings on the receiving machine.
export function isReasoningBackup(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(key => key === "defaultThinkingLevel" || key === "modelThinkingLevels") &&
    (value.defaultThinkingLevel === undefined || isReasoningLevel(value.defaultThinkingLevel)) &&
    validateThinkingMap(value.modelThinkingLevels).ok;
}

export function createReasoningPreferences({ repoRoot, dataRoot }) {
  if (!isTarget(repoRoot, dataRoot)) throw INVALID();
  const agentDir = join(dataRoot, "pi");
  const createManager = () => SettingsManager.create(repoRoot, agentDir, { projectTrusted: false });
  const globalErrors = (manager) => manager.drainErrors().filter((error) => error.scope === "global");

  let status = "uninitialized"; // uninitialized -> ready|unavailable -> retired
  let manager = null;           // current Pi handle (swapped on every reconciliation)
  let snapshot = null;          // exact committed global settings of that handle
  let committed = null;         // committed product projection (validated map or null)
  let retired = false;
  let failures = [];
  let queue = Promise.resolve();
  let initialized = null;

  // Fence at enqueue (retired); tasks run on queue state only so queued
  // mutations settle/fail honestly on their own merits (RP24).
  const requireQueueReady = () => {
    if (status !== "ready") throw UNAVAILABLE();
  };
  const freshReadback = () => {
    const fresh = createManager();
    if (globalErrors(fresh).length) {
      status = "unavailable"; manager = null; snapshot = null; committed = null;
      throw UNCERTAIN();
    }
    return fresh;
  };

  // One reconciliation seam: exact pre-global snapshot -> Pi mutation ->
  // flush/drain -> fresh manager -> exact post/exact pre/third-state law.
  const reconcile = async (mutate, expected) => {
    const pre = snapshot;
    try { mutate(manager); } catch { /* in-memory mutation failed; readback decides */ }
    await manager.flush();
    manager.drainErrors(); // prior-handle write debt is observed, not the oracle
    const fresh = freshReadback();
    const post = fresh.getGlobalSettings();
    manager = fresh;
    if (sameGlobal(post, expected)) {
      snapshot = post;
      committed = validateThinkingMap(post.modelThinkingLevels).map;
      return;
    }
    if (sameGlobal(post, pre)) {
      snapshot = post; // no durable mutation; old committed projection remains
      throw NOCHANGE();
    }
    status = "unavailable"; manager = null; snapshot = null; committed = null;
    throw UNCERTAIN();
  };

  const enqueue = (task) => {
    if (retired) return Promise.reject(RETIRED());
    const run = queue.then(task);
    queue = run.then(undefined, (error) => { failures.push(error); });
    return run;
  };

  const set = ({ provider, modelId, level }) => enqueue(async () => {
    requireQueueReady();
    if (!isTarget(provider, modelId) || !isReasoningLevel(level)) throw INVALID();
    const key = modelKey(provider, modelId);
    if (Object.hasOwn(committed, key) && committed[key] === level) {
      return Object.freeze({ ok: true, changed: false });
    }
    const expected = { ...snapshot, modelThinkingLevels: { ...(snapshot.modelThinkingLevels ?? {}), [key]: level } };
    await reconcile((handle) => handle.setModelThinkingLevel(provider, modelId, level), expected);
    return Object.freeze({ ok: true, changed: true });
  });

  const remove = ({ provider, modelId }) => enqueue(async () => {
    requireQueueReady();
    if (!isTarget(provider, modelId)) throw INVALID();
    const key = modelKey(provider, modelId);
    if (!Object.hasOwn(committed, key)) return Object.freeze({ ok: true, changed: false });
    const map = { ...committed };
    delete map[key];
    const expected = { ...snapshot };
    if (Object.keys(map).length) expected.modelThinkingLevels = map;
    else delete expected.modelThinkingLevels;
    await reconcile((handle) => handle.removeModelThinkingLevel(provider, modelId), expected);
    return Object.freeze({ ok: true, changed: true });
  });

  // One serialized migration queue lane: entries never overwrite a committed
  // Pi value (canonical/superseded); absent entries are adopted in order and a
  // failed entry ends the response while committed entries stay canonical.
  const migrate = (entries) => enqueue(async () => {
    requireQueueReady();
    if (!Array.isArray(entries) || !entries.length) throw INVALID();
    const dispositions = [];
    for (const entry of entries) {
      const { provider, modelId, level } = entry ?? {};
      if (!isTarget(provider, modelId) || !isReasoningLevel(level)) throw INVALID();
      const key = modelKey(provider, modelId);
      if (Object.hasOwn(committed, key)) {
        dispositions.push(Object.freeze({ provider, modelId, level,
          disposition: committed[key] === level ? "canonical" : "superseded" }));
        continue;
      }
      const expected = { ...snapshot, modelThinkingLevels: { ...(snapshot.modelThinkingLevels ?? {}), [key]: level } };
      await reconcile((handle) => handle.setModelThinkingLevel(provider, modelId, level), expected);
      dispositions.push(Object.freeze({ provider, modelId, level, disposition: "adopted" }));
    }
    return Object.freeze({ status: "ok", dispositions: Object.freeze(dispositions) });
  });

  return Object.freeze({
    initialize: () => initialized ||= (async () => {
      const fresh = createManager();
      if (globalErrors(fresh).length) { status = "unavailable"; return; } // RP04: no repair
      const validated = validateThinkingMap(fresh.getGlobalSettings().modelThinkingLevels);
      if (!validated.ok) { status = "unavailable"; return; } // RP03: file untouched
      manager = fresh; snapshot = fresh.getGlobalSettings(); committed = validated.map;
      status = "ready";
    })(),
    committedLevels: () => (status === "ready" && committed) ? Object.freeze({ ...committed }) : null,
    levelFor: (provider, modelId) => {
      if (status !== "ready" || !committed) return null;
      if (!isTarget(provider, modelId)) throw INVALID();
      return committed[modelKey(provider, modelId)] ?? null;
    },
    set, remove, migrate,
    retire: () => { retired = true; },
    quiesce: async () => {
      if (!retired) retired = true;
      await queue; // queued mutations settle/fail honestly
      const pending = failures;
      failures = [];
      manager = null; snapshot = null; committed = null; status = "retired";
      if (pending.length) throw new AggregateError(pending, "MIRA_REASONING_QUIESCE_CLEANUP_REQUIRED");
    },
  });
}
