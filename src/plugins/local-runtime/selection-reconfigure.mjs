const fail = code => { throw new Error(code); };

// The reconfigure adapter intentionally has no registry or durable state.  It
// owns only the one existing selection transaction operation passed by the
// selection owner, so explicit MIRAGE applies cannot synthesize a browser
// selection lease or a second recovery path.
export async function runSelectionReconfigure({ captureReady, assertCurrent, acquire, release, begin, run, finish, recover } = {}) {
  if ([captureReady, assertCurrent, acquire, release, begin, run, finish, recover].some(value => typeof value !== "function")) {
    fail("MIRAGE_EXECUTION_INTENT_INVALID");
  }
  const captured = captureReady();
  if (!captured || typeof captured !== "object") fail("MIRAGE_STALE");
  const token = acquire();
  let operation;
  try {
    assertCurrent(captured);
    operation = await begin(captured, token, value => { operation = value; });
    await run(operation, captured);
    return await finish(operation, captured);
  } catch (error) {
    // begin retains the operation before its first await.  If it has already
    // installed PREPARED state, its original transaction owner—not this thin
    // adapter—must recover that exact journal before the lease is released.
    if (operation) {
      try { await recover(operation, error, captured); }
      catch (recoveryError) {
        error.cleanupErrors = [...(error.cleanupErrors || []), recoveryError];
      }
    }
    throw error;
  } finally {
    await release(token, operation);
  }
}
