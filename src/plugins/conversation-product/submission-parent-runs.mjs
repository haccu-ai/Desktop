import { readAdmittedMedia } from "./admitted-media-input.mjs";
// C-R12 parent-run projections and U9 context-receipt association. The
// submissions owner keeps the preparation ledger and every aggregate lifetime
// transition; this module only reads the live ledger entries it is handed and
// projects exact parent handles for the Host, Documents/Projects and
// specialist owners, and records receipts on the matching operation.
const fail = (code, status = 409) => Object.assign(new Error(code), { code, status });

export function createParentRunProjections({ assertIncarnation, admissionOpen, handoff, liveEntries }) {
  // ---- C-R12 exact cross-owner parent resolution ----
  function resolveHostRun(ref) {
    return Promise.resolve(handoff.resolveLiveRun(ref)).then((run) => {
      const aggregate = aggregateForRun(run);
      if (!aggregate) throw fail("MIRA_RUN_STALE");
      const operation = run.operation;
      return Object.freeze({
        operationId: operation?.operationId,
        conversationId: aggregate.intake.conversationId, signal: operation?.signal ?? aggregate.signal,
        assertCurrent: () => { assertIncarnation(); operation?.assertCurrent?.(); },
        trackEffect: (promise) => { if (!promise || typeof promise.then !== "function") throw fail("MIRA_RUN_EFFECT_INVALID"); operation?.track(promise); },
        markCleanupDebt: (cause) => aggregate.markCleanupDebt(cause),
      });
    });
  }
  // R05-C: admitted artifact membership for one exact aggregate is the
  // intake-attached set union the canonical verified managed-result set; the
  // ledger release is aggregate settlement, so membership dies with it.
  const admitsArtifact = (aggregate, id) => typeof id === "string" && !!id && (aggregate.admittedMediaFacts?.some((facts) => facts.id === id) || aggregate.verifiedManagedArtifacts?.has(id));
  // Synchronous: the Documents operation-scope owner resolves the run parent
  // inline (no await in the body) and checks the handle fields immediately.
  function resolveProjectRun(ref) {
    const run = handoff.resolveLiveRun(ref);
    const aggregate = aggregateForRun(run);
    if (!aggregate) throw fail("MIRA_RUN_STALE");
    const operation = run.operation;
    const access = aggregate.projectAccess;
    const exact = aggregate.records.find((candidate) => candidate.runRef === run.ref) ?? null;
    if (!exact) throw fail("MIRA_RUN_STALE");
    const record = exact;
    // Private persona files follow the exact admitted speaker only: no first-record
    // fallback, and an absent carrier means the ordinary project-only view.
    let searchVisibility = null;
    if (exact && exact.personaId !== null && typeof access.visibilityFor === "function") {
      try { searchVisibility = access.visibilityFor(exact.personaId); }
      catch { throw fail("MIRA_RUN_STALE"); }
    }
    // R04-M: the Documents scope deadline inherits the immutable published
    // tool-group monotonic deadline from the handoff resolver; no later
    // claim/effect recomputation extends it. The scope then takes min of
    // this and its own 5-minute local bound.
    const stockTimeout = Number.isSafeInteger(run.coordinator?.stockMcpTimeout) ? run.coordinator.stockMcpTimeout : 30000;
    return Object.freeze({
      operationId: operation?.operationId, conversationId: aggregate.intake.conversationId,
      projectId: access.project?.id ?? null, personaId: record?.personaId ?? null,
      sourceRevision: access.sourceRevision ?? null, visibility: access.visibility ?? null,
      ...(searchVisibility ? { searchVisibility } : {}),
      references: Object.freeze([{ kind: "conversation", id: aggregate.intake.conversationId }]),
      signal: operation?.signal ?? aggregate.signal,
      effectiveDeadlineAtMonotonic: typeof run.groupDeadline === "number" ? run.groupDeadline : performance.now() + stockTimeout + 60000,
      // Tool-kind documents operations take their admitted inputs from the
      // turn's attached media; generation tools (create_*) carry none, so the
      // lease list is empty unless the conversation attached a source file.
      selectDocumentInputs: async () => Object.freeze(aggregate.intake.media.map((part) => part?.lease).filter(Boolean)),
      assertCurrent: () => { assertIncarnation(); operation?.assertCurrent?.(); access.visibility?.assertCurrent?.(); searchVisibility?.assertCurrent(); },
      // The Documents scope owner tracks the work and calls .finally on the
      // returned handle, so it must be the thenable itself (not just reported
      // to the operation's tracker).
      trackEffect: (promise) => { if (!promise || typeof promise.then !== "function") throw fail("MIRA_RUN_EFFECT_INVALID"); operation?.track(promise); return promise; },
      markCleanupDebt: (cause) => aggregate.markCleanupDebt(cause),
      assertArtifact: (id) => { if (!admitsArtifact(aggregate, id)) throw fail("MIRA_RUN_ARTIFACT_STALE"); },
    });
  }
  function resolveSpecialistContext(ref, request) {
    if (request?.kind === "required") {
      // R03-D: authenticate the exact uncommitted aggregate by object identity
      // against the live ledger; no RunRef or copied IDs.
      const entry = liveEntries().find((candidate) => candidate.aggregate === ref?.aggregate);
      const aggregate = entry?.aggregate;
      if (!entry?.transferred || !aggregate || aggregate.committed) throw fail("MIRA_RUN_STALE");
      assertIncarnation();
      aggregate.signal.throwIfAborted();
      return Object.freeze({
        conversationId: aggregate.intake.conversationId, signal: aggregate.signal,
        assertCurrent: () => { assertIncarnation(); aggregate.signal.throwIfAborted(); },
        trackEffect: (promise) => { if (!promise || typeof promise.then !== "function") throw fail("MIRA_RUN_EFFECT_INVALID"); },
        markCleanupDebt: (cause) => aggregate.markCleanupDebt(cause),
        sourceRevision: aggregate.projectAccess.sourceRevision ?? null,
        references: Object.freeze([{ kind: "conversation", id: aggregate.intake.conversationId }]),
        assertArtifact: (id) => { if (!admitsArtifact(aggregate, id)) throw fail("MIRA_RUN_ARTIFACT_STALE"); },
      });
    }
    const parent = resolveProjectRun(ref);
    const run = handoff.resolveLiveRun(ref);
    const aggregate = aggregateForRun(run);
    if (!aggregate) throw fail("MIRA_RUN_STALE");
    const modelIdentity = aggregate.records.find(record => record.runRef === run.ref)?.route?.target?.identity;
    const { searchVisibility: _private, ...specialistParent } = parent;
    return Object.freeze({ ...specialistParent, modelIdentity, readAdmittedMedia: (id) => {
      parent.assertCurrent(); parent.assertArtifact(id);
      return readAdmittedMedia(aggregate, id, parent.assertCurrent);
    } });
  }
  const aggregateForRun = (run) => run?.aggregate
    ?? liveEntries().find((entry) => entry.aggregate.coordinatorId === run?.ref?.turnId)?.aggregate
    ?? null;

  // ---- U9 associations (exact operationId, not a second global current) ----
  // R03-G: receipts associate by exact operation identity against the bounded
  // live ledger — never a wireId lookup or a "current record" shortcut; only
  // the latest safe receipt per class is retained on the record.
  function recordContextReceipt(request) {
    admissionOpen();
    if (!request || typeof request !== "object" || typeof request.operationId !== "string"
      || !["semantic", "native_summary", "miracle_augmentation"].includes(request.operationClass)
      || typeof request.admitted !== "boolean" || typeof request.budget !== "object" || request.budget === null) throw fail("MIRA_SUBMISSION_RECEIPT_INVALID");
    for (const { aggregate } of liveEntries()) {
      for (const record of aggregate.records) {
        if (record.operation?.operationId === request.operationId) {
          record.receipts[request.operationClass] = Object.freeze({ operationId: request.operationId, operationClass: request.operationClass, admitted: request.admitted, budget: request.budget, promptTokens: request.promptTokens, estimate: request.estimate, ...(request.singleTokenContext && {singleTokenContext:true}) });
          return Object.freeze({ recorded: true });
        }
      }
    }
    return Object.freeze({ recorded: false });
  }
  // R03-G: the same operation association for native request observation.
  function observeNativeRequest(request) {
    admissionOpen();
    if (!request || typeof request !== "object" || typeof request.operationId !== "string") throw fail("MIRA_SUBMISSION_OBSERVE_INVALID");
    for (const { aggregate } of liveEntries()) for (const record of aggregate.records) {
      if (record.operation?.operationId === request.operationId) return Object.freeze({ operationId: record.operation.operationId, conversationId: aggregate.intake.conversationId });
    }
    return Object.freeze({ operationId: null, conversationId: null });
  }

  return Object.freeze({ resolveHostRun, resolveProjectRun, resolveSpecialistContext, recordContextReceipt, observeNativeRequest });
}
