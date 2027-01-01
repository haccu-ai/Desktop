// Historical data, never instructions, a tool result, or a native Pi checkpoint.
// Invalid/oversized records must not prevent transcript-only continuation.
export function portableSummary(value) {
  if (typeof value !== "string" || value.length > 65536 || value.includes("\0") ||
      Buffer.byteLength(value) > 65536 || !value.trim()) return;
  return value;
}
