import { initialiseSpeakers, speakerInstructions } from "./speaking-round.mjs";
import { reconcileConferenceRows } from "./conference-recovery.mjs";
import { holdParticipantTargets } from "./participant-targets.mjs";
// S0-A (J4A-E-P1-023): exact admission/preparation helpers extracted from
// submissions.mjs. The owner retains the preparation ledger and lifecycle;
// these functions hold no owner state of their own — every owner capture
// arrives as an explicit deps parameter or a plain named import.
import { reconcileCancelledSubmissions } from "./cancellation-recovery.mjs";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { compactionSettings, runPreflight } from "./submission-context-budget.mjs";
import { createOperationAccess } from "./operation-access.mjs";
import { prepareBrowserNavigation, navigateBrowserPlan } from "./browser-navigation.mjs";
import { realizeHistoricalImport } from "./historical-import.mjs";
import { canonicalPreference, reasoningStateForModel, applyReasoning, isDirectTarget } from "./reasoning.mjs";
import { composeSystemPrompt } from "./prompt.mjs";
import { createPersistenceBridge } from "./stream-projection.mjs";
import { sseStateFor, pendingReplaces, classifyNextTurn } from "./submission-publication.mjs";

const fail = (code, status = 409) => Object.assign(new Error(code), { code, status });

  // ---- aggregate preparation ledger record (C-R12/C-R15 identity) ----
export function createAggregate(intake) {
    const coordinatorId = randomUUID();
    let reportDebt;
    const aggregate = {
      intake, coordinatorId, turnId: coordinatorId, // C-R15: one shared coordinator randomUUID
      browserTurnToken: randomBytes(32).toString("base64url"), // C-R15: the browser x-turn-token
      records: [], sessionAdmissions: [], contextBindings: [],
      projectAccess: null, codingScope:null, targetUse: null,
      stream: null, sse: null, dispatchPromise: null, outcomes: null, minter: null,
      signal: null, signalSource: null, accessCapture: null,
      committed: false, cancelling: false, finished: false, preparedInvalidated: false,
      failures: [], cleanupDebt: null,
      debtReported: new Promise((resolve) => { reportDebt = resolve; }),
      markCleanupDebt(cause) {
        if (aggregate.cleanupDebt) return;
        aggregate.cleanupDebt = Object.assign(fail("MIRA_SUBMISSION_CLEANUP_REQUIRED", 503), { cause, cleanupDebt: true });
        reportDebt();
        for (const record of aggregate.records) { try { record.scope?.abort(aggregate.cleanupDebt); } catch { /* retained capability */ } }
        for (const binding of aggregate.contextBindings) { try { binding.markCleanupDebt?.(aggregate.cleanupDebt); } catch { /* retained capability */ } }
        try { aggregate.targetUse?.markCleanupDebt?.(aggregate.cleanupDebt); } catch { /* retained capability */ }
      },
    };
    let resolveSettled; aggregate.settledPromise = new Promise((resolve) => { resolveSettled = resolve; });
    aggregate.settle = () => { resolveSettled(); };
    return aggregate;
  }

  // ---- C-R10 ordered preparation under the one held target lease ----
