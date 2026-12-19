import { randomUUID } from "node:crypto";

// Every typed job-owner failure carries its code before exposure.
const fail = (code) => { throw Object.assign(new Error(code), { code }); };
const signal = (value) => value && typeof value.aborted === "boolean" &&
  typeof value.addEventListener === "function";

// One actual specialist operation at a time.  This owner intentionally has no
// queue, provider, child runner, timer or transcript.  begin({context,
// roleRevision, signal}) takes U10's resolved trusted parent handle directly
// (never an invented wrapper) and the job's own authority is that captured
// context: identity-captured, live-rechecked before reads/dispatch/publication.
export function createSpecialistJobs({ incarnation, assertIncarnation, retirementSignal, assertRoleRevision } = {}) {
  if (typeof incarnation !== "string" || typeof assertIncarnation !== "function" ||
      !signal(retirementSignal) || typeof assertRoleRevision !== "function")
    fail("MIRA_SPECIALIST_JOB_INVALID");
  let retired = false, current, currentContext, abortCurrent;
  const assertLive = () => {
    if (retired || retirementSignal.aborted) fail("MIRA_SPECIALIST_RETIRED");
    assertIncarnation();
  };
  const isBusy = () => current !== undefined;
  const begin = ({ context, roleRevision, signal: callerSignal } = {}) => {
    assertLive();
    if (current) fail("SPECIALIST_BUSY");
    if (!Number.isSafeInteger(roleRevision) || roleRevision < 0) fail("MIRA_SPECIALIST_JOB_INVALID");
    if (!context || typeof context !== "object" || typeof context.assertCurrent !== "function" ||
        typeof context.trackEffect !== "function" || typeof context.markCleanupDebt !== "function" ||
        typeof context.assertArtifact !== "function" || (context.kind !== "draft" && typeof context.conversationId !== "string") ||
        !signal(context.signal) || !Array.isArray(context.references)) fail("MIRA_SPECIALIST_JOB_INVALID");
    if (context.signal.aborted || (callerSignal !== undefined && signal(callerSignal) && callerSignal.aborted))
      fail("MIRA_SPECIALIST_RETIRED");
    assertRoleRevision(roleRevision);
    context.assertCurrent();
    if (callerSignal !== undefined && !signal(callerSignal)) fail("MIRA_SPECIALIST_JOB_INVALID");
    const controller = new AbortController();
    const operationId = randomUUID();
    const writers = new Set();
    let sealed = false, finished, debt;
    let settleResolve, settleReject;
    const settled = new Promise((resolve, reject) => { settleResolve = resolve; settleReject = reject; });
    settled.catch(() => {});
    const abort = (reason) => { if (!controller.signal.aborted) controller.abort(reason); };
    const onRetirement = () => abort(retirementSignal.reason);
    const onParent = () => abort(context.signal.reason);
    const onCaller = () => abort(callerSignal.reason);
    retirementSignal.addEventListener("abort", onRetirement, { once: true });
    context.signal.addEventListener("abort", onParent, { once: true });
    if (callerSignal) callerSignal.addEventListener("abort", onCaller, { once: true });
    const detach = () => {
      retirementSignal.removeEventListener("abort", onRetirement);
      context.signal.removeEventListener("abort", onParent);
      if (callerSignal) callerSignal.removeEventListener("abort", onCaller);
    };
    const verify = ({ cleanup = false } = {}) => {
      if (current !== job) fail("MIRA_SPECIALIST_UNAVAILABLE");
      assertIncarnation();
      if (!cleanup) {
        if (controller.signal.aborted) fail("MIRA_SPECIALIST_RETIRED");
        context.assertCurrent();
        assertRoleRevision(roleRevision);
      }
    };
    const trackWriter = (promise) => {
      verify();
      if (sealed || !promise || typeof promise.then !== "function") fail("MIRA_SPECIALIST_WRITER_INVALID");
      writers.add(promise);
      // A failed but physically settled writer is not a live writer: the
      // sealed pending-set alone is the physical-settlement predicate
      // (AG-14). Callers preserve the semantic rejection through the promise
      // they already hold; unresolved cleanup debt stays separately
      // authoritative in assertWritersSettled.
      promise.then(
        undefined,
        () => {},
      ).finally(() => writers.delete(promise)).catch(() => {});
      return promise;
    };
    const job = Object.freeze({
      incarnation,
      operationId,
      signal: controller.signal,
      sourceRevision: context.sourceRevision ?? null,
      assertCurrent: () => verify(),
      trackWriter,
      sealWriters() { sealed = true; },
      async drainWriters() {
        if (!sealed) fail("MIRA_SPECIALIST_WRITER_INVALID");
        await Promise.allSettled([...writers]);
      },
      async assertWritersSettled() {
        // Physical settlement only: sealing plus an empty pending-writer set.
        // A failed but settled writer is not unsettled; its semantic error is
        // preserved by the caller, and unresolved cleanup debt remains
        // separately authoritative.
        if (!sealed || writers.size) fail("MIRA_SPECIALIST_WRITERS_UNSETTLED");
        if (debt) throw debt;
      },
      markDebt(cause = new Error("MIRA_SPECIALIST_CLEANUP_DEBT")) {
        debt ??= cause;
        try { context.markCleanupDebt(debt); } catch { /* the owner retains the same debt */ }
        abort(debt);
      },
      async finish() {
        if (finished) return finished;
        finished = (async () => {
          sealed = true;
          await Promise.allSettled([...writers]);
          detach();
          const cleanupFailed = debt !== undefined;
          // An actual cleanup failure retains the slot and its cleanup
          // association; only clean resource settlement removes the slot.
          if (!cleanupFailed && current === job) { current = undefined; currentContext = undefined; abortCurrent = undefined; }
          if (cleanupFailed) { settleReject(debt); throw debt; }
          settleResolve();
        })();
        return finished;
      },
      settled,
    });
    current = job;
    currentContext = context;
    abortCurrent = () => abort(retirementSignal.reason);
    try {
      context.trackEffect(settled);
    } catch (error) {
      if (current === job) { current = undefined; currentContext = undefined; abortCurrent = undefined; }
      detach();
      settleReject(error);
      throw error;
    }
    return job;
  };
  const resolveArtifactOperation = (operationId, { cleanup = false } = {}) => {
    if (typeof operationId !== "string" || currentContext?.kind === "draft" || !current || current.operationId !== operationId ||
        current.incarnation !== incarnation)
      fail("MIRA_SPECIALIST_ARTIFACT_UNAVAILABLE");
    if (!cleanup) current.assertCurrent(); else assertIncarnation();
    const job = current;
    const ownerContext = currentContext;
    return Object.freeze({
      owner: "mirabile",
      operationId,
      signal: job.signal,
      assertCurrent: job.assertCurrent,
      assertWritersSettled: job.assertWritersSettled,
      sourceRevision: ownerContext.sourceRevision ?? null,
      references: Object.freeze([...ownerContext.references]),
      maxOutputBytes: 67108864,
    });
  };
  const assertArtifact = (operationId, artifactId) => {
    if (typeof operationId !== "string" || !current || current.operationId !== operationId)
      fail("MIRA_SPECIALIST_ARTIFACT_UNAVAILABLE");
    current.assertCurrent();
    currentContext.assertArtifact(artifactId);
  };
  return Object.freeze({
    begin,
    // An unsent recording belongs to its HTTP request, not a fabricated chat.
    // The existing current job/settled promise remains the retirement join.
    beginDraft({ roleRevision, signal: requestSignal }) {
      if (!signal(requestSignal)) fail("MIRA_SPECIALIST_JOB_INVALID");
      return begin({ roleRevision, signal: requestSignal, context: Object.freeze({
        kind: "draft", signal: requestSignal, references: Object.freeze([]),
        assertCurrent() { assertLive(); requestSignal.throwIfAborted(); },
        trackEffect() {}, // begin already retains exactly this job's settlement.
        markCleanupDebt() {}, // job.markDebt retains the slot/debt itself.
        assertArtifact() { fail("MIRA_SPECIALIST_ARTIFACT_UNAVAILABLE"); },
      }) });
    },
    isBusy,
    resolveArtifactOperation,
    assertArtifact,
    beginRetire() { retired = true; abortCurrent?.(); },
    async quiesce() {
      // P11-03: retirement/quiescence aborts the active job through
      // beginRetire and then awaits the caller-driven settlement: quiescence
      // must not manufacture finish() while caller-owned
      // artifact/provider/resource cleanup is still outstanding. The real
      // caller invokes job.finish() after its own cleanup, and only then
      // does this join settle — or reject with the retained job debt.
      if (current) await current.settled;
    },
  });
}
