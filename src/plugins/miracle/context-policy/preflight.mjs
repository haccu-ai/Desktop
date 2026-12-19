import { ContextPolicyError, requireInteger } from './errors.mjs';

// Read-only decision. The idle conversation owner performs at most one compact.
export function evaluatePreflight({ C, H, currentUsage, incoming,
  hasCompactableHistory, compactionFit, compactionAttempted = false }) {
  requireInteger(C, 2); requireInteger(H, 1);
  if (H >= C || !currentUsage || typeof currentUsage.historyEmpty !== 'boolean'
    || !incoming || !['local_exact','hosted_estimate'].includes(incoming.kind)
    || typeof hasCompactableHistory !== 'boolean' || typeof compactionFit !== 'boolean'
    || typeof compactionAttempted !== 'boolean') throw new ContextPolicyError('MIRA_CONTEXT_POLICY_INVALID');
  requireInteger(incoming.tokens);
  if (currentUsage.tokens !== null) requireInteger(currentUsage.tokens);
  const currentTokens = currentUsage.tokens === null && currentUsage.historyEmpty ? 0 : currentUsage.tokens;
  const result = (decision, reason = null) => Object.freeze({ decision, reason, currentTokens,
    incomingTokens: incoming.tokens, measureKind: incoming.kind, compactionAttempted,
    finalGateRequired: decision === 'proceed' || decision === 'final_gate_required' });
  if (currentTokens === null) return result('final_gate_required', 'CURRENT_USAGE_UNKNOWN');
  // Subtraction avoids an overflowing sum for otherwise valid safe-integer inputs.
  if (incoming.tokens < C - H - currentTokens) return result('proceed');
  if (!hasCompactableHistory || !compactionFit || compactionAttempted) {
    return result('unfit', !hasCompactableHistory ? 'NO_COMPACTABLE_HISTORY'
      : !compactionFit ? 'MIRA_COMPACTION_POLICY_UNFIT' : 'UNFIT_AFTER_COMPACTION');
  }
  return result('compact_once');
}