export async function prepareAggregate(aggregate, deps) {
    const { intake, signal } = aggregate;
    const { conversationId, personas, snapshot, body, messages, media } = intake;
    // Step 2: reserve every selected persona synchronously, in frozen order.
    const personaIds = personas.length ? personas : [null];
    const reservations = [];
    try {
      for (const personaId of personaIds) {
        reservations.push(deps.sessions.reserve({ conversationId, personaId, signal, onCleanupDebt: (cause) => aggregate.markCleanupDebt(cause) }));
      }
    } catch (error) {
      for (const admission of reservations) void admission.release().catch(() => {});
      throw error;
    }
    aggregate.sessionAdmissions = reservations;
    aggregate.records = reservations.map((admission, index) => ({
      index, personaId: personaIds[index], admission,
      manager: admission.manager, sessionGeneration: admission.sessionGeneration, // captured through the getter while current (C-R10 step 2)
      // R02-B (V2 §2.1): the owner-level operation access is the attached
      // binding context's access when a persistent binding exists, so the
      // binding's run() authentication stays valid across binding reuse;
      // a fresh key captures its own.
      operationAccess: admission.bindingContext?.operationAccess ?? createOperationAccess(() => deps.assertIncarnation(deps.incarnation)),
      scope: null, operation: null, contextBinding: null, session: null, bridge: null,
      runRef: null, observer: false, classification: null, observerBase: null, headingEmitted: false, plan: null,
      pendingEntryId: null, completedEntryId: null, pendingCompleted: false, spanIndex: 0, spanMessageStart: 0,
      spanOpen: false, headingAssistantId: null, segmentSnapshotId: null, segmentOutputRowId: null,
      spanAssistantParentId: null, pendingBaseBrowserAnchorId: null, hasTools: false, group: null,
      terminalAssistantRowId: null, settled: [], errorRows: [], outcome: null, spanFailed: false,
      baseBrowserAnchorId: null, preferences: null, requestedLevel: null, systemPrompt: null,
      receipts: {}, replaces: null, replacesPreviousParentId: null,
    }));
    // Step 3: the typed project/persona/access capture (R03-H) — closed
    // validation in the projects owner; no fallback DTO here.
    aggregate.projectAccess = await deps.projectsRag.resolveAccess({ conversationId, projectId: body.project_id ?? "general",
      personaIds: personas.filter((id) => id !== null), access: aggregate.accessCapture, signal }); assertPrepared(aggregate, deps);
    for (const record of aggregate.records) {
      record.persona = aggregate.projectAccess.personas.find(persona => persona.id === record.personaId) ?? null;
      if (record.personaId !== null && !record.persona) throw fail("MIRA_SUBMISSION_PERSONA_STALE");
    }
    initialiseSpeakers(aggregate);
    const routes = await holdParticipantTargets(aggregate, deps);
    reconcileConferenceRows(aggregate);
    reconcileCancelledSubmissions(aggregate);
    for (const route of routes.values()) {
      route.userContent = await prepareMedia(aggregate, route.target, deps);
      assertPrepared(aggregate, deps);
    }
    await preparePresentation(aggregate, deps);
    aggregate.stream = deps.continuity.start({
      key: intake.wireId, browserConversationId: conversationId,
      replayFromEmptyRow: intake.requestedMode !== "append",
      coordinatorId: aggregate.coordinatorId, turnToken: aggregate.browserTurnToken,
      onCancel: reason => deps.cancelCoordinator(aggregate, reason),
    });
    aggregate.sse = sseStateFor(aggregate.stream, intake);
  }

  // ---- R03-D: current media once, reused by every persona ----
export async function prepareMedia(aggregate, target, deps) {
    const { media } = aggregate.intake;
    if (!media?.length) return null;
    // One frozen in-process carrier: the actual aggregate identity, the
    // frozen current-user parts and the canonical target identity.
    const prepared = await prepareRequiredParts(aggregate, media, target, deps);
    const text = prepared.parts.filter((part) => part.type === "text").map((part) => part.text);
    const images = prepared.parts.filter((part) => part.type === "image").map((part) => Object.freeze({ type: "image", data: part.data, mimeType: part.mimeType }));
    return (text.length || images.length) ? Object.freeze({ text: text.join("\n\n"), images: Object.freeze(images) }) : null;
  }

  // Every supplied attachment keeps one fact/byte association on this live
  // aggregate, including copied media in a genuinely new historical prefix.
  async function prepareRequiredParts(aggregate, parts, target, deps) {
    const admitted = aggregate.mediaFactsByParts ??= new WeakMap();
    let facts = admitted.get(parts);
    if (!facts) {
      facts = admittedMediaFacts(parts);
      admitted.set(parts, facts);
      aggregate.admittedMediaFacts = aggregate.admittedMediaFacts?.length ? Object.freeze([...aggregate.admittedMediaFacts, ...facts]) : facts;
      aggregate.admittedMediaParts = Object.freeze([...(aggregate.admittedMediaParts ?? []), ...parts.filter(part => part.type !== "text")]);
    }
    const carrier = Object.freeze({ aggregate, parts:Object.freeze(parts), targetIdentity:target.identity, modelIdentity:target.identity });
    return deps.mirabile.prepareRequired(carrier, facts, aggregate.signal);
  }

  // R03-D: exact operation-scoped UUIDs and byte facts authenticated by the media owner.
