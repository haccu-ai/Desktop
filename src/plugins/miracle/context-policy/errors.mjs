// Codes and numeric metadata only: never include prompts or vendor error bodies.
export class ContextPolicyError extends Error {
  constructor(code) { super(code); this.name = "ContextPolicyError"; this.code = code; }
}
export function requireInteger(value, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
  return value;
}
export function requirePreferences(value) {
  if (!value || typeof value.automatic !== "boolean") throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
  requireInteger(value.C, 2); requireInteger(value.H, 1); requireInteger(value.M, 1);
  if (value.H >= value.C || value.M >= value.C) throw new ContextPolicyError("MIRA_CONTEXT_POLICY_INVALID");
  return value;
}
