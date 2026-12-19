import { finishToolRounds, isAnswerOnly } from "./continuation.mjs";
import { makeWaiter, TOOL_HANDOFF_LIMITS_AND_RESULTS as LIMITS } from "./tool-handoff-cells.mjs";
export { LIMITS as TOOL_HANDOFF_LIMITS_AND_RESULTS };
// C-R15 — the same-run tool handoff registry (T02/T03/T04/T07/T11).
//
// One bounded in-memory registry per incarnation: coordinators are keyed by
// the shared coordinator token (turnId); slots are the prepared persona runs
// registered under it. The registry owns no target acquisition, SDK prompt or
// physical-effect release.
//
// T02: the finite schema/lifecycle laws compiled as TOOL_HANDOFF_LIMITS_AND_
// RESULTS; group deadline = publication + admitted stock MCP timeout + 60000
// ms grace (absent stock timeout -> 300000; only positive safe integers are
// admitted, never replaced by a shorter hard-coded value); ONE incarnation
// timer for the next deadline plus synchronous expiry checks on every lookup;
// claim expiry = min(mint + 30000, group deadline); inactive-turn 600000 ms
// only with no live stream (active slot), no published group with unsettled
// cells and no provisional callback; RunRef/CallRef are immutable; canonical
// arguments are the accepted RFC8785 helper after strict JSON validation;
// full capacity rejects new admission with 409 and never evicts.
//
// T03: claims select the first unclaimed matching ordinal in the canonical
// group; multiple live-run matches abort all implicated runs; the claim is
// consumed synchronously before the first await and a consumed claim is never
// reset; receipts keep class/contents/error/provenance in the cell and a
// browser result is accepted only on exact receipt match.
//
// T04: continuations validate the closed C-R7 metadata, recompute the message
// digest, validate every member into a temporary array first (dispatched
// cells require strict receipt match; denials require isError and an
// unconsumed call; externals carry browser provenance), then reserve the
// group's sole continuation sink. A matching duplicate of an accepted group
// returns 204 unchanged; a conflicting live repetition retires/aborts the
// run; commitResults installs the accepted cells once and settles waiters.
// R25: the continuation's target is the single ACTIVE slot whose retained
// group shares the continuation's assistant row AND whose ordered cell call
// IDs exactly equal the continuation's ordered tool call IDs (zero or
// multiple candidates reject 409 before any validation or settlement); an
// accepted group retains its exact post-format browser messages per call on
// the owning slot for the activity-neutral post-settle publication read
// (resolveBrowserToolMessage), and those exact messages join the accepted
// result digest (presentation drift is a conflict, never a 204).
//
// T11: the exact method shapes. The timer/expiry path calls the internal
// cancelRun synchronously, then records Promise.resolve().then(() =>
// onCancel(ref)) before that callback can run; onCancel is submissions.
// cancelRun, which reuses the aggregate cancellation promise and invokes the
// internal fence without calling onCancel recursively. Per-aggregate cleanup
// never awaits global quiesce; the root may await both concurrently.
import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { canonicalizeRfc8785 } from "./browser-path.mjs";
import { claimDispatch, assertStrictJson, deepFreeze, canonicalArguments, assertBoundedJson, normalizeStockResult, cellResult, validateLivePath } from "./tool-handoff-claims.mjs";
export { assertBoundedJson, normalizeStockResult };