export function admittedMediaFacts(media) {
    const facts = [];
    for (const part of media ?? []) {
      if (part.type === "text") continue;
      const bytes = Buffer.from(part.type === "image" ? part.data : part.input_audio.data, "base64");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      facts.push(Object.freeze({ id: randomUUID(), mediaType: part.type === "image" ? part.mimeType : part.input_audio.format, bytes: bytes.byteLength, sha256 }));
    }
    return Object.freeze(facts);
  }

  // ---- C-R10 steps 4-8: navigation, sessions, prompts, scopes, preflights ----
export async function preparePresentation(aggregate, deps) {
    const { intake, signal } = aggregate;
    const { conversationId, snapshot, body, messages } = intake;
    // The same admitted inventory snapshot serves every participating persona.
    // T08: capture the browser's body.tools (stock-advertised function tools;
    // absent means none advertised) after bounded schema validation and
    // before Pi session registration.
    const inventory = await deps.toolProjection.capture?.({ tools: intake.body.tools, signal, conversationId, seam:body.__mira_seam_v1, localParent:aggregate.records.some(record=>record.route.target.kind==="local"), access:aggregate.accessCapture }) // R04-I: capture rejects a present non-array
      ?? { digest: "0".repeat(64), definitions: Object.freeze([]) };
    aggregate.codingScope=inventory.codingScope??null;
    aggregate.localHelper=inventory.localHelper??null;
    aggregate.helperReads=inventory.helperReads;
    aggregate.connectionOwner=inventory.connectionOwner??null;
    // R02-F: the aggregate's current presentation-segment identity. The first
    // tool group links the intake's pre-created output row; each accepted
    // continuation advances it (prepareContinuation) before any result cell
    // resumes the Pi operation; every later group, row and the final receipt
    // read this current segment, never the stale intake identity.
    aggregate.currentSegment = Object.freeze({
      snapshotId: snapshot.snapshotId,
      outputAssistantId: intake.action.outputAssistantId,
      receiptParentId: snapshot.receiptParentId,
      tools: Object.freeze([]),
    });
    // Step 4: every persona's read-only plan is built before mutating any of
    // them. For the historical next-turn boundary the endpoint-exact
    // classification (continuing / unchanged observer / newly selected) runs
    // here, pre-mutation, and rejects before any persona dispatch.
    const plans = new Map();
    const planFor = (record) => { const plan = prepareBrowserNavigation({
      manager: record.manager, body, snapshot, messages, conversationId,
      personaId: record.personaId, targetIdentity: record.route.target.identity, importedAt: Date.now(), preparedUsers:record.route.historicalUsers,
    }); plans.set(record, plan); return plan; };
    if (intake.requestedMode === "next-turn") {
      classifyNextTurn(aggregate, planFor);
    } else {
      for (const record of aggregate.records) record.plan = planFor(record);
    }
    const missingByRoute = new Map();
    for (const [record, plan] of plans) {
      for (const item of plan.history.unpreparedMedia ?? []) {
        if (!missingByRoute.has(record.route)) missingByRoute.set(record.route, new Map());
        missingByRoute.get(record.route).set(item.nodeId, item);
      }
    }
    for (const [route, unresolved] of missingByRoute) {
      const items = [...unresolved.values()], parts = items.flatMap(item => item.parts);
      // One existing required-media job validates the whole batch before its
      // first effect. All personas reuse the same genuine vendor results.
      const prepared = await prepareRequiredParts(aggregate, parts, route.target, deps);
      assertPrepared(aggregate, deps);
      if (prepared.parts.length !== parts.length) throw fail("MIRA_MEDIA_PARTS_INVALID");
      route.historicalUsers = new Map(); let offset = 0;
      for (const item of items) {
        const selected = prepared.parts.slice(offset, offset + item.parts.length); offset += item.parts.length;
        const text = selected.filter(part => part.type === "text").map(part => part.text).join("\n\n");
        const images = selected.filter(part => part.type === "image").map(part => Object.freeze({type:"image",data:part.data,mimeType:part.mimeType}));
        route.historicalUsers.set(item.nodeId, Object.freeze({ requestMessageSha256:item.requestMessageSha256,
          content:Object.freeze([...(text ? [Object.freeze({type:"text",text})] : []), ...images]) }));
      }
    }
    if (missingByRoute.size) {
      if (intake.requestedMode === "next-turn") classifyNextTurn(aggregate, planFor);
      else for (const record of aggregate.records) record.plan = planFor(record);
    }
    if (intake.requestedMode === "append") {
      // R02-D: the append endpoint is proved under the exact admitted
      // aggregate before any dispatch; a missing, failed or non-assistant
      // endpoint rejects here rather than throwing mid-projection.
      for (const record of aggregate.records) record.replaces = pendingReplaces(aggregate, record, intake.action);
    }
    // The admitted reasoning level is computed before any binding work: the
    // target-only rebind path applies the exact level through the binding.
    // R03-K: the browser's per-turn reasoning_profile is the only browser
    // preference source; the committed store stays untouched here.
    const browserReasoning = body.reasoning_profile ?? null;
    for (const record of aggregate.records) {
      const target = record.route.target;
      record.preferences = deps.normalizeBudget(target);
      record.requestedLevel = selectReasoning(target, browserReasoning).level;
    }
    // Step 5: execute each plan under its reservation. This loop applies the
    // V2 R02 plan/rebind decision table (plan kind x binding state) exactly
    // once per persona, after the plans and the admitted inventory are
    // captured and before any semantic/preparation work.
    for (let index = 0; index < aggregate.records.length; index += 1) {
      const record = aggregate.records[index];
      const { target, use: facts } = record.route;
      const admission = record.admission;
      const boundProviderId = target.kind === "hosted" ? target.profileId : null;
      if (admission.binding && admission.toolInventoryDigest !== null && admission.toolInventoryDigest !== inventory.digest) {
        // Inventory digest changed and a binding exists: dispose exactly
        // once; the plan action below constructs the replacement. Do not
        // also dispose for the same plan.
        await admission.disposeForRebind(); assertPrepared(aggregate, deps);
      }
      if (record.classification === "observer") {
        // R02-E: the unchanged observer retains its exact endpoint — no tree
        // mutation, no navigation; its persistent binding follows the
        // decision table (refresh only, the target-only setModel path, or
        // the inventory-invalidating replacement just disposed above).
        await deps.bindPersonaSession(aggregate, record, { target, inventory, requestedLevel: record.requestedLevel }); assertPrepared(aggregate, deps);
        admission.updateTarget({ providerId: boundProviderId, targetIdentity: record.route.target.identity });
        continue;
      }
      const plan = record.plan;
      if (plan.kind === "realize") {
        // Realize with a binding present: dispose it exactly once before
        // the realization; the replacement is constructed in steps 6-8,
        // before the semantic/preparation work that needs it. Never resync
        // Pi private state by hand.
        if (admission.binding) await admission.disposeForRebind(); assertPrepared(aggregate, deps);
        // Realize directly on the manager: it remains storage/tree authority.
        realizeHistoricalImport(plan.history);
        // E19 repair (branch edit): a pure rebind (no additions) leaves the
        // session leaf exactly at the re-branch point. That point's own
        // mapping-providing custom children (its completed turn projection /
        // correlations) sit one append below it, off the branch, so the
        // pending base authentication sees no mapping for the base and
        // fences the turn. Advance the leaf past the latest mapping custom
        // child; the semantic message tail (the base itself) is unchanged.
        if (JSON.parse(plan.history?.additionsJson ?? "[]").length === 0 && plan.history?.ancestor !== null) {
          advancePastMappingChildren(record.manager, plan.history.ancestor);
        }
        admission.assertCurrent();
        admission.updateTarget({ providerId: boundProviderId, targetIdentity: record.route.target.identity });
        continue;
      }
      if (["navigate", "navigate-user"].includes(plan.kind)) {
        // R02-C: navigation goes through the actual product-session binding.
        // C-R10 step 5: suspend the existing binding first, refresh the
        // attached binding context, then execute navigateBrowserPlan through
        // the binding's public navigateTree.
        // R29 C2-F01 (R02 V2 §2.1): any failure after suspendAndAdvance() —
        // refresh, preparation begin/body/close, the public navigateTree or
        // resumeAfterBranchChange — joins the preparation scope (preserving
        // both errors when both fail) and discards the mutated binding
        // exactly once with historyUncertain quarantine; resume and target
        // metadata update happen on the success path only.
        let scope; try {
          if (admission.binding) await admission.suspendAndAdvance();
          await deps.bindPersonaSession(aggregate, record, { target, inventory, requestedLevel: record.requestedLevel }); assertPrepared(aggregate, deps);
          // R03-P: a real branch move opens the explicit branch-summary scope
          // and lets the public Pi navigateTree(...,{summarize:true}) own the
          // summary; a same-target plan keeps the plain summarize:false path.
          scope = plan.leafId !== plan.targetId ? beginBranchSummary(aggregate, record, deps) : beginPreparation(aggregate, record, record.requestedLevel, deps.incarnation);
          // The plan validator checks the public Pi session's sessionManager;
          // the tracked product-session handle wraps that exact session.
          await navigateBrowserPlan({ session: record.session.session, navigateTree: (id) => plan.leafId !== plan.targetId ? record.session.summarizeBranch(id) : record.session.navigateTree(id) }, plan, admission.assertCurrent);
          await scope.close();
          // Resume optional memory only after the successful branch change.
          record.session.resumeAfterBranchChange();
        } catch (error) {
          const closeError = scope ? await scope.close().catch((failure) => failure) : null;
          const primary = error && closeError ? new AggregateError([error, closeError], "MIRA_BINDING_NAVIGATION_CLOSED_FAILED") : (error ?? closeError);
          await discardMutatedBinding(aggregate, record, primary, { historyUncertain: true });
        }
        // The target's own mapping-providing custom children (its completed
        // turn projections / correlations) sit one append below it; after a
        // tree move the leaf lands on the target itself, off them, so the
        // pending base authentication would see no mapping. Advance past the
        // latest mapping custom child; the semantic message tail is unchanged.
        advancePastMappingChildren(record.manager, plan.targetId);
        admission.updateTarget({ providerId: boundProviderId, targetIdentity: record.route.target.identity });
        continue;
      }
      // "retain": the persona already holds the exact browser history — the
      // binding state machine below refreshes the attached context only for
      // the same target + inventory, or applies the target-only setModel
      // path.
      await deps.bindPersonaSession(aggregate, record, { target, inventory, requestedLevel: record.requestedLevel }); assertPrepared(aggregate, deps);
      admission.updateTarget({ providerId: boundProviderId, targetIdentity: record.route.target.identity });
    }
    // Steps 6-8 per persona; every preflight finishes before the first dispatch.
    for (const record of aggregate.records) {
      const { target, use: facts } = record.route;
      const admission = record.admission;
      admission.assertCurrent(); signal.throwIfAborted(); target.assertCurrent?.(); assertPrepared(aggregate, deps);
      record.baseBrowserAnchorId = baseBrowserAnchorFor(aggregate, record);
      if (record.classification === "observer") {
        // R02-E: the unchanged observer is semantically inert — one
        // preparation slot publishes the required pending/completed metadata;
        // no semantic operation scope, no preflight/compaction, no RunRef or
        // tool slot, no heading, zero prompt/continue calls.
        record.observer = true;
        record.scope = beginPreparation(aggregate, record, record.requestedLevel, deps.incarnation); record.operation = record.scope.operation;
        continue;
      }
      // R02-B (V2 §2.1): the healthy idle binding survives ordinary turns —
      // the plan loop already applied the decision table; for a realized
      // plan this constructs the replacement binding now, before the
      // semantic/preparation work below; for retain/navigate it refreshes
      // the attached context only.
      await deps.bindPersonaSession(aggregate, record, { target, inventory, requestedLevel: record.requestedLevel }); assertPrepared(aggregate, deps);
      // R1 §R2: only a controllable local (or hosted) target applies product
      // reasoning control/style; a non-controllable local session runs at
      // internal Pi off without a manufactured control or style instruction.
      const localControllable = target.kind !== "local" || target.qualified === true;
      const applied = localControllable
        ? applyReasoning({ session: record.session.session, setThinkingLevel: (level) => record.session.setThinkingLevel?.(level) }, record.requestedLevel, { local: target.kind === "local", qualified: Boolean(target.qualified) })
        : Object.freeze({ level: "off", instruction: null, available: false });
      // R03-H: the one typed system-prompt composition shared with the
      // branch-summary scope; missing requested facts reject before inference.
      record.systemPrompt = recordPrompt(aggregate, record, target, applied, deps, aggregate.intake.body.__mira_discussion_v1 === true);
      // Step 8: the final semantic scope opens with the complete prompt; the
      // context-policy capture installs immediately; the RunRef/tool slot
      // registers before preflight can issue any native request (R03-G).
      const scope = beginOperation(aggregate, record, applied.level, deps.incarnation);
      record.contextBinding = deps.bindContext(aggregate, record, scope.operation, { target, facts });
      // C-R15: one shared coordinator token; the per-persona RunRef carries it.
      record.runRef = Object.freeze({
        sessionId: record.manager.getSessionId(), sessionGeneration: admission.sessionGeneration,
        turnId: aggregate.coordinatorId, incarnation: deps.incarnation, browserConversationId: conversationId,
        browserTurnToken: aggregate.browserTurnToken,
      });
      const parent = Object.freeze({
        incarnation: deps.incarnation, wireId: intake.wireId, coordinatorId: aggregate.coordinatorId,
        conversationId, targetIdentity: target.identity, targetRevision: target.revision,
        project: aggregate.projectAccess.project,
        sourceRevision: aggregate.projectAccess.sourceRevision ?? null,
        stockMcpTimeout: intake.stockMcpTimeout,
        // C-R7: the continuation metadata's triggerUserId must equal this
        // turn's trigger user node ID.
        triggerUserId: intake.action.triggerUserId,
        // T11: the slot's inventory is the admitted T09 definitions captured here;
        // it is immutable and cannot be replaced by a later browser body.
        inventory: inventory.definitions,
      });
      deps.handoff.registerRun?.({ ref: record.runRef, operation: record.operation, admission, parent, aggregate, wireId: intake.wireId, stockMcpTimeout: intake.stockMcpTimeout });
      await runPreflight(aggregate, record, target, deps);
      assertPrepared(aggregate, deps);
      // C-R8: the bridge captures at semantic operation entry, before
      // dispatch. R02-F: each persisted message advances the per-segment
      // spans; a complete tool group boundary completes the current span and
      // publishes the next segment's pending before the vendor appends the
      // next assistant (the browser captured its continuation from this exact
      // boundary).
      record.bridge = createPersistenceBridge({
        manager: record.manager, operation: record.operation, session: admission,
        onPersisted: (entry) => deps.onMessagePersisted(aggregate, record, inventory, entry),
      });
    }
  }

  // R03-H/R03-J: the prepared-invalidated fence plus the joined capture
  // currentness, rechecked at every preparation await boundary and before
  // commit — no later stage starts after an awaited dependency returns.
  function assertPrepared(aggregate, deps) {
    if (aggregate.preparedInvalidated) throw fail("MIRA_SUBMISSION_PREPARED_INVALIDATED", 503);
    aggregate.signal.throwIfAborted(); aggregate.projectAccess.assertCurrent();
    deps.assertAccessCaptureCurrent(aggregate);
  }

  // R03-H: the one typed system-prompt composition for semantic turns and the
  // explicit branch-summary scope. A requested persona absent from the frozen
  // capture is a typed failure, never a raw-ID fallback.
  function recordPrompt(aggregate, record, target, applied, deps, discussion) {
    const access = aggregate.projectAccess;
    const persona = record.persona;
    return composeSystemPrompt({
      basePrompt: [deps.basePrompt(),discussion === undefined ? "" : speakerInstructions(aggregate,record)].filter(Boolean).join("\n\n"), project: access.project, persona,
      sources: record.personaId !== null && typeof access.visibilityFor === "function" ? access.visibilityFor(record.personaId).sources : access.sources, access: access.access,
      conference: aggregate.intake.personas.length > 1,
      discussion,
      browserSystem: aggregate.intake.messages.flatMap((message, index) => aggregate.intake.action.browserSystemIndexes.includes(index) && typeof message.content === "string" ? [message.content] : []),
      contributions: access.contributions, reasoning: { available: applied.available, level: applied.available ? applied.level : null, instruction: applied.instruction },
    });
  }

  // R03-P: the explicit branch-summary scope — the same capture, context
  // policy binding and lifetime order as the semantic scope; the public Pi
  // navigateTree owns summary generation and the branch-summary entry.
  function beginBranchSummary(aggregate, record, deps) {
    const target = record.route.target;
    const applied = (target.kind !== "local" || target.qualified === true) ? applyReasoning({ session: record.session.session, setThinkingLevel: (level) => record.session.setThinkingLevel?.(level) }, record.requestedLevel, { local: target.kind === "local", qualified: Boolean(target.qualified) }) : Object.freeze({ level: "off", instruction: null, available: false });
    const scope = record.operationAccess.begin({
      kind: "branch_summary", incarnation: deps.incarnation, sessionKey: record.admission.key, sessionGeneration: record.admission.sessionGeneration,
      targetIdentity: target.identity, targetRevision: target.revision, preferenceRevision: record.preferences?.revision ?? 0,
      model: target.model, reasoningLevel: applied.level, C: record.preferences?.C ?? 2, M: record.preferences?.M ?? 1,
      systemPrompt: recordPrompt(aggregate, record, target, applied, deps), excludeReasoning: Boolean(aggregate.intake.action.excludeReasoning),
    }, record.admission);
    record.session.applyContextOverrides(compactionSettings(record, target, deps).overrides);
    record.contextBinding = deps.bindContext(aggregate, record, scope.operation, { target, facts: record.route.use });
    record.scope = scope; record.operation = scope.operation;
    return scope;
  }

  // E19 repair (branch edit): the re-branch/navigation target's own
  // mapping-providing custom children (its completed turn projections /
  // correlations) sit one append below it; after the leaf lands on the target
  // itself they are off the branch, so the pending base authentication sees
  // no mapping for the base and fences the turn. Advance the leaf past the
  // latest mapping custom child; the semantic message tail is unchanged.
