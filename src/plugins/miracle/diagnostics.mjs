const outcomes = new Set([
  "snapshot_saved", "disabled", "no_snapshot", "invalid_result", "budget_unavailable",
  "target_stale", "cancelled", "deadline", "persistence_failed", "config_unavailable",
  "context_hook_failed", "native_fallback",
]);
const counters = ["nativeCompactions", "augmentationInvocations", "snapshotsAppended", "injections", "skipped"];
const zero = () => Object.fromEntries(counters.map(key => [key, 0]));
const safe = value => Number.isSafeInteger(value) && value >= 0;
const add = (left, right) => Math.min(Number.MAX_SAFE_INTEGER, left + right);

export function createMiracleDiagnostics({ readIntent, readLiveSnapshots, logger } = {}) {
  if (typeof readIntent !== "function" || typeof readLiveSnapshots !== "function" || typeof logger !== "function") {
    throw new Error("MIRACLE_DIAGNOSTIC_INVALID");
  }
  const retired = zero();
  let lastOutcome = null;
  let merged = new WeakSet();
  const validateTotals = value => {
    if (!value || typeof value !== "object" || Object.keys(value).sort().join(",") !== [...counters].sort().join(",") || counters.some(key => !safe(value[key]))) {
      throw new Error("MIRACLE_DIAGNOSTIC_INVALID");
    }
    return value;
  };
  return Object.freeze({
    recordOutcome({ code, durationMs }) {
      if (!outcomes.has(code) || !Number.isFinite(durationMs) || durationMs < 0) throw new Error("MIRACLE_DIAGNOSTIC_INVALID");
      lastOutcome = Object.freeze({ code, durationMs });
      try { logger(Object.freeze({ event: "MIRACLE_DIAGNOSTIC", code, durationMs })); } catch {}
    },
    mergeRetiredTotals(snapshot) {
      if (!snapshot || typeof snapshot !== "object" || merged.has(snapshot)) return;
      const totals = validateTotals(snapshot.totals);
      for (const key of counters) retired[key] = add(retired[key], totals[key]);
      merged.add(snapshot);
    },
    read() {
      const intent = readIntent();
      const live = readLiveSnapshots();
      if (!intent || !live || !safe(live.activeSessionBindings) || !safe(live.pendingAugmentations)) throw new Error("MIRACLE_DIAGNOSTIC_INVALID");
      const liveTotals = validateTotals(live.totals);
      const totals = Object.freeze(Object.fromEntries(counters.map(key => [key, add(retired[key], liveTotals[key])])));
      return Object.freeze({ schemaVersion: intent.schemaVersion, enabled: intent.enabled, effectiveEnabled: intent.effectiveEnabled, configRevision: intent.revision, configState: intent.configState, activeSessionBindings: live.activeSessionBindings, pendingAugmentations: live.pendingAugmentations, totals, lastOutcome });
    },
  });
}