const fail = (code, status) => Object.assign(new Error(code), { code, status });
const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");
const utf8 = (value) => Buffer.byteLength(value, "utf8");
const CLASSES = Object.freeze(["managed_mira", "llama_mcp", "browser_external_mcp"]);
export function createToolHandoff({ incarnation, assertIncarnation, retirementSignal, now, setTimer, clearTimer, onCancel }) {
  const invalidClock = fail("MIRA_TOOL_HANDOFF_CLOCK_INVALID", 503);
  if (typeof now !== "function" || typeof setTimer !== "function" || typeof clearTimer !== "function" || typeof onCancel !== "function" || !assertIncarnation || typeof assertIncarnation !== "function") throw invalidClock;
  if (retirementSignal !== undefined && !(retirementSignal instanceof AbortSignal)) throw invalidClock;

  let retired = false;
  let expiryTimer = null;
  const coordinators = new Map(); // coordinatorId (turnId) -> coordinator
  const byTurnToken = new Map(); // browserTurnToken -> coordinator
  const receiptTokens = new Map(); // token value -> { slot, cell }
  let verifiedArtifactSink = null; // R05-C: one trusted submissions-owned membership transition
  const trackedCancellations = []; // actually externally requested cancellation reports

  const touch = (coord, slot) => { coord.lastActivity = now(); if (slot) slot.lastActivity = now(); };

  // ---- one incarnation timer + synchronous expiry checks (T02) ----
  const coordinatorLive = (coord) => {
    for (const slot of coord.slots.values()) {
      if (slot.state === "active" || slot.provisional.size) return true;
      if (slot.group && slot.group.cells.some((cell) => cell.state !== "settled")) return true;
    }
    return false;
  };
  // The group deadline governs the whole published, not-yet-accepted group
  // (dispatch, in-flight effects, continuation wait) until the group is
  // accepted, replaced, or the slot settles. Fenced/terminal coordinators
  // await retireRun and schedule no timer. The inactive-turn backstop applies
  // only when nothing is live (no stream, no published group, no provisional).
  const nextDeadline = () => {
    const t = now();
    let next = null;
    for (const coord of coordinators.values()) {
      if (coord.fenced || coord.terminal) continue;
      for (const slot of coord.slots.values()) {
        if (slot.group && !slot.group.accepted && slot.state !== "settled") {
          if (!slot.group.webPermission && slot.group.deadline > t && (next === null || slot.group.deadline < next)) next = slot.group.deadline;
        }
      }
      if (coord.slots.size && !coordinatorLive(coord)) {
        const inactive = coord.lastActivity + LIMITS.inactiveTurnMs;
        if (inactive > t && (next === null || inactive < next)) next = inactive;
      }
    }
    return next;
  };
  const scheduleExpiry = () => {
    if (expiryTimer !== null) { clearTimer(expiryTimer); expiryTimer = null; }
    if (retired) return;
    const next = nextDeadline();
    if (next === null) return;
    expiryTimer = setTimer(() => { expiryTimer = null; runExpiry(); scheduleExpiry(); }, Math.max(0, next - now()));
  };
  const scheduleOnCancel = (slot) => {
    const coord = coordinators.get(slot.ref.turnId);
    if (!coord || coord.cancellationScheduled) return;
    coord.cancellationScheduled = true;
    // Recorded BEFORE the callback can run (T11); quiesce joins the reports.
    trackedCancellations.push(Promise.resolve().then(() => onCancel(slot.ref)));
  };
  const runExpiry = () => {
    const t = now();
    for (const coord of [...coordinators.values()]) {
      if (coord.terminal) continue;
      for (const slot of [...coord.slots.values()]) {
        if (slot.state !== "settled" && slot.group && !slot.group.accepted && !slot.group.webPermission && t >= slot.group.deadline) {
          scheduleOnCancel(slot);
          cancelRun(slot.ref, "MIRA_TOOL_HANDOFF_GROUP_DEADLINE");
        }
      }
      if (!coord.terminal && coord.slots.size && !coordinatorLive(coord) && t >= coord.lastActivity + LIMITS.inactiveTurnMs) {
        const first = [...coord.slots.values()].find((slot) => slot.state !== "settled") ?? [...coord.slots.values()][0];
        scheduleOnCancel(first);
        cancelRun(first.ref, "MIRA_TOOL_HANDOFF_INACTIVE_TURN");
      }
    }
  };

  // ---- slot/coordinator resolution ----
  const slotKeyOf = (ref) => `${ref.sessionId}\u0000${ref.sessionGeneration}`;
  function liveSlot(ref) {
    if (!ref || typeof ref !== "object" || typeof ref.turnId !== "string") throw fail("MIRA_TOOL_RUN_STALE", 409);
    runExpiry(); // R04-D: synchronous expiry at every authority boundary
    const coord = coordinators.get(ref.turnId);
    const slot = coord?.slots.get(slotKeyOf(ref));
    if (!coord || !slot || slot.ref !== ref || slot.state === "settled") throw fail("MIRA_TOOL_RUN_STALE", 409); // R04-G: exact registered ref
    try { assertIncarnation(); slot.operation.assertCurrent(); slot.admission.assertCurrent(); }
    catch { throw fail("MIRA_TOOL_RUN_STALE", 409); }
    return { coord, slot };
  }
  const groupFullySettled = (group) => group.cells.every((cell) => cell.state === "settled");

  // ---- T11 registerRun ----
  function registerRun({ ref, operation, admission, parent, aggregate, wireId, stockMcpTimeout }) {
    assertIncarnation();
    if (retired) throw fail("MIRA_TOOL_HANDOFF_RETIRED", 503);
    if (!ref || typeof ref !== "object" || typeof ref.sessionId !== "string" || !ref.sessionId
      || typeof ref.turnId !== "string" || !ref.turnId || ref.incarnation !== incarnation
      || typeof ref.browserConversationId !== "string" || !ref.browserConversationId
      || typeof ref.browserTurnToken !== "string" || !ref.browserTurnToken
      || !Number.isSafeInteger(ref.sessionGeneration) || ref.sessionGeneration < 0) throw fail("MIRA_TOOL_RUNREF_INVALID", 400);
    if (!operation || typeof operation.assertCurrent !== "function" || typeof operation.track !== "function"
      || !admission || typeof admission.assertCurrent !== "function"
      || !parent || typeof parent !== "object" || !Array.isArray(parent.inventory)
      || !aggregate || typeof aggregate !== "object"
      || typeof wireId !== "string" || !wireId) throw fail("MIRA_TOOL_RUN_LINKAGE", 400);
    const inventory = [];
    for (const def of parent.inventory) {
      if (!def || typeof def.name !== "string" || !def.name || utf8(def.name) > LIMITS.maxNameBytes
        || typeof def.class !== "string" || !CLASSES.includes(def.class)
        || !def.parameters || typeof def.parameters !== "object" || Array.isArray(def.parameters)) throw fail("MIRA_TOOL_RUN_INVENTORY", 400);
      inventory.push(Object.freeze({ name: def.name, title: typeof def.title === "string" ? def.title : def.name, description: def.description, parameters: def.parameters, class: def.class }));
    }
    let coord = coordinators.get(ref.turnId);
    if (coord && (coord.wireId !== wireId || coord.browserConversationId !== ref.browserConversationId || coord.browserTurnToken !== ref.browserTurnToken)) throw fail("MIRA_TOOL_RUN_LINKAGE", 409);
    if (coord && (coord.fenced || coord.terminal)) throw fail("MIRA_TOOL_RUN_FENCED", 409);
    if (!coord) {
      if (coordinators.size >= LIMITS.maxLiveRuns) throw fail("MIRA_TOOL_HANDOFF_FULL", 409); // R04-A: coordinator count
      coord = {
        id: ref.turnId, searchTurn: Object.freeze({}), wireId, stockMcpTimeout: Number.isSafeInteger(stockMcpTimeout) && stockMcpTimeout > 0 ? stockMcpTimeout : LIMITS.defaultStockTimeoutMs,
        browserConversationId: ref.browserConversationId, browserTurnToken: ref.browserTurnToken,
        triggerUserId: typeof parent.triggerUserId === "string" ? parent.triggerUserId : null,
        slots: new Map(), fenced: false, terminal: false, cancellationScheduled: false,
        lastActivity: now(), lastContinuation: null, continuations: [], continuationResults: [], acceptedGroupId: null, acceptedDigest: null,
      };
      coordinators.set(ref.turnId, coord);
      byTurnToken.set(ref.browserTurnToken, coord);
    }
    if (coord.slots.has(slotKeyOf(ref))) throw fail("MIRA_TOOL_RUN_DUPLICATE", 409);
    const controller = new AbortController();
    const slot = {
      ref, operation, admission, parent, aggregate,
      inventory: Object.freeze(inventory), controller,
      state: "prepared", group: null, provisional: new Map(), acceptedBrowserGroups: new Map(),
      lastActivity: now(),
    };
    coord.slots.set(slotKeyOf(ref), slot);
    coord.lastActivity = now();
    scheduleExpiry(); // the inactive-turn backstop is live from registration
    return ref;
  }

  // ---- T11 activateRun / settleRun ----
  function activateRun(ref) {
    const { coord, slot } = liveSlot(ref);
    for (const other of coord.slots.values()) if (other !== slot && other.state === "active") throw fail("MIRA_TOOL_HANDOFF_SLOT_ACTIVE", 409);
    if (slot.group && !groupFullySettled(slot.group)) throw fail("MIRA_TOOL_HANDOFF_GROUP_UNSETTLED", 409);
    slot.state = "active";
    touch(coord, slot);
    return undefined;
  }
  function pauseRun(ref) {
    const {slot} = liveSlot(ref);
    if (slot.provisional.size || (slot.group && !groupFullySettled(slot.group))) throw fail("MIRA_TOOL_HANDOFF_SLOT_UNSETTLED",409);
    slot.state = "prepared";
  }
  function settleRun(ref, { outcome }) {
    if (outcome !== "success" && outcome !== "failed") throw fail("MIRA_TOOL_SETTLE_INVALID", 400);
    const { coord, slot } = liveSlot(ref);
    // Actual slot effect/callback settlement as recorded by the registry:
    // every attached waiter resolved, every provisional reconciled.
    if (slot.provisional.size) throw fail("MIRA_TOOL_HANDOFF_SLOT_UNSETTLED", 409);
    if (slot.group && slot.group.cells.some((cell) => cell.waiters.length || cell.state === "consumed" && !cell.receipt)) throw fail("MIRA_TOOL_HANDOFF_SLOT_UNSETTLED", 409);
    slot.state = "settled";
    for (const cell of slot.group?.cells ?? []) if (cell.claim) cell.claim.invalid = true;
    touch(coord, slot);
    return undefined;
  }

  // ---- T11 resolveLiveRun ----
  // A read: it validates liveness but does not count as turn activity (a
  // status poll must not defeat the inactive-turn backstop).
  function resolveLiveRun(ref) {
    const { coord, slot } = liveSlot(ref);
    // R04-G: the read validates the exact registered ref and liveness; a slot
    // is live (not settled) until settlement. Effect authority additionally
    // requires an active slot on the mutation paths.
    if (slot.state !== "active" && slot.state !== "prepared") throw fail("MIRA_TOOL_RUN_STALE", 409);
    return Object.freeze({
      searchTurn: coord.searchTurn,
      ref: slot.ref, operation: slot.operation, admission: slot.admission, parent: slot.parent, // R04-G: the stored registered ref
      groupDeadline: slot.group?.deadline ?? null, // R04-M: the immutable published group deadline
      coordinator: Object.freeze({
        id: coord.id, wireId: coord.wireId, stockMcpTimeout: coord.stockMcpTimeout,
        browserConversationId: coord.browserConversationId, browserTurnToken: coord.browserTurnToken,
        triggerUserId: coord.triggerUserId,
        // E19: the ordered committed continuation live paths (vendor row IDs).
        continuations: Object.freeze((coord.continuations ?? []).map((entry) => Object.freeze({
          previousAssistantId: entry.previousAssistantId, outputAssistantId: entry.outputAssistantId,
          tools: Object.freeze((entry.tools ?? []).map((tool) => Object.freeze({ id: tool.id, parentId: tool.parentId, toolCallId: tool.toolCallId }))),
        }))),
        // E19: the ordered committed outcome texts (toolCallId to the exact
        // vendor-visible rawResult the stock browser persisted per row).
        continuationResults: Object.freeze((coord.continuationResults ?? []).map((entry) => Object.freeze(entry))),
      }),
      aggregate: slot.aggregate,
    });
  }

  // ---- T11 publishGroup ----
  function publishGroup(ref, { assistantEntryId, calls }) {
    const { coord, slot } = liveSlot(ref);
    if (isAnswerOnly(slot.operation)) throw fail("MIRA_TOOL_GROUP_INVALID", 409);
    if (typeof assistantEntryId !== "string" || !assistantEntryId || utf8(assistantEntryId) > LIMITS.maxNameBytes) throw fail("MIRA_TOOL_GROUP_INVALID", 400);
    if (!Array.isArray(calls) || !calls.length || calls.length > LIMITS.maxCallsPerGroup) throw fail("MIRA_TOOL_GROUP_INVALID", 400);
    // The already fully settled old group may be replaced; an unsettled one
    // never is.
    if (slot.group && !groupFullySettled(slot.group)) throw fail("MIRA_TOOL_HANDOFF_GROUP_UNSETTLED", 409);
    const inventoryByName = new Map(slot.inventory.map((def) => [def.name, def]));
    const seen = new Set();
    let groupBytes = 0;
    const validated = [];
    for (const call of calls) {
      if (!call || call.type !== "toolCall" || typeof call.id !== "string" || !call.id || utf8(call.id) > LIMITS.maxNameBytes
        || typeof call.name !== "string" || !call.name || utf8(call.name) > LIMITS.maxNameBytes
        || !call.arguments || typeof call.arguments !== "object" || Array.isArray(call.arguments)) throw fail("MIRA_TOOL_GROUP_INVALID", 400);
      if (seen.has(call.id)) throw fail("MIRA_TOOL_GROUP_DUPLICATE", 400);
      seen.add(call.id);
      const def = inventoryByName.get(call.name);
      if (!def) throw fail("MIRA_TOOL_GROUP_UNKNOWN_TOOL", 409);
      const canon = canonicalArguments(call.arguments);
      // Group bytes count args plus call IDs/names (T02/T05 whole-group law).
      groupBytes += utf8(canon.canonical) + utf8(call.id) + utf8(call.name); // R04-B: UTF-8 bytes
      if (groupBytes > LIMITS.maxGroupBytes) throw fail("MIRA_TOOL_GROUP_TOO_LARGE", 413);
      validated.push({ call, def, canon });
    }
    // Reconcile the bounded provisional callbacks exactly once.
    const provisionals = slot.provisional;
    slot.provisional = new Map();
    const cells = validated.map(({ call, def, canon }, ordinal) => ({
      ordinal, piCallId: call.id, class: def.class, name: call.name,
      canonicalArgumentsDigest: canon.digest, args: canon.object,
      state: "pending", claim: null, receiptToken: null, receipt: null,
      browserRowId: null, result: null, waiters: [],
    }));
    for (const [piCallId, entry] of provisionals) {
      const cell = cells.find((candidate) => candidate.piCallId === piCallId);
      if (cell && entry.name === cell.name && entry.digest === cell.canonicalArgumentsDigest) cell.waiters.push(entry.waiter);
      else entry.waiter.finish(null, fail("MIRA_TOOL_HANDOFF_PROVISIONAL_MISMATCH", 409));
    }
    const groupId = randomBytes(16).toString("base64url");
    const publishedAt = now();
    const group = {
      groupId, assistantEntryId, publishedAt,
      deadline: publishedAt + coord.stockMcpTimeout + LIMITS.groupGraceMs,
      cells, claims: new Map(),
      accepted: false, acceptedDigest: null, sink: null,
    };
    for (const cell of cells) cell.groupId = groupId;
    slot.group = group;
    slot.state = "active";
    touch(coord, slot);
    scheduleExpiry();
    const publicCalls = cells.map((cell) => Object.freeze({ groupId, ordinal: cell.ordinal, piCallId: cell.piCallId, class: cell.class, name: cell.name, canonicalArgumentsDigest: cell.canonicalArgumentsDigest }));
    return Object.freeze({ groupId, calls: Object.freeze(publicCalls) });
  }

  // ---- T11 waitForToolResult ----
  function waitForToolResult(ref, { piCallId, name, arguments: args }, signal) {
    const { coord, slot } = liveSlot(ref);
    if (typeof piCallId !== "string" || !piCallId || typeof name !== "string" || !name) throw fail("MIRA_TOOL_CALL_INVALID", 400);
    const canon = canonicalArguments(args, "MIRA_TOOL_CALL_ARG_INVALID");
    const { waiter, promise } = makeWaiter();
    let holderCell = null;
    const detach = () => {
      if (holderCell) {
        const index = holderCell.waiters.indexOf(waiter);
        if (index >= 0) holderCell.waiters.splice(index, 1);
      } else if (slot.provisional.get(piCallId)?.waiter === waiter) {
        slot.provisional.delete(piCallId);
      }
    };
    const onAbort = () => {
      if (waiter.settled) return;
      detach();
      waiter.finish(null, fail("MIRA_TOOL_HANDOFF_ABORTED", 409));
    };
    if (signal instanceof AbortSignal) {
      if (signal.aborted) onAbort();
      else { signal.addEventListener("abort", onAbort, { once: true }); waiter.cleanup = () => signal.removeEventListener("abort", onAbort); }
    }
    if (slot.group) {
      const cell = slot.group.cells.find((candidate) => candidate.piCallId === piCallId);
      if (!cell) { waiter.finish(null, fail("MIRA_TOOL_HANDOFF_CALL_UNKNOWN", 409)); }
      else if (cell.name !== name || cell.canonicalArgumentsDigest !== canon.digest) { waiter.finish(null, fail("MIRA_TOOL_HANDOFF_CALL_MISMATCH", 409)); }
      else if (cell.state === "settled" && cell.result) { waiter.finish(cellResult(cell), null); }
      else { holderCell = cell; cell.waiters.push(waiter); }
    } else {
      // Before publishGroup: only the bounded provisional callback, keyed by
      // the actual Pi call ID; complete-group validation reconciles it once.
      if (slot.provisional.size >= LIMITS.maxCallsPerGroup) { waiter.finish(null, fail("MIRA_TOOL_HANDOFF_PROVISIONAL_FULL", 409)); }
      else if (slot.provisional.has(piCallId)) { waiter.finish(null, fail("MIRA_TOOL_HANDOFF_PROVISIONAL_CONFLICT", 409)); }
      else { slot.provisional.set(piCallId, { waiter, name, digest: canon.digest }); }
    }
    if (!waiter.settled) touch(coord, slot);
    return promise;
  }

  // ---- T11 claim ----
  function claim({ wireId, turnToken, name, arguments: args }) {
    assertIncarnation();
    if (retired) throw fail("MIRA_TOOL_HANDOFF_RETIRED", 503);
    if (typeof wireId !== "string" || !wireId || typeof turnToken !== "string" || !turnToken
      || typeof name !== "string" || !name || utf8(name) > LIMITS.maxNameBytes) throw fail("MIRA_TOOL_CLAIM_INVALID", 400);
    const coord = byTurnToken.get(turnToken);
    if (!coord || coord.wireId !== wireId || coord.terminal) throw fail("MIRA_TOOL_CLAIM_STALE", 409);
    runExpiry(); // R04-D
    const canon = canonicalArguments(args, "MIRA_TOOL_CLAIM_ARG_INVALID");
    const t = now();
    const matches = [];
    for (const slot of coord.slots.values()) {
      if (slot.state === "settled" || !slot.group || slot.group.webPermission) continue;
      for (const cell of slot.group.cells) {
        if (cell.name !== name || cell.canonicalArgumentsDigest !== canon.digest) continue;
        // An expired/invalidated claim releases the ordinal for re-claim; a
        // live claim keeps it reserved.
        const claimDead = !cell.claim || cell.claim.invalid || cell.claim.expiry <= t;
        if (cell.state === "pending" || (cell.state === "claimed" && claimDead && !cell.recoveryUsed)) matches.push({ slot, cell });
      }
    }
    const implicated = new Set(matches.map(({ slot }) => slot));
    if (!matches.length) throw fail("MIRA_TOOL_CLAIM_MISMATCH", 409);
    if (implicated.size > 1) {
      // Multiple live runs match: abort all implicated runs (T05 law).
      for (const slot of implicated) { cancelRun(slot.ref, "MIRA_TOOL_CLAIM_AMBIGUOUS"); scheduleOnCancel(slot); }
      throw fail("MIRA_TOOL_CLAIM_AMBIGUOUS", 409);
    }
    const { slot, cell } = matches[0];
    const mintedAt = t;
    const claimRecord = { id: randomBytes(32).toString("base64url"), mintedAt, expiry: Math.min(mintedAt + LIMITS.claimTtlMs, slot.group.deadline), invalid: false };
    if (cell.claim) { cell.claim.invalid = true; slot.group.claims.delete(cell.claim.id); } // R04-E: the superseded token mapping is removed
    cell.claim = claimRecord;
    cell.state = "claimed";
    slot.group.claims.set(claimRecord.id, cell);
    touch(coord, slot);
    return Object.freeze({ claim: claimRecord.id });
  }

  function setWebPermission({ wireId, turnToken, callId, waiting }) {
    assertIncarnation();
    runExpiry();
    const coord = byTurnToken.get(turnToken);
    if (retired || !coord || coord.wireId !== wireId || coord.fenced || coord.terminal) throw fail("MIRA_TOOL_CLAIM_STALE", 409);
    const groups = [...coord.slots.values()].filter(slot => slot.state === "active" && slot.group && !slot.group.accepted)
      .map(slot => slot.group).filter(group => group.cells.some(cell => cell.piCallId === callId
        && cell.class === "llama_mcp" && ["web_search_web", "web_fetch_web_page"].includes(cell.name) && cell.state === "pending"));
    if (groups.length !== 1) throw fail("MIRA_WEB_PERMISSION_STALE", 409);
    const [group] = groups;
    if (waiting) {
      // The stock UI asks serially. Never suspend a group's running effect.
      if (group.webPermission || group.cells.some(cell => cell.state === "claimed" && !cell.recoveryUsed || cell.state === "consumed" && !cell.receipt)) {
        throw fail("MIRA_WEB_PERMISSION_BUSY", 409);
      }
      group.webPermission = { callId, startedAt: now() };
    } else {
      if (group.webPermission?.callId !== callId) throw fail("MIRA_WEB_PERMISSION_STALE", 409);
      group.deadline += now() - group.webPermission.startedAt;
      group.webPermission = null;
    }
    scheduleExpiry();
  }

  // ---- T11 consumeClaim ----
  function consumeClaim({ wireId, turnToken, claim: claimId, class: effectClass, name, arguments: args, recovery = false }) {
    assertIncarnation();
    if (retired) throw fail("MIRA_TOOL_HANDOFF_RETIRED", 503);
    if (typeof wireId !== "string" || !wireId || typeof turnToken !== "string" || !turnToken
      || typeof claimId !== "string" || !claimId || typeof effectClass !== "string" || !CLASSES.includes(effectClass)
      || typeof name !== "string" || !name) throw fail("MIRA_TOOL_CLAIM_INVALID", 400);
    const coord = byTurnToken.get(turnToken);
    if (!coord || coord.wireId !== wireId || coord.terminal) throw fail("MIRA_TOOL_CLAIM_STALE", 409);
    runExpiry(); // R04-D
    const canon = canonicalArguments(args, "MIRA_TOOL_CLAIM_ARG_INVALID");
    const slot = [...coord.slots.values()].find(candidate => candidate.group?.claims.has(claimId));
    const cell = slot?.group.claims.get(claimId);
    if (recovery && cell) liveSlot(slot.ref);
    const decision = claimDispatch({ coord, slot, cell, claimId, effectClass, name, digest: canon.digest, recovery, now: now(), retiring: retirementSignal?.aborted });
    if (recovery) {
      // Atomically fence a competing request, even on a definitive refusal.
      cell.recoveryUsed = true;
      cell.reply = undefined;
      if (decision?.inFlight) throw fail("MIRA_TOOL_CONTINUATION_INFLIGHT", 409);
      if (decision) return decision;
    }
    // Atomically consume before returning. The claim record stays in the
    // group ledger (claim IDs are unique random values) so reuse after
    // consumption is distinguishable from a stale/unknown claim.
    cell.state = "consumed";
    cell.claim.invalid = true;
    const receiptToken = Object.freeze({ value: randomBytes(32).toString("base64url") });
    cell.receiptToken = receiptToken;
    receiptTokens.set(receiptToken.value, { coord, slot, cell });
    touch(coord, slot);
    return Object.freeze({ ref: slot.ref, call: Object.freeze({ groupId: cell.groupId, ordinal: cell.ordinal, piCallId: cell.piCallId, class: cell.class, name: cell.name, canonicalArgumentsDigest: cell.canonicalArgumentsDigest }), arguments: cell.args, signal: slot.controller.signal, receiptToken });
  }

  // ---- T11 recordEffect ----
  function recordEffect(receiptToken, result) {
    assertIncarnation();
    if (!receiptToken || typeof receiptToken !== "object" || typeof receiptToken.value !== "string") throw fail("MIRA_TOOL_RECEIPT_INVALID", 400);
    const entry = receiptTokens.get(receiptToken.value);
    if (!entry) throw fail("MIRA_TOOL_RECEIPT_STALE", 409);
    runExpiry(); // R04-D
    const { slot, cell } = entry;
    if (cell.state !== "consumed") throw fail("MIRA_TOOL_RECEIPT_STATE", 409);
    if (!result || typeof result !== "object" || typeof result.isError !== "boolean"
      || !Array.isArray(result.content) || !result.details || typeof result.details !== "object"
      || typeof result.rawResult !== "string") throw fail("MIRA_TOOL_RECEIPT_INVALID", 400);
    // Record once under T07/T08. A stale/retired slot preserves the actual
    // settlement record but cannot publish a live success receipt: the
    // already-rejected waiters keep the fence outcome.
    if (!cell.recoveryUsed) cell.reply = JSON.stringify(cell.class === "managed_mira" ? result.callToolResult : result.response);
    cell.state = "recorded";
    cell.receipt = Object.freeze({ rawResult: result.rawResult, isError: result.isError, content: Object.freeze(result.content.map((part) => ({ ...part }))), details: Object.freeze({ ...result.details }) });
    touch(coordinators.get(slot.ref.turnId), slot);
    // R05-C: only after the canonical verified receipt installed does the
    // handoff owner transition the exact verified managed artifact refs.
    if (verifiedArtifactSink && cell.receipt.details.provenance === "managed_mira" && cell.receipt.details.effectVerified === true && Array.isArray(cell.receipt.details.artifactRefs)) verifiedArtifactSink(slot.ref, cell.receipt.details.artifactRefs);
    return undefined;
  }


  // ---- T11 prepareResults ----
  function prepareResults({ wireId, turnToken, streamId, body, signal }) {
    assertIncarnation();
    if (retired) throw fail("MIRA_TOOL_HANDOFF_RETIRED", 503);
    if (typeof wireId !== "string" || !wireId || typeof turnToken !== "string" || !turnToken
      || !Number.isSafeInteger(streamId) || !body || typeof body !== "object" || Array.isArray(body)) throw fail("MIRA_TOOL_CONTINUATION_INVALID", 400);
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw fail("MIRA_TOOL_CONTINUATION_INVALID", 400);
    const coord = byTurnToken.get(turnToken);
    if (!coord || coord.wireId !== wireId || coord.terminal) throw fail("MIRA_TOOL_CONTINUATION_STALE", 409);
    runExpiry(); // R04-D
    const metadata = body.__mira_live_browser_path_v1;
    const outcomes = body.__mira_stock_tool_outcomes_v1;
    const messages = body.messages;
    if (!Array.isArray(messages)) throw fail("MIRA_TOOL_CONTINUATION_INVALID", 400);
    // Recompute the message digest before any cell settlement (C-R7/T04).
    let digestInput;
    try { digestInput = sha256(canonicalizeRfc8785(messages)); }
    catch { throw fail("MIRA_TOOL_CONTINUATION_DIGEST", 400); }
    if (!metadata || typeof metadata.messagesSha256 !== "string" || digestInput !== metadata.messagesSha256) throw fail("MIRA_TOOL_CONTINUATION_DIGEST", 400);
    // C-R9 shared-row topology: the continuation's target is the single
    // ACTIVE slot whose retained group shares this continuation's assistant
    // row and whose ordered cell call IDs exactly equal the continuation's
    // ordered tool call IDs (never a first-match by assistantEntryId alone).
    if (!Array.isArray(metadata.tools)) throw fail("MIRA_TOOL_CONTINUATION_INVALID", 400);
    const candidates = [];
    for (const slot of coord.slots.values()) {
      if (slot.state !== "active" || !slot.group || slot.group.assistantEntryId !== metadata.previousAssistantId) continue;
      if (slot.group.cells.length !== metadata.tools.length) continue;
      let ordered = true;
      for (let index = 0; index < metadata.tools.length; index += 1) {
        if (slot.group.cells[index].piCallId !== metadata.tools[index].toolCallId) { ordered = false; break; }
      }
      if (ordered) candidates.push(slot);
    }
    if (candidates.length === 0) throw fail("MIRA_TOOL_CONTINUATION_STALE", 409);
    if (candidates.length > 1) throw fail("MIRA_TOOL_CONTINUATION_AMBIGUOUS", 409);
    const slot = candidates[0], group = slot.group;
    validateLivePath(coord, metadata, group.cells.length);
    // The tool rows bind to the already-published group in exact order.
    const cellByCall = new Map(group.cells.map((cell) => [cell.piCallId, cell]));
    for (let index = 0; index < metadata.tools.length; index += 1) {
      const row = metadata.tools[index];
      const cell = cellByCall.get(row.toolCallId);
      if (!cell || cell.ordinal !== index) throw fail("MIRA_TOOL_CONTINUATION_ORDER", 409);
    }
    // The supplied messages must end with the exact assistant group and one
    // tool result per call in order; reject before changing any cell. The
    // vendor agentic loop appends the assistant row in the OpenAI wire shape
    // (content: string|undefined, tool_calls: [{id, type:"function",
    // function:{name, arguments: JSON string}}]), so that wire spelling is
    // the admitted presentation; the arguments digest is recomputed from the
    // parsed argument object.
    const tail = messages.slice(-1 - group.cells.length);
    const assistant = tail[0];
    const assistantCalls = assistant && assistant.role === "assistant" && Array.isArray(assistant.tool_calls)
      ? assistant.tool_calls : [];
    if (assistantCalls.length !== group.cells.length) throw fail("MIRA_TOOL_CONTINUATION_ASSISTANT", 409);
    for (const cell of group.cells) {
      const part = assistantCalls[cell.ordinal];
      const fn = part?.function;
      if (part?.type !== "function" || typeof fn?.name !== "string" || typeof fn?.arguments !== "string") throw fail("MIRA_TOOL_CONTINUATION_ASSISTANT", 409);
      if (part.id !== cell.piCallId || fn.name !== cell.name) throw fail("MIRA_TOOL_CONTINUATION_ASSISTANT", 409);
      try { if (sha256(canonicalizeRfc8785(JSON.parse(fn.arguments))) !== cell.canonicalArgumentsDigest) throw fail("MIRA_TOOL_CONTINUATION_ASSISTANT", 409); }
      catch (error) { if (error?.code === "MIRA_TOOL_CONTINUATION_ASSISTANT") throw error; throw fail("MIRA_TOOL_CONTINUATION_ASSISTANT", 409); }
    }
    if (!outcomes || !Array.isArray(outcomes) || outcomes.length !== messages.length) throw fail("MIRA_TOOL_OUTCOMES_INVALID", 400);
    const suffix = outcomes.slice(-group.cells.length);
    const results = [];
    for (let index = 0; index < group.cells.length; index += 1) {
      const cell = group.cells[index];
      const message = tail[1 + index];
      const outcome = suffix[index];
      if (!message || message.role !== "tool" || message.tool_call_id !== cell.piCallId) throw fail("MIRA_TOOL_CONTINUATION_ORDER", 409);
      if (!outcome || typeof outcome !== "object" || outcome.toolCallId !== cell.piCallId
        || typeof outcome.isError !== "boolean" || typeof outcome.rawResult !== "string") throw fail("MIRA_TOOL_OUTCOMES_INVALID", 400);
      // Whole-group overflow before any cell change.
      assertBoundedJson(message, LIMITS.maxEnvelopeBytes);
      let settled;
      if (cell.receipt) {
        // Dispatched cell (recorded or already settled by commit): strict
        // backend receipt match (T03/T08).
        if (cell.receipt.rawResult !== outcome.rawResult || cell.receipt.isError !== outcome.isError) throw fail("MIRA_TOOL_RECEIPT_MISMATCH", 409);
        settled = { content: cell.receipt.content, isError: cell.receipt.isError, details: cell.receipt.details };
      } else if (cell.state === "consumed") {
        // Consumed but not yet recorded: the effect is still in flight; the
        // group cannot be accepted yet (no reset, no inference).
        throw fail("MIRA_TOOL_CONTINUATION_INFLIGHT", 409);
      } else if (cell.state === "settled" && cell.result) {
        // Settled non-receipt member of an accepted group: the stored
        // settlement result stands; the re-presented member must agree with
        // it (matching duplicate law; divergence diverges the digest, which
        // now binds the validated metadata too (R04-F)).
        if (outcome.isError !== cell.result.isError) throw fail("MIRA_TOOL_CONTINUATION_STATE", 409);
        settled = { content: cell.result.content, isError: cell.result.isError, details: cell.result.details };
      } else if (cell.class === "browser_external_mcp") {
        // Browser-supplied evidence; its reported error flag is taken from
        // the outcome metadata. Never a backend success claim.
        settled = { content: normalizeStockResult(message.content), isError: outcome.isError, details: Object.freeze({ provenance: "browser_external_mcp", effectVerified: false, toolName: cell.name }) };
      } else if (cell.state === "pending" || cell.state === "claimed") {
        // Stock denial before dispatch: bounded error result, never claimed
        // success/effect; the unused claim is invalidated at commit (R04-C).
        if (!outcome.isError) throw fail("MIRA_TOOL_DENIAL_INVALID", 409);
        settled = { content: normalizeStockResult(message.content), isError: true, details: Object.freeze({ provenance: "stock-ui-denial", effectVerified: false, toolName: cell.name }) };
      } else {
        throw fail("MIRA_TOOL_CONTINUATION_STATE", 409);
      }
      results.push(Object.freeze({ toolCallId: cell.piCallId, class: cell.class, isError: settled.isError, content: settled.content, details: settled.details, rawResult: outcome.rawResult, browserRowId: metadata.tools[index].id, browserMessage: deepFreeze(structuredClone(message)) }));
    }
    const finalAnswer = body.__mira_final_answer_v1 === true;
    const digest = sha256(canonicalizeRfc8785({ path: metadata, results, finalAnswer })); // R04-F: metadata + results
    // Matching duplicate of the already accepted group: idempotent
    // acknowledgment only, first metadata retained unchanged.
    if (coord.acceptedGroupId === group.groupId && coord.acceptedDigest === digest) return Object.freeze({ status: 204 });
    if (coord.acceptedGroupId === group.groupId) {
      // Conflicting live repetition: retire/abort the run.
      cancelRun(slot.ref, "MIRA_TOOL_CONTINUATION_CONFLICT");
      scheduleOnCancel(slot);
      throw fail("MIRA_TOOL_CONTINUATION_CONFLICT", 409);
    }
    if (group.accepted) throw fail("MIRA_TOOL_CONTINUATION_CONFLICT", 409);
    if (group.sink) throw fail("MIRA_TOOL_SINK_RESERVED", 409);
    // Reserve the group's sole continuation sink; resolve no cells.
    group.sink = Object.freeze({
      token: randomBytes(32).toString("base64url"),
      coordinatorId: coord.id, groupId: group.groupId, digest, finalAnswer,
      results, metadata: deepFreeze({ ...metadata }),
    });
    touch(coord, slot);
    return group.sink;
  }

  // ---- T11 commitResults ----
  function commitResults(prepared) {
    assertIncarnation();
    runExpiry(); // R04-D
    if (!prepared || typeof prepared !== "object" || typeof prepared.token !== "string") throw fail("MIRA_TOOL_PREPARED_INVALID", 400);
    const coord = coordinators.get(prepared.coordinatorId);
    if (!coord || coord.terminal) throw fail("MIRA_TOOL_PREPARED_STALE", 409);
    const slot = [...coord.slots.values()].find((candidate) => candidate.group?.groupId === prepared.groupId);
    const group = slot?.group;
    if (!slot || !group || group.groupId !== prepared.groupId) throw fail("MIRA_TOOL_PREPARED_STALE", 409);
    if (group.sink?.token !== prepared.token) throw fail("MIRA_TOOL_PREPARED_STALE", 409);
    if (group.webPermission || now() >= group.deadline) throw fail("MIRA_TOOL_PREPARED_DEADLINE", 409);
    // C-R9: retain the exact accepted browser messages on the owning slot
    // (the publication-side lookup authority; no coordinator-global map).
    const groupRecord = Object.freeze(Object.fromEntries(prepared.results.map((result) => [result.toolCallId, Object.freeze({ browserRowId: result.browserRowId, browserMessage: result.browserMessage })])));
    if (slot.acceptedBrowserGroups.has(group.groupId) && !isDeepStrictEqual(slot.acceptedBrowserGroups.get(group.groupId), groupRecord)) throw fail("MIRA_TOOL_GROUP_RECORD_CONFLICT", 409);
    slot.acceptedBrowserGroups.set(group.groupId, groupRecord);
    // Atomically install the accepted digest/result cells once.
    if (group.sink.finalAnswer) for (const member of coord.slots.values()) finishToolRounds(member.operation);
    group.accepted = true;
    group.acceptedDigest = prepared.digest;
    group.sink = null;
    coord.acceptedGroupId = group.groupId;
    coord.acceptedDigest = prepared.digest;
    coord.lastContinuation = prepared.metadata;
    // E19: retain every committed continuation live path in order so the
    // browser span can adopt the vendor-minted assistant/tool row IDs the
    // stock browser pre-created for each streamed segment. Each committed
    // group also retains its exact vendor-visible outcome text per call:
    // the stock browser's tool row content is the outcome rawResult (the
    // MCP text join or the stock plain_text_response), not the enriched
    // Pi receipt content, so the browser row must digest the former.
    coord.continuations = [...coord.continuations, prepared.metadata];
    coord.continuationResults = [...coord.continuationResults,
      Object.freeze(Object.fromEntries(prepared.results.map((result) => [result.toolCallId, result.rawResult])))];
    for (const cell of group.cells) {
      const result = prepared.results.find((entry) => entry.toolCallId === cell.piCallId);
      if (!result) throw fail("MIRA_TOOL_PREPARED_INVALID", 400);
      cell.browserRowId = result.browserRowId;
      cell.result = Object.freeze({ content: result.content, isError: result.isError, details: result.details, rawResult: result.rawResult });
      cell.state = "settled";
      cell.reply = undefined;
      if (cell.claim) cell.claim.invalid = true;
      for (const waiter of cell.waiters) waiter.finish(cellResult(cell), null);
      cell.waiters = [];
    }
    // Clear the handoff timer for this settled group; the group is replaced
    // only when the same run publishes its next completed assistant group.
    touch(coord, slot);
    scheduleExpiry();
    return undefined;
  }

  // ---- T11 resolveBrowserToolMessage (R25) ----
  // C-R9: read the exact accepted post-format browser message of a tool call
  // by (RunRef, groupId, toolCallId). A settled slot still retains its
  // accepted groups (post-settle publication window); the read is
  // activity-neutral (no touch), never reactivates and fails closed.
  function resolveBrowserToolMessage(ref, { groupId, toolCallId }) {
    assertIncarnation();
    if (retired) throw fail("MIRA_TOOL_HANDOFF_RETIRED", 503);
    if (!ref || typeof ref !== "object" || typeof ref.turnId !== "string" || !ref.turnId || typeof groupId !== "string" || !groupId
      || typeof toolCallId !== "string" || !toolCallId) throw fail("MIRA_TOOL_BROWSER_MESSAGE_INVALID", 400);
    const coord = coordinators.get(ref.turnId);
    const slot = coord?.slots.get(slotKeyOf(ref));
    const entry = (!coord || coord.terminal || !slot) ? undefined : slot.acceptedBrowserGroups.get(groupId)?.[toolCallId];
    if (!entry) throw fail("MIRA_TOOL_BROWSER_MESSAGE_STALE", 409);
    return Object.freeze({ browserRowId: entry.browserRowId, browserMessage: entry.browserMessage });
  }

  // ---- T11 cancelRun (internal fence) ----
  function cancelRun(ref, reason) {
    assertIncarnation();
    if (!ref || typeof ref !== "object" || typeof ref.turnId !== "string") return undefined;
    const coord = coordinators.get(ref.turnId);
    const slot = coord?.slots.get(slotKeyOf(ref));
    if (!coord || !slot || slot.state === "settled") return undefined;
    const error = fail("MIRA_TOOL_HANDOFF_CANCELLED", 409);
    error.reason = reason;
    slot.state = "settled";
    try { slot.controller.abort(error); } catch { /* already aborted */ }
    if (slot.group) {
      for (const cell of slot.group.cells) {
        cell.reply = undefined;
        if (cell.claim) cell.claim.invalid = true;
        if (cell.state !== "settled") {
          // Retain the actual settlement record for a later sequential
          // callback; attached callbacks are rejected, not fed a success.
          cell.state = "settled";
          cell.result = Object.freeze({ content: Object.freeze([Object.freeze({ type: "text", text: reason ?? "MIRA_TOOL_HANDOFF_CANCELLED" })]), isError: true, details: Object.freeze({ provenance: "mira", effectVerified: false, toolName: cell.name }) });
          for (const waiter of cell.waiters) waiter.finish(null, error);
          cell.waiters = [];
        }
      }
      if (slot.group.sink) slot.group.sink = null;
    }
    for (const entry of slot.provisional.values()) entry.waiter.finish(null, error);
    slot.provisional = new Map();
    coord.fenced = true;
    touch(coord, slot);
    return undefined;
  }

  // ---- T11 retireRun / beginRetire / quiesce ----
  function retireRun(ref) {
    assertIncarnation();
    if (!ref || typeof ref !== "object" || typeof ref.turnId !== "string") throw fail("MIRA_TOOL_RUN_STALE", 409);
    const coord = coordinators.get(ref.turnId);
    if (!coord) return undefined; // already removed: idempotent
    // Retained debt forbids removal: any slot still unsettled.
    if ([...coord.slots.values()].some((slot) => slot.state !== "settled")) throw fail("MIRA_TOOL_RETIRE_DEBT", 409);
    coordinators.delete(ref.turnId);
    if (byTurnToken.get(ref.browserTurnToken) === coord) byTurnToken.delete(ref.browserTurnToken);
    for (const [tokenValue, entry] of [...receiptTokens]) if (entry.coord === coord) receiptTokens.delete(tokenValue);
    scheduleExpiry();
    return undefined;
  }
  function beginRetire() {
    if (retired) return undefined;
    retired = true;
    for (const coord of coordinators.values()) coord.terminal = true;
    for (const coord of coordinators.values()) for (const slot of [...coord.slots.values()]) if (slot.state !== "settled") cancelRun(slot.ref, "MIRA_TOOL_HANDOFF_RETIRED");
    for (const coord of coordinators.values()) {
      const first = [...coord.slots.values()][0];
      if (first) scheduleOnCancel(first);
    }
    if (expiryTimer !== null) { clearTimer(expiryTimer); expiryTimer = null; }
    return undefined;
  }
  async function quiesce() {
    if (retirementSignal?.aborted && !retired) beginRetire();
    const results = await Promise.allSettled(trackedCancellations);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    return undefined;
  }

  // E04 seam: session events are activity for the owning run (the inactive
  // turn backstop only fires with no live stream/group/provisional).
  function onSessionEvent(record, event) {
    if (!record?.runRef || !event || typeof event !== "object") return undefined;
    const coord = coordinators.get(record.runRef.turnId);
    const slot = coord?.slots.get(slotKeyOf(record.runRef));
    if (coord && slot) touch(coord, slot);
    return undefined;
  }

  return Object.freeze({
    registerRun, activateRun, pauseRun, settleRun, resolveLiveRun, publishGroup,
    waitForToolResult, claim, setWebPermission, consumeClaim, recordEffect,
    prepareResults, commitResults, resolveBrowserToolMessage, cancelRun, retireRun, beginRetire, quiesce, onSessionEvent,
    setVerifiedArtifactSink: (fn) => { if (verifiedArtifactSink || typeof fn !== "function") throw fail("MIRA_TOOL_HANDOFF_INVALID", 400); verifiedArtifactSink = fn; },
  });
}