export function advancePastMappingChildren(manager, entryId) {
    if (!entryId) return;
    const mappingChildren = manager.getChildren(entryId).filter((entry) => entry.type === "custom" && (entry.customType === "mira.browser.turn.projection.v1" || entry.customType === "mira.browser.correlation.v1"));
    if (mappingChildren.length) manager.branch(mappingChildren.at(-1).id);
  }

export function baseBrowserAnchorFor(aggregate, record) {
    const { snapshot, action } = aggregate.intake;
    if (record.observer || record.classification === "observer") return record.observerBase.anchorRowId;
    if (aggregate.intake.requestedMode === "user") {
      const node = snapshot.nodes.find((entry) => entry.id === action.triggerUserId);
      // C-10: the first row is linked to the captured browser base anchor — at
      // a new root the snapshot's first message row carries a null parent (the
      // structural root is implicit), so the anchor is null there.
      return node?.parentId ?? null;
    }
    return action.anchorBrowserId;
  }

export function selectReasoning(target, preference) {
    const qualification = { local: target.kind === "local", qualified: target.qualified === true, direct: isDirectTarget(target) };
    const state = reasoningStateForModel(target.model, qualification);
    // R1 §R2: a non-controllable local target has no requested MIRA control;
    // the session runs at internal Pi off and the stored preference stays
    // untouched (it cannot force an unqualified non-off control).
    if (target.kind === "local" && !qualification.qualified) return { level: "off" };
    if (!state.available) throw fail("MIRA_SUBMISSION_REASONING_UNAVAILABLE");
    const saved = canonicalPreference(target.model, state.levels, preference);
    const requested = saved && state.levels.includes(saved) ? saved : state.defaultLevel;
    if (requested === null) throw fail("MIRA_SUBMISSION_REASONING_UNAVAILABLE");
    return { level: requested };
  }

