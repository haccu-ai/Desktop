import { ContextPolicyError, requireInteger } from "./errors.mjs";

// Internal admitted preferences; HTTP/persistence ownership stays outside this helper.
export function normalizePreferences({ C, preferences }) {
  requireInteger(C, 1);
  if (C === 1) throw new ContextPolicyError("MIRA_CONTEXT_OPERATION_UNFIT");
  if (!preferences || typeof preferences.automatic !== "boolean") throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
  let H, M;
  if (preferences.automatic) {
    H = Math.min(C - 1, 4096, Math.max(1024, Math.ceil(.02 * C)));
    M = Math.max(1, C - H);
  } else {
    H = Math.min(C - 1, requireInteger(preferences.compactionHeadroomTokens, 1));
    M = Math.min(C - 1, requireInteger(preferences.maximumOutputTokens, 1));
  }
  return Object.freeze({ C, automatic: preferences.automatic, H, M });
}
