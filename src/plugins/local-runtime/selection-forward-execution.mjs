import { readOwnedExecutionHardware } from "./context-environment.mjs";
import { executionBasis, resolveFinalSelectionExecution } from "./selection-execution.mjs";
import { fileFactDigest } from "./selection-state.mjs";

const fail = (code) => { throw new Error(code); };

// The preference was captured at the irreversible boundary, but the
// executable basis is not knowable until the final vendor fit exists.
// Re-read neither desired state nor a qualification file here: the
// one bound resolver owns that immutable record set.
export async function resolveForwardExecution({ operation, fitted, artifacts, payloadPid, resolveQualification, check }) {
  const pid = typeof payloadPid === "function" ? payloadPid() : payloadPid;
  const current = () => {
    check(operation);
    if ((typeof payloadPid === "function" ? payloadPid() : payloadPid) !== pid) {
      fail("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
    }
  };
  let basis = null;
  try {
    const { hardwareDigest } = await readOwnedExecutionHardware({
      payloadPid: pid,
      signal: operation.controller.signal,
      assertCurrent: current,
    });
    current();
    basis = executionBasis({
      fileFactDigest: fileFactDigest(operation.facts),
      artifactId: artifacts.llama.artifactId,
      piArtifactId: artifacts.pi.artifactId,
      profile: operation.profile,
      context: fitted.context,
      fitArgs: fitted.fitArgs,
      devices: operation.lease.selectedDeviceIds,
      hardwareDigest,
    });
  } catch (error) {
    // The current H observation is an optional qualification input.  A
    // genuine operation cancellation/retirement still wins; otherwise
    // an unavailable H basis normalizes the captured intent to NONE.
    check(operation);
    if (error?.message !== "MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE") throw error;
  }
  const execution = resolveFinalSelectionExecution({
    intent: operation.executionIntent ?? null,
    baselineFirst: true,
    basis,
    resolveQualification,
  });
  current();
  return execution;
}