export function beginOperation(aggregate, record, level, incarnation) {
    const admission = record.admission;
    const target = record.route.target;
    const scope = record.operationAccess.begin({
      kind: "semantic", incarnation, sessionKey: admission.key, sessionGeneration: admission.sessionGeneration,
      targetIdentity: target.identity, targetRevision: target.revision, preferenceRevision: record.preferences.revision,
      model: target.model, reasoningLevel: level,
      C: record.preferences.C, M: record.preferences.M,
      systemPrompt: record.systemPrompt, excludeReasoning: Boolean(aggregate.intake.action.excludeReasoning),
    }, admission);
    record.scope = scope;
    record.operation = scope.operation;
    return scope;
  }

  // One preparation operation slot: the binding's owner-level operation
  // access admits non-semantic tracked work (setModel, navigation, observer
  // projection metadata). R30 C2-R29-F01: the capture carries the exact
  // selected preference C/M (the minimum valid context only when the
  // preparation path has no recorded preference), and the returned scope
  // stays with the caller — beginPreparation no longer aliases it into the
  // semantic record.scope/record.operation (the observer projection and
  // branch-summary owners keep their own explicit assignment).
export function beginPreparation(aggregate, record, level, incarnation) {
    const admission = record.admission;
    const target = record.route.target;
    const scope = record.operationAccess.begin({
      kind: "preparation", incarnation, sessionKey: admission.key, sessionGeneration: admission.sessionGeneration,
      targetIdentity: target.identity, targetRevision: target.revision, preferenceRevision: record.preferences?.revision ?? 0,
      model: target.model, reasoningLevel: level,
      C: record.preferences?.C ?? 2, M: record.preferences?.M ?? 1,
      systemPrompt: "", excludeReasoning: Boolean(aggregate.intake.action.excludeReasoning),
    }, admission);
    return scope;
  }

  // R29 C2-F01 (R02 V2 §2.1): the exact fail-closed disposition of a
  // persistent product binding whose public mutation/navigation sequence
  // began and failed. The caller has already joined the local preparation
  // scope; this helper holds no owner state of its own — every capability
  // arrives as an explicit argument.
  //   1. await record.admission.disposeForRebind() exactly once;
  //   2. fulfilled disposal: record.session = null, no replacement attached
  //      on the failing aggregate;
  //   3. historyUncertain === true: markIncomplete() after successful
  //      disposal — live navigation may have partially changed canonical
  //      branch state, so the conversation/persona is quarantined for this
  //      incarnation;
  //   4. historyUncertain === false: no quarantine — a target/model mutation
  //      changes no transcript, disposal alone removes the mismatch and the
  //      prior owner metadata stays truthful;
  //   5. failed disposal: markCleanupDebt on the admission owner and the
  //      aggregate, then throw
  //      AggregateError([primary, disposalError],
  //      "MIRA_BINDING_MUTATION_CLEANUP_FAILED");
  //   6. otherwise rethrow the original primary.
