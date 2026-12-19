// ---- waiter machinery (T01 early-result cells / T04 stored results) ----
export function makeWaiter() {
  let waiter;
  const promise = new Promise((resolve, reject) => {
    waiter = {
      settled: false, resolve, reject, cleanup: null,
      finish(result, error) {
        if (waiter.settled) return;
        waiter.settled = true;
        waiter.cleanup?.();
        if (error) waiter.reject(error);
        else waiter.resolve(Object.freeze({
          content: result.content, isError: result.isError, details: result.details,
          call: Object.freeze({ groupId: result.groupId, ordinal: result.ordinal, piCallId: result.piCallId, class: result.class, name: result.name, canonicalArgumentsDigest: result.canonicalArgumentsDigest }),
        }));
      },
    };
  });
  return { waiter, promise };
}


export const TOOL_HANDOFF_LIMITS_AND_RESULTS = Object.freeze({
  maxCallsPerGroup: 128,
  maxArgsBytesPerCall: 1048576,
  maxGroupBytes: 16777216,
  maxEnvelopeBytes: 33554432,
  maxSseEventBytes: 33554432,
  maxJsonDepth: 64,
  maxLiveRuns: 64,
  maxNameBytes: 512,
  groupGraceMs: 60000,
  defaultStockTimeoutMs: 300000,
  claimTtlMs: 30000,
  inactiveTurnMs: 600000,
  maxLivePathBytes: 1048576,
});
