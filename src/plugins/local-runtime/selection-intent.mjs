import { createHash } from "node:crypto";
import { executionConfigDigest, normalizeExecutionConfig } from "./execution-config.mjs";

export const targetKeyFor = fileFactDigest => createHash("sha256").update(JSON.stringify({ v: 1, kind: "local", fileFactDigest })).digest("hex");
export const targetOnlyExecution = receipt => normalizeExecutionConfig({ v: 1, acceleration: { mechanism: "none", n: null, m: null, minHits: null }, intentReceipt: receipt, qualification: { evidenceId: null, executionBasisDigest: null, extraHostUpperBytes: 0, extraGpuUpperBytes: [] } });
export const sameReceipt = (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
export const executionForIntent = intent => {
  if (!intent) return targetOnlyExecution(null);
  const receipt = Object.freeze({ owner: "mirage", targetKey: intent.targetKey, revision: intent.revision, configDigest: executionConfigDigest({ v: 1, acceleration: { mechanism: "none", n: null, m: null, minHits: null } }) });
  // An unsupported desired enable remains a truthful target-only committed
  // execution.  The preference is retained for later qualified reconciliation.
  return targetOnlyExecution(receipt);
};