export async function discardMutatedBinding(aggregate, record, primary, { historyUncertain = false } = {}) {
    let disposalError;
    try { await record.admission.disposeForRebind(); } catch (error) { disposalError = error; }
    if (disposalError) { try { record.admission.markCleanupDebt(disposalError); } catch { /* already fenced */ } aggregate.markCleanupDebt(disposalError); throw new AggregateError([primary, disposalError], "MIRA_BINDING_MUTATION_CLEANUP_FAILED"); }
    record.session = null;
    if (historyUncertain) { try { record.admission.markIncomplete(); } catch { /* already fenced */ } }
    throw primary;
  }

// Admission context binding delegates policy to the existing public MIRACLE handle.
export function normalizeBudget(target, contextPolicy) {
    const capture = contextPolicy?.preferences?.capture?.() ?? { revision: 0, preferences: { automatic: true } };
    const normalized = contextPolicy?.normalize
      ? contextPolicy.normalize({ C: target.model.contextWindow, preferences: capture.preferences })
      : { C: target.model.contextWindow, automatic: capture.preferences.automatic, H: Math.min(target.model.contextWindow - 1, 4096), M: target.model.contextWindow - 1 };
    return Object.freeze({ C: normalized.C, H: normalized.H, M: normalized.M, automatic: normalized.automatic, revision: capture.revision });
  }

