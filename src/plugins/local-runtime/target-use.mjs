import { createNativeInputCounter } from "./input-count.mjs";
import { assertCandidateCatalogue, assertRouterIdentityOwnership } from "./selection-router.mjs";
import { createHash } from "node:crypto";
import { normalizeExecutionConfig } from "./execution-config.mjs";

const unavailable = () => { throw new Error("MIRA_LOCAL_TARGET_UNAVAILABLE"); };
const targetKey = fileFactDigest => createHash("sha256").update(JSON.stringify({ v: 1, kind: "local", fileFactDigest })).digest("hex");
const legacyNone = () => normalizeExecutionConfig({ v: 1, acceleration: { mechanism: "none", n: null, m: null, minHits: null }, intentReceipt: null, qualification: { evidenceId: null, executionBasisDigest: null, extraHostUpperBytes: 0, extraGpuUpperBytes: [] } });
export function createTargetUse({ capacity, selection, router, assertIncarnation }) {
  if (!capacity || typeof capacity.waitForPrimaryUse !== "function" || !selection || typeof selection.captureTargetUse !== "function" || !router || typeof router.models !== "function" || typeof assertIncarnation !== "function") throw new TypeError("MIRA_TARGET_USE_DEPENDENCY_INVALID");
  return async function withTargetUse(expected, signal, run) {
    if (!expected || Object.keys(expected).sort().join(",") !== "identity" || typeof expected.identity !== "string" || typeof run !== "function") unavailable();
    assertIncarnation(); const lease = await capacity.waitForPrimaryUse(signal); let primary, failure;
    try {
      const capture = selection.captureTargetUse(expected); lease.assertCurrent(); assertIncarnation();
      if (!capture || capture.model?.contextWindow !== capture.candidate?.context) unavailable();
      const assertCurrent = () => { lease.assertCurrent(); assertIncarnation(); capture.assertCurrent(); };
      const rowsPromise = lease.track(router.models({ signal: lease.signal })); const rows = await rowsPromise; assertCurrent();
      assertRouterIdentityOwnership({ candidate: capture.candidate, rows, selection: capture.candidate });
      assertCandidateCatalogue({ rows, candidate: capture.candidate, aliasHandle: capture.aliasHandle, requireLoaded: true });
      const counter = createNativeInputCounter({ router, nativeModelId: capture.candidate.routerId, assertCurrent });
      const countPayload = async (payload, { signal: requestSignal } = {}) => {
        const joined = AbortSignal.any([lease.signal, requestSignal].filter(Boolean));
        return await lease.track(counter(payload, { signal: joined }));
      };
      const complete = async () => {
        assertCurrent();
        const result = await run(Object.freeze({ identity: capture.identity, displayName: capture.displayName, selectionDigest: capture.selectionDigest, generation: capture.generation, model: capture.model, C: capture.candidate.context, targetKey: targetKey(capture.candidate.fileFactDigest), appliedExecution: capture.candidate.execution ?? legacyNone(), signal: lease.signal, assertCurrent, track: lease.track, markCleanupDebt: lease.markCleanupDebt, countPayload }));
        assertCurrent();
        return result;
      };
      primary = lease.track(complete());
      const result = await primary; assertCurrent(); return result;
    } catch (error) { failure = error; throw error; }
    finally {
      try { await lease.releaseAfterSettlement(); }
      catch (cleanup) { if (failure) throw new AggregateError([failure, cleanup], "MIRA_LOCAL_TARGET_USE_CLEANUP_FAILED"); throw cleanup; }
    }
  };
}
