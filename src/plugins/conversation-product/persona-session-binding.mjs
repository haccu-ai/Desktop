import { publishGenerationProgress } from "./generation-progress.mjs";
import { handleSessionEvent } from "./session-events.mjs";
import { promptExtensionFactory } from "./prompt.mjs";
import { createToolExtension } from "./tool-extension.mjs";
import { beginPreparation, discardMutatedBinding } from "./submission-admission.mjs";

const fail = code => Object.assign(new Error(code), {code, status:409});

export function createPersonaSessionBinder({ incarnation, createProductSession, requestContext,
  miracle, mirage, continuity, handoff, cancelCoordinator }) {
  // ---- product session construction (C-R13 conversation argument) ----
  // R02-B (V2 §2.1): a fresh binding is constructed with exactly one private
  // mutable context object whose exact fields are
  // {record, aggregate, inventory, operationAccess}. Every conversation
  // callback closes over that object, and the reservation's
  // refreshBindingContext mutates its four fields for each later turn — so a
  // reused binding follows each new turn instead of closing over the stale
  // first-turn values. The object is attached with the binding and never
  // replaced while the binding lives.
  async function ensureProductSession(aggregate, record, { target, inventory, requestedLevel }) {
    if (record.session) return record.session;
    const admission = record.admission;
    const context = { record, aggregate, inventory, operationAccess: record.operationAccess };
    const conversation = Object.freeze({
      operationAccess: context.operationAccess, requestContext,
      extensionFactory: promptExtensionFactory(context.operationAccess),
      onPromptProgress(operation, progress) {
        if (operation !== context.record.operation || context.record.route.target.kind !== "local") return;
        publishGenerationProgress(context.aggregate, context.record, { type: "prompt_progress", progress }, continuity);
      },
      onSessionEvent: (event) => handleSessionEvent(context, event, { contextPolicy: miracle.contextPolicy, continuity, handoff }),
      onExtensionError: (error) => { try { context.record.operation?.markCleanupDebt(error); } catch { /* retained */ } },
      // R03-O: fence the exact operation, invoke the public product-session
      // abort (Pi retry/compaction/branch-summary/bash abort ownership), then
      // cancel through the shared coordinator; never await the dispatch.
      abortCurrent: () => {
        try { context.record.scope?.abort(); } catch { /* retained */ }
        try { context.record.session?.abort?.(); } catch { /* retained */ }
        cancelCoordinator(context.aggregate, "aborted");
      },
      // U9: identity projection of the current record's admitted local use;
      // hosted associations return null, local associations use the held
      // capability.
      observeNativeRequest: ({ operation, kind, fetchFn, onResponse, signal }) => {
        if (operation !== context.record.operation) throw fail("MIRA_SUBMISSION_OBSERVE_INVALID");
        if (context.record.route.target.kind !== "local") return null;
        return mirage.observeRequest({ use: context.record.route.use, kind, fetchFn, onResponse, signal });
      },
      readIdentity: () => {
        const current = context.operationAccess.requireCurrent();
        return Object.freeze({ incarnation, sessionKey: admission.key, sessionGeneration: current.sessionGeneration,
          targetIdentity: current.targetIdentity, targetRevision: current.targetRevision, preferenceRevision: current.preferenceRevision });
      },
      getContinuityAllowance: ({ operation: op, messages: turnMessages, signal: allowanceSignal }) => (miracle.contextPolicy?.continuityAllowance
        ? miracle.contextPolicy.continuityAllowance({ operation: op, base: { systemPrompt: op.systemPrompt, messages: turnMessages, tools: (context.inventory.definitions ?? []).map(({ name, description, parameters }) => ({ name, description, parameters })) }, signal: allowanceSignal }) : Promise.resolve(null)),
    });
    // T07/T08: the session-scoped controlled tool factory registers the
    // admitted T09 execute callbacks and exactly one tool_result handler for
    // this session binding. The conversation factory alone installs the prompt.
    const toolExtension = createToolExtension({
      handoff, definitions: inventory.definitions, deferred:inventory.deferred,
      ref: () => context.record.runRef,
      isCancelling: () => context.aggregate.cancelling === true || context.record.operation?.signal.aborted === true,
      markIdentityLost: (cause) => { try { context.record.operation?.markCleanupDebt(cause); } catch { /* retained */ } try { context.record.scope?.abort(); } catch { /* retained */ } },
    });
    const session = await createProductSession({
      sessionManager: record.manager, model: target.model, thinkingLevel: requestedLevel,
      conversation, settings: undefined,
      tools: { deferred:inventory.deferred, names: Object.freeze((inventory.definitions ?? []).map((item) => item.name)), extensionFactory: toolExtension },
      // R03-N: MIRACLE privacy reads the exact captured run law, never a
      // constant-current shortcut.
      miracle: miracle.getSessionOptions?.({ sessionKey: admission.key, readPrivacyAllowed: () => canReadCurrentHistory(context) }) ?? undefined,
      acquireCacheUse(model) {
        const current = context.record.route.target;
        if (current.model !== model || current.kind !== "hosted") throw fail("MIRA_REQUEST_TARGET_MISMATCH");
        return current.acquireCacheUse();
      },
      contextPolicy: miracle.contextPolicy, assertTargetCurrent: () => target.assertCurrent?.(),
    });
    record.session = session;
    admission.attachBinding(session, { providerId: target.kind === "hosted" ? target.profileId : null, targetIdentity: target.identity, toolInventoryDigest: inventory.digest, bindingContext: context });
    return session;
  }

  // ---- R02-B (V2 §2.1): the persistent product binding state machine ----
  // The reservation's attached binding context is the only binding state
  // (sessions.mjs owns it). Same target + same inventory: refresh the
  // attached context only and reuse the exact binding/generation (no dispose,
  // no generation advance, no factory/settings/MIRACLE/tool-extension
  // recreation). A target-only change under a compatible binding opens one
  // preparation scope, applies the new model through the binding's tracked
  // public setModel path, then the admitted thinking level, and only after
  // both succeed updates the owner metadata (a failed setModel leaves the
  // old target metadata truthful). A missing binding — the caller already
  // disposed it for the same plan or there was never one — constructs
  // exactly one replacement.
  async function bindPersonaSession(aggregate, record, { target, inventory, requestedLevel }) {
    const admission = record.admission;
    const boundProviderId = target.kind === "hosted" ? target.profileId : null;
    const sameTarget = admission.targetIdentity === target.identity && admission.providerId === boundProviderId;
    const sameInventory = admission.toolInventoryDigest === inventory.digest;
    if (admission.binding && sameTarget && sameInventory) {
      // The healthy idle binding is exactly current: reuse the exact binding
      // and generation; refresh the attached context before any
      // callback-capable work.
      record.session = admission.binding; admission.refreshBindingContext({ record, aggregate, inventory, operationAccess: record.operationAccess });
      return admission.binding;
    }
    if (admission.binding && !sameTarget && sameInventory) {
      // R29 C2-F01 (R02 V2 §2.1): target-only change under a compatible
      // binding. Refresh the attached context first, then the tracked public
      // setModel path applies the new model and the admitted thinking level
      // under one preparation scope that is always joined; only after the
      // scope closes successfully does the owner target metadata update
      // (a failed public call or failed close leaves prior metadata
      // unchanged). Any failure discards the mutated binding exactly once
      // (historyCertain) and preserves every error.
      record.session = admission.binding;
      admission.refreshBindingContext({ record, aggregate, inventory, operationAccess: record.operationAccess });
      const scope = beginPreparation(aggregate, record, requestedLevel, incarnation);
      let workError = null, closeError = null;
      try {
        await admission.binding.setModel(target.model);
        admission.binding.setThinkingLevel(requestedLevel);
      } catch (error) { workError = error; }
      try { await scope.close(); } catch (error) { closeError = error; }
      if (workError || closeError) {
        const primary = workError && closeError ? new AggregateError([workError, closeError], "MIRA_BINDING_MUTATION_CLOSED_FAILED") : (workError ?? closeError);
        await discardMutatedBinding(aggregate, record, primary, { historyUncertain: false });
      }
      admission.updateTarget({ providerId: boundProviderId, targetIdentity: target.identity });
      return admission.binding;
    }
    // No binding (the plan action just disposed it, or the key is fresh):
    // construct exactly one replacement.
    return ensureProductSession(aggregate, record, { target, inventory, requestedLevel });
  }

  function canReadCurrentHistory(context) {
    try {
      const operation = context.record.operation;
      if (!operation || !["semantic", "branch_summary"].includes(operation.kind)) return false;
      if (context.operationAccess.requireCurrent() !== operation) return false;
      if (operation.sessionKey !== context.record.admission.key || operation.sessionGeneration !== context.record.admission.sessionGeneration) return false;
      context.aggregate.projectAccess.assertCurrent(); context.record.route.target.assertCurrent?.();
      return true;
    } catch { return false; }
  }

  return bindPersonaSession;
}