export function bindContext(aggregate, record, operation, { target, facts }, contextPolicy) {
    if (!contextPolicy?.bindOperation) return { release: () => Promise.resolve(), markCleanupDebt: () => {} };
    // K-07: the binding kind is the admitted canonical target API class, not
    // the local/hosted target kind; the captured preferences are the exact
    // four-key normalize result (revision travels on the operation capture).
    const kind = target.model.provider === "llama.cpp" && target.model.api === "openai-completions" ? "local"
      : target.model.api === "openai-completions" ? "completions"
      : target.model.api === "openai-responses" ? "responses"
      : target.model.api === "openai-codex-responses" ? "codex"
      : target.model.api === "anthropic-messages" ? "anthropic" : undefined;
    const localUse = target.kind === "local" ? { model: target.model, identity: target.identity, generation: target.revision, C: record.preferences.C,
      assertCurrent: facts?.assertCurrent ?? target.assertCurrent, countPayload: facts?.countPayload ?? (() => Promise.resolve(0)) } : null;
    // K-07 (R1 §R2): numeric local policy only for an identity-bound
    // R2-controllable local target, never local-kind truth.
    const binding = contextPolicy.bindOperation(operation, {
      kind, preferences: Object.freeze({ C: record.preferences.C, H: record.preferences.H, M: record.preferences.M, automatic: record.preferences.automatic }), qualifiedNumeric: target.qualified === true, localUse,
    });
    aggregate.contextBindings.push(binding);
    return binding;
  }
