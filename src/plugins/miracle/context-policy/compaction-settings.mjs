import { requireInteger, requirePreferences } from "./errors.mjs";

// Qc is resolved for the actual stock native summary, not the ordinary user turn.
export function computeCompactionSettings({ preferences, Qc, modelMaxTokens, pressure = false }) {
  const { C, H, M, automatic } = requirePreferences(preferences);
  requireInteger(Qc, 1); requireInteger(modelMaxTokens, 1);
  // Saturate before doubling so even admitted safe-integer extremes stay exact.
  const twiceQ = Qc > Math.floor((C - 1) / 2) ? C - 1 : 2 * Qc;
  const S = automatic ? Math.min(C - 1, Math.max(H, twiceQ)) : H;
  const normalK = Math.min(20000, Math.max(1, Math.floor((C - S) / 2)));
  const K = pressure ? Math.min(normalK, H) : normalK;
  const fixedOutputCeiling = Math.min(M, modelMaxTokens);
  const reserveFits = Qc <= Math.floor(S / 2);
  const compactionFit = reserveFits && fixedOutputCeiling >= Qc;
  return Object.freeze({
    S, K, Qc, compactionFit,
    reason: compactionFit ? null : "MIRA_COMPACTION_POLICY_UNFIT",
    overrides: Object.freeze({
      compaction: Object.freeze({ enabled: true, reserveTokens: S, keepRecentTokens: K }),
      branchSummary: Object.freeze({ reserveTokens: S }),
    }),
  });
}
