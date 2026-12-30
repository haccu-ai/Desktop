import { randomBytes, randomUUID } from "node:crypto";
import { inspectCycleAModel, assertCycleAModelFactsCurrent } from "./model-facts.mjs";
import { readCycleAInventory, readCycleADevices, readCycleATopologySupplement, readCycleAOwnedMemory, readCycleADisplayLabels } from "./gpu-facts.mjs";
import { createGpuPreferenceOwner, recommendGpuSet } from "./gpu-policy.mjs";
import { fileFactDigest } from "./selection-state.mjs";
import { admitCycleAModel } from "./profile-policy.mjs";
import { createCopy } from "../../ui/copy.js";
import uiText from "../../../config/ui-text.json" with { type: "json" };

const stale = () => ({ status: 409, body: { error: { code: "PHASE3_CYCLE_A_ACTION_STALE", message: "Model choice expired" } } });
const invalid = () => ({ status: 400, body: { error: { code: "PHASE3_CYCLE_A_GPU_SELECTION_INVALID", message: "Invalid graphics-card selection" } } });
const token = () => randomBytes(32).toString("base64url");
const actionToken = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const operationId = () => randomBytes(32).toString("base64url");
const keys = (value, expected) => !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === expected.length && expected.every((key) => Object.hasOwn(value, key));
const projectDevice = ({ id, name, description, freeBytes, totalBytes }) => ({ id, name, description, availableBytes: freeBytes, totalBytes });
const { ui } = createCopy(uiText);
const replyBusy = () => ({ status:409, body:{ error:{ code:"LOCAL_MODEL_REPLY_ACTIVE", message:ui("model.finishResponse") } } });

import { createBrowseDevices, modelMemory } from "./browse-devices.mjs";
export { modelMemory };

export function createCycleABrowseService({ deferUnremembered = false, selectionStartup, dataRoot, runFacts, runZenity, payloadPid, incarnationId = randomUUID(), revision, preferenceOwner, onFinal, capacity, planProfiles, findRemembered } = {}) {
  if (!capacity) throw new Error("PHASE3_CYCLE_B_CAPACITY_MISSING");
  const owner = preferenceOwner || createGpuPreferenceOwner({ dataRoot }); const actions = new Map(); const controllers = new Set(); const operations = new Map(); let retired = false; let cleanupDebt;
  const pending = new Set();
  const track = (promise) => { pending.add(promise); promise.finally(() => pending.delete(promise)).catch(() => {}); return promise; };
  // Observe the existing chooser, never launch a second discovery or prompt.
  const choiceLifetime = 900000;
  const waiting = new Set();
  let startupReads = 0, readFailed = false;
  const choiceLive = (a = startup.action) => a && !a.controller.signal.aborted &&
    (actions.has(a.token) || controllers.has(a.controller));
  const wake = ids => { for (const done of waiting) done(ids); };
  async function waitForStartupChoice(signal) {
    signal.throwIfAborted();
    if (retired) return null;
    if (startup.state === "SELECTED") return startup.selectedDeviceIds;
    if (startup.state === "DEFERRED") return null;
    return new Promise((resolve, reject) => {
      // An absent browser must not hold admission forever. Never cancel
      // an offered choice or a preference commit; only retire the observer.
      const timer = setInterval(() => { if (!choiceLive()) done(null); }, choiceLifetime);
      timer.unref?.();
      const clear = () => { clearInterval(timer); waiting.delete(done); signal.removeEventListener("abort", abort); };
      const abort = () => { clear(); reject(signal.reason); };
      const done = ids => { clear(); resolve(ids); };
      waiting.add(done);
      signal.addEventListener("abort", abort, { once: true });
    });
  }
  const retire = () => { retired = true; wake(null); startup.state = "RETIRED"; for (const controller of controllers) controller.abort(); for (const action of actions.values()) { clearTimeout(action.timeout); action.controller.abort(); } actions.clear(); };
  const cleanupFailed = () => ({ status: 409, body: { error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: ui("modelPlanning.cleanupFailed") } } });
  const carriesCleanupDebt = (error, seen = new Set()) => {
    if (!error || (typeof error !== "object" && typeof error !== "function") || seen.has(error)) return false;
    seen.add(error);
    if (error.cleanupDebt || error.code === "MIRA_LOCAL_CLEANUP_PENDING") return true;
    const cleanupErrors = error.cleanupErrors;
    if (Array.isArray(cleanupErrors) && cleanupErrors.length) return true;
    const values = error.errors;
    if (Array.isArray(values) && values.some(value => carriesCleanupDebt(value, seen))) return true;
    return false;
  };
  const expectedCancellation = (record, error) => !retired && record?.cancelRequested && record.controller.signal.reason === record.cancelReason && !carriesCleanupDebt(error) && (error === record.cancelReason || error?.name === "AbortError" || error?.code === "ABORT_ERR" || ["PHASE3_CYCLE_A_HELPER_ABORTED", "PHASE3_CYCLE_B_FIT_ABORTED"].includes(error?.code ?? error?.message));
  const retainCleanupDebt = (error) => { if (!cleanupDebt) cleanupDebt = error instanceof Error ? error : new Error("MIRA_LOCAL_CLEANUP_PENDING"); return cleanupFailed(); };
  // F00-G1/G4 — the incarnation-scoped GPU startup decision. One decision per
  // incarnation, shared by every tab and reload through this service owner.
  // UNRESOLVED: no decision yet. CHOOSING: one pending action is outstanding
  // (its token is the only decision authority). SELECTED: the decision is
  // committed (automatic for 0/1 devices, remembered from a valid persisted
  // selection, or chosen by the user). RETIRED: the incarnation ended and
  // every action fails closed. The fresh vendor device read is the only
  // hardware authority at every transition.
  const startup = { state: "UNRESOLVED", selectedDeviceIds: null, mode: null, decisionDevices: null, basis: null, action: null };
  const settleStartup = (selectedDeviceIds, mode) => { startup.state = "SELECTED"; startup.selectedDeviceIds = Object.freeze(selectedDeviceIds.slice().sort()); startup.mode = mode; startup.action = null; wake(startup.selectedDeviceIds); };
  const unsettleStartup = () => { if (startup.state !== "RETIRED") { startup.state = "UNRESOLVED"; startup.action = null; } };
  const journal = selectionStartup?.journalSnapshot;
  const retryRestore = journal?.kind === "valid" && journal.journal?.mode === "RESTORE_COMMITTED" &&
    journal.journal.phase === "FORWARD_BLOCKED";
  const bootModel = selectionStartup?.decision?.decision === "COMMITTED" &&
    (journal.kind === "absent" || retryRestore) && selectionStartup.selectionSnapshot.kind === "valid"
    ? selectionStartup.selectionSnapshot.selection.fileFactDigest : null;
  const ensureStartupDecision = async (controller) => {
    if (startup.state === "SELECTED" || startup.state === "DEFERRED" || startup.state === "RETIRED") return startup.state;
    // A live pending decision is re-attached, never re-observed against the
    // hardware: one incarnation has one explicit decision (F00-A07).
    if (startup.state === "CHOOSING" && startup.action && actions.has(startup.action.token)) return startup.state;
    // Retry only a failed inventory read for a waiting restore. Never repeat
    // the preference commit, the prompt or a model load.
    const inventory = () => readCycleAInventory({ runFacts, signal: controller.signal });
    const {devices, hidden} = await inventory().catch(error => {
      if (!waiting.size || retired || controller.signal.aborted || !error.cause) throw error;
      return inventory();
    });
    const initialized = devices.length > 1 && bootModel ? await owner.initialize(devices, bootModel, hidden) : null;
    controller.signal.throwIfAborted();
    // A concurrent UI or recovery caller may already have settled this boot.
    if (startup.state === "SELECTED" || retired || actions.has(startup.action?.token)) return startup.state;
    // With no saved model there is nothing to choose until the user picks a file.
    if (!initialized) {
      settleStartup(devices.length > 1 ? [] : devices.map(device => device.id), "automatic");
      startup.decisionDevices = devices;
      return startup.state;
    }
    startup.decisionDevices = devices;
    startup.basis = Object.freeze({ basis: initialized.basis, generation: initialized.generation });
    // F00-B3/B4 — a valid persisted Remember selection settles without a
    // prompt; the fresh vendor read above is the only hardware authority.
    if (initialized.selectedDeviceIds) settleStartup(initialized.selectedDeviceIds, "remembered");
    else if (deferUnremembered) {
      // No interactive recovery at desktop launch. A subsequent explicit
      // browse will open a chooser bound to the file selected then.
      startup.state = "DEFERRED";
      wake(null);
    }
    return startup.state;
  };
  const ensureStartupAction = async (controller) => {
    if (startup.state === "CHOOSING" && startup.action && actions.has(startup.action.token)) return startup.action;
    let devices = startup.decisionDevices;
    if (!Array.isArray(devices) || devices.length <= 1) devices = await readCycleADevices({ runFacts, signal: controller.signal });
    // Reuse the owner basis captured by the settle pass when present: the
    // preference file can only change through a commit, which requires an
    // action, so a captured basis stays the correct staleness authority.
    if (!startup.basis) {
      const initialized = await owner.initialize(devices, bootModel);
      startup.basis = Object.freeze({ basis: initialized.basis, generation: initialized.generation });
    }
    const action = createAction({ startup: true, modelKey: bootModel, devices, basis: startup.basis.basis, generation: startup.basis.generation });
    startup.action = action;
    startup.state = "CHOOSING";
    return action;
  };
  const startOperation = ({ controller, onStart, onProgress } = {}) => {
    if (typeof onStart !== "function") return undefined;
    let settled;
    const record = { operationId: operationId(), incarnationId, uiRevision: revision(), controller, cancelRequested: false, cancelReason: undefined, finalizing: false, settlement: new Promise(resolve => { settled = resolve; }), settle: () => settled() };
    operations.set(record.operationId, record);
    try { onStart({ v: 1, type: "start", operationId: record.operationId, incarnationId, uiRevision: record.uiRevision }); } catch {}
    return Object.freeze({ record, progress(value) { try { onProgress?.({ v: 1, type: "progress", operationId: record.operationId, ...value }); } catch {} } });
  };
  const insufficientMemory = () => ({ status: 409, body: { error: { code: "LOCAL_MODEL_MEMORY_INSUFFICIENT", message: ui("model.insufficientMemory") } } });
  const complete = async (facts, devices, selectedDeviceIds, topology, ownedMemory, signal, operation, remembered) => {
    if (retired || signal?.aborted) return stale();
    if (operation?.record.cancelRequested) return { status: 200, body: { cancelled: true } };
    let token;
    try {
      token = capacity.acquire("browse");
      const planned = await (planProfiles ?? capacity.planProfiles)({ facts, devices, selectedDeviceIds, topology, ownedMemory, token, signal, remembered, onProgress: operation?.progress });
      if (retired || signal?.aborted) return stale();
      if (operation?.record.cancelRequested) return { status: 200, body: { cancelled: true } };
      if (!planned.admission.admitted) return { status: 400, body: { error: { code: planned.admission.code, message: "Model is not supported for chat" } } };
      if (planned.insufficientMemory) return insufficientMemory();
      // This service is imported before Pi's verified payload is selected at startup.
      const { singleTokenContext } = await import("../../lib/pi-reply-capacity.mjs");
      if (retired || signal?.aborted) return stale();
      if (operation?.record.cancelRequested) return { status: 200, body: { cancelled: true } };
      // This is the single admission boundary between a cancellable planning
      // operation and publication of a selection lease.  Once it is crossed,
      // a concurrent cancel is stale: it cannot make a successfully published
      // final look cancelled or leave a second final outcome.
      const labels = planned.selectedDeviceIds?.length && !planned.rememberedProfile
        ? await readCycleADisplayLabels(planned.devices, { signal }) : new Map();
      if (operation?.record.cancelRequested) return { status: 200, body: { cancelled: true } };
      if (operation) operation.record.finalizing = true;
      if (retired || signal?.aborted) return stale();
      if (operation?.record.cancelRequested) return { status: 200, body: { cancelled: true } };
      const profiles = planned.profiles.map(profile => profile.available &&
        singleTokenContext(profile.context)
        ? {...profile, limitedReply:true} : profile);
      if (!profiles.some(p => p.available && !p.limitedReply)) return insufficientMemory();
      const gpuNames = (planned.selectedDeviceIds || []).map(id => {
        const card = planned.devices.find(d => d.id === id);
        return labels.get(id) || [card.name, card.description].filter(Boolean).join(" · ");
      });
      const memory = planned.reuseFit && modelMemory(planned.reuseFit);
      const correlation = await onFinal?.({ ...planned, profiles: planned.profiles }) || {};
      return { status: 200, body: { cancelled: false, file: planned.facts.canonicalFile, ...(remembered?.profile && { rememberedProfile: planned.rememberedProfile ?? null }), catalogue: { models: [{ file: planned.facts.canonicalFile, name: planned.facts.description || planned.facts.canonicalFile, bytes: planned.facts.fileBytes, profiles, gpuNames, memory }] }, ...correlation } };
    } catch (error) {
      if (operation?.record.cancelRequested) return expectedCancellation(operation.record, error) ? { status: 200, body: { cancelled: true } } : retainCleanupDebt(error);
      if (retired || signal?.aborted) return stale();
      if (error?.code === "LOCAL_MODEL_TOO_LARGE") return {status:409,body:{error:{code:error.code,message:ui("model.wontFitReason")}}};
      if (error?.code === "LOCAL_MODEL_MEMORY_INSUFFICIENT") return insufficientMemory();
      if (error?.message === "LOCAL_MODEL_TRANSACTION_BUSY") return { status: 409, body: { error: { code: error.message, message: ui("model.unavailable") } } };
      return { status: 409, body: { error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: ui("model.unavailable") } } };
    } finally { if (token) await capacity.release(token); }
  };
  const response = async (action, selectedDeviceIds = recommendGpuSet(action.devices)) => {
    action.labels ??= await readCycleADisplayLabels(action.devices, { signal: action.controller.signal });
    if (retired || action.controller.signal.aborted) return stale();
    return responseBody(action, selectedDeviceIds);
  };
  const responseBody = (action, selectedDeviceIds) => ({ status: 202, body: { kind: "gpu-choice", actionToken: action.token, incarnationId, uiRevision: revision(), devices: action.devices.map((device) => action.labels.has(device.id) ? { ...projectDevice(device), label: action.labels.get(device.id) } : projectDevice(device)),recommendedDeviceIds: recommendGpuSet(action.devices), selectedDeviceIds, remember: !!action.remember } });
  const createAction = (values) => { const action = { ...values, uiRevision: revision(), accepted: false, token: token(), controller: new AbortController() }; action.timeout = setTimeout(() => { actions.delete(action.token); action.controller.abort(); }, choiceLifetime); action.timeout.unref?.(); actions.set(action.token, action); return action; };
  const freshEvidence = async (action) => {
    const devices = await readCycleADevices({ runFacts, signal: action.controller.signal });
    const [topology, ownedMemory] = await Promise.all([readCycleATopologySupplement(devices, { signal: action.controller.signal }), readCycleAOwnedMemory(devices, { payloadPid: typeof payloadPid === "function" ? payloadPid() : payloadPid, signal: action.controller.signal })]);
    return { devices, topology, ownedMemory };
  };
  const { restoreGpuIds, imagePlacement } =
    createBrowseDevices({startup, ensureStartupDecision, runFacts});
  // F00-A15 — the explicit Continue commit crossing the COMMIT_POINT.
  // commitGpuPreference accepts the user's explicit choice at ONE
  // synchronous no-await moment inside the owner: every pre-commit
  // validation (fresh evidence, basis/generation, drift, hardware,
  // retirement/abort) has already completed, and no cancellation can land
  // between the owner's final liveness check and the first canonical
  // write. A cancellation that wins before that point means zero writes;
  // one that lands after it cannot revoke the accepted choice — it stops
  // only the later, independently cancellable model work.
  // F00-A07/A15 — the pre-commit staleness probe (incarnation retirement
  // or the action's abort) is passed to the owner, which re-runs it at
  // every pre-write step: a decision that dies before the commit point
  // fails typed-stale with zero writes.
  const commitActionDecision = (action, selectedDeviceIds, remember, evidence, continuing) => owner.commitGpuPreference({
    modelKey: action.modelKey, devices: action.devices, freshDevices: evidence.devices, selectedDeviceIds, remember,
    basis: action.basis, generation: action.generation,
    // F00-A07/A15 — the caller-side pre-commit staleness probe.
    isStale: () => retired || action.controller.signal.aborted,
    // F00-A15 — the synchronous acceptance callback. It validates the
    // captured authenticated action object (already removed from the
    // pending map by the caller — map membership is never required), the
    // current UI revision, the owner generation and the verified Continue
    // request, then makes the one-way accepted transition. No await and no
    // throwing after the state change; a failed precondition returns false
    // without mutation.
    acceptCommit: () => {
      if (action.accepted || retired || action.controller.signal.aborted) return false;
      if (action.uiRevision !== revision() || action.generation !== owner.generation) return false;
      if (!continuing) return false;
      action.accepted = true;
      return true;
    },
  }).then((committed) => {
    if (committed.refresh && action.facts) {
      const {facts, remembered, modelKey, settingsOnly, basis, generation} = action;
      const renewed = createAction({ facts, remembered, modelKey, settingsOnly, remember, basis, generation, devices:evidence.devices });
      return { refresh:true, action:renewed, recommendation:committed.recommendation };
    }
    if (committed.refresh) {
      // Refresh the snapshot behind the replacement prompt as well as its
      // recommendation so the next confirmation compares the same hardware.
      startup.decisionDevices = evidence.devices;
      unsettleStartup();
      const action2 = ensureStartupAction(action.controller);
      return action2.then((freshAction) => ({ refresh: true, action: freshAction, recommendation: committed.recommendation }));
    }
    // F00-A15 — a fully verified accepted commit settles the incarnation
    // only while it is still live. A commit that settles after
    // retirement/abort keeps the RETIRED state untouched — the accepted
    // durable choice stands, no downstream model operation runs for the
    // dead incarnation, and the accepted choice is never rolled back.
    if (!retired && !action.controller.signal.aborted && action.startup) {
      startup.decisionDevices = evidence.devices;
      settleStartup(committed.selectedDeviceIds, "user");
    }
    return { ids: committed.selectedDeviceIds, accepted: action.accepted };
  });
  const runBrowseAfterDecision = async (controller, operation, rememberedId, hasLiveReply, reviewGpu = false, settingsOnly = false) => {
    const stopped = () => operation?.record.cancelRequested ? { status: 200, body: { cancelled: true } } : stale();
    operation?.progress({ phase: "choosing-file", context: null });
    const remembered = rememberedId ? await findRemembered(rememberedId) : null;
    if (rememberedId && !remembered) return {status:409, body:{error:{code:"LOCAL_MODEL_NOT_REMEMBERED",message:"Choose the model file again."}}};
    if (hasLiveReply?.()) return replyBusy();
    let picked;
    try { picked = remembered ? {stdout:remembered.file} : await runZenity({ signal: controller.signal }); }
    catch (error) {
      if (controller.signal.aborted || carriesCleanupDebt(error)) throw error;
      return { status: 409, body: { error: { code: "MIRA_MODEL_PICKER_FAILED", message: ui("modelPlanning.pickerFailed") } } };
    }
    if (retired || controller.signal.aborted) return stopped();
    const selected = picked.stdout.trim(); if (!selected) return { status: 200, body: { cancelled: true } };
    if (hasLiveReply?.()) return replyBusy();
    operation?.progress({ phase: "checking-model", context: null });
    let facts;
    try { facts = await inspectCycleAModel(selected, { runFacts, signal: controller.signal, explicitPick: !remembered }); }
    catch (error) {
      if (!remembered || error.code !== "ENOENT") throw error;
      return {status:400, body:{error:{code:"LOCAL_MODEL_FILE_MISSING",message:"That model file has moved or been removed. Use Add new… to locate it."}}};
    }
    const admission = admitCycleAModel(facts); if (!admission.admitted) return { status: 400, body: { error: { code: admission.code, message: "Model is not supported for chat" } } };
    const {devices, hidden} = await readCycleAInventory({ runFacts, signal: controller.signal });
    // Key the choice to verified file facts, never the name or the last active GPU set.
    let ids = devices.map(device => device.id);
    if (devices.length > 1) {
      const modelKey = fileFactDigest(facts);
      const { basis, generation, selectedDeviceIds } = await owner.initialize(devices, modelKey, hidden);
      if (retired || controller.signal.aborted) return stopped();
      if (settingsOnly || reviewGpu || !selectedDeviceIds) {
        const action = createAction({ facts, remembered, modelKey, settingsOnly, devices, basis, generation,
          remember: settingsOnly || Boolean(selectedDeviceIds) });
        return await response(action, selectedDeviceIds ?? recommendGpuSet(devices));
      }
      ids = selectedDeviceIds;
    }
    if (settingsOnly) return {status:200, body:{cancelled:true}};
    const [topology, ownedMemory] = await Promise.all([readCycleATopologySupplement(devices, { signal: controller.signal }), readCycleAOwnedMemory(devices, { payloadPid: typeof payloadPid === "function" ? payloadPid() : payloadPid, signal: controller.signal })]);
    if (hasLiveReply?.()) return replyBusy();
    return await complete(facts, devices, ids, topology, ownedMemory, controller.signal, operation, remembered);
  };
  async function beginBrowse({ signal, onStart, onProgress, rememberedId, hasLiveReply, reviewGpu = false, settingsOnly = false } = {}) {
    if (retired) return stale(); if (cleanupDebt) return cleanupFailed(); const controller = new AbortController(); const abort = () => controller.abort();
    if (signal?.aborted) controller.abort(); else signal?.addEventListener("abort", abort, { once: true }); controllers.add(controller);
    const operation = startOperation({ controller, onStart, onProgress });
    const stopped = () => operation?.record.cancelRequested ? { status: 200, body: { cancelled: true } } : stale();
    try {
      if (hasLiveReply?.()) return replyBusy();
      if (settingsOnly && !rememberedId) return invalid();
      if (startup.state === "CHOOSING" && !settingsOnly) return await response(await ensureStartupAction(controller));
      return await runBrowseAfterDecision(controller, operation, rememberedId, hasLiveReply, reviewGpu, settingsOnly);
    } catch (error) {
      if (operation?.record.cancelRequested) return expectedCancellation(operation.record, error) ? { status: 200, body: { cancelled: true } } : retainCleanupDebt(error);
      if (retired || controller.signal.aborted) return stale();
      return { status: 409, body: { error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: ui("model.unavailable") } } };
    } finally { signal?.removeEventListener("abort", abort); controllers.delete(controller); if (operation) { operations.delete(operation.record.operationId); operation.record.settle(); } }
  }
  // F00-G2/G3 — the startup decision surface. A GET observes (and, when
  // needed, opens) the pending decision without requesting a model or
  // modifying the GPU preference; the typed continue/cancel below commits it.
  async function startupDecision({ signal, countOnly = false } = {}) {
    if (retired) return stale(); if (cleanupDebt) return cleanupFailed(); const controller = new AbortController(); const abort = () => controller.abort();
    if (signal?.aborted) controller.abort(); else signal?.addEventListener("abort", abort, { once: true }); controllers.add(controller);
    if (countOnly) {
      try {
        const devices = await readCycleADevices({runFacts, signal:controller.signal});
        return {status:200, body:{deviceCount:devices.length}};
      } finally { signal?.removeEventListener("abort", abort); controllers.delete(controller); }
    }
    startupReads++;
    try {
      await ensureStartupDecision(controller);
      if (retired || controller.signal.aborted) return stale();
      if (startup.state === "DEFERRED") return {status:200, body:{kind:"deferred", incarnationId, uiRevision:revision()}};
      if (startup.state === "SELECTED") return { status: 200, body: { kind: "selected", incarnationId, uiRevision: revision(), selectedDeviceIds: [...startup.selectedDeviceIds] } };
      const action = await ensureStartupAction(controller);
      return await response(action);
    } catch (error) {
      if (retired || controller.signal.aborted) return stale();
      readFailed = true;
      return { status: 409, body: { error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: ui("model.unavailable") } } };
    } finally {
      signal?.removeEventListener("abort", abort);
      controllers.delete(controller);
      // A failed tab cannot cancel a sibling's read, offer or commit.
      if (--startupReads === 0) {
        if (readFailed && !choiceLive()) wake(null);
        readFailed = false;
      }
    }
  }
  async function continueStartupDecision(body, { signal } = {}) {
    if (retired || cleanupDebt || !actionToken(body?.actionToken) || body.incarnationId !== incarnationId || body.uiRevision !== revision()) return cleanupDebt ? cleanupFailed() : stale();
    const action = actions.get(body.actionToken); if (!action?.startup) return stale();
    const cancelling = keys(body, ["kind", "actionToken", "incarnationId", "uiRevision"]) && body.kind === "cancel";
    const continuing = keys(body, ["kind", "actionToken", "incarnationId", "uiRevision", "selectedDeviceIds", "remember"]) && body.kind === "continue" && Array.isArray(body.selectedDeviceIds) && body.selectedDeviceIds.length > 0 && new Set(body.selectedDeviceIds).size === body.selectedDeviceIds.length && body.selectedDeviceIds.every((id) => typeof id === "string") && typeof body.remember === "boolean";
    if (!cancelling && !continuing) return invalid();
    actions.delete(action.token); clearTimeout(action.timeout);
    // F00-A07/A15 (J4A-001) — the in-flight continuation keeps the action
    // controller retirement-abortable while its fresh evidence read is
    // held: a retire landing between the token deletion and the read
    // completes cannot outlive the incarnation.
    controllers.add(action.controller);
    // F00-A07/A15 (R2-002) — the request's AbortSignal drives the action's
    // controller exactly as the gpu-choice continuation does: an aborted
    // HTTP request fences the in-flight durable preference write, so a dead
    // client cannot publish a decision it no longer owns.
    const abort = () => action.controller.abort(signal?.reason);
    if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
    const promise = track((async () => {
      if (retired) return stale();
      if (cancelling) {
        action.controller.abort();
        // F00-G4 — cancel leaves the explicit decision unset; no preference
        // is written, no file chooser or model helper runs.
        if (startup.action === action) { unsettleStartup(); if (cancelling) wake(null); }
        return { status: 200, body: { cancelled: true } };
      }
      const evidence = await freshEvidence(action);
      // F00-A07/A15 — pre-commit: a retirement/abort that landed while the
      // fresh-evidence read was held fails closed BEFORE the commit point:
      // typed stale 409, zero writes, no post-retirement publication.
      if (retired || action.controller.signal.aborted) return stale();
      const settled = await commitActionDecision(action, body.selectedDeviceIds, body.remember, evidence, continuing);
      if (!settled.accepted && (retired || action.controller.signal.aborted)) return stale();
      if (settled.refresh) return await response(settled.action, settled.recommendation);
      // F00-A15 — the accepted choice is irrevocable: a late abort/retire
      // stops the (absent here) model step, never the GPU preference. The
      // truthful response for a dead peer is the existing unavailable 409,
      // not a stale "decision rejected" 409; a disconnected peer receives
      // no response and is never claimed to have received the 200.
      if (settled.accepted && (retired || action.controller.signal.aborted)) return { status: 409, body: { error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: ui("model.unavailable") } } };
      return { status: 200, body: { kind: "selected", incarnationId, uiRevision: revision(), selectedDeviceIds: [...settled.ids] } };
    })());
    try { return await promise; }
    catch (error) {
      // F00-A15 — post-commit errors are the owner's original I/O outcome:
      // never re-label an accepted EIO as stale just because the
      // controller aborted. The deliberate fatal propagation for readback
      // mismatch is retained; everything else reports the existing typed
      // unavailable 409 (the startup route has no model step).
      if (error?.message === "PHASE3_CYCLE_A_POSTCOMMIT_VERIFICATION_FAILED") throw error;
      if (action.accepted) return { status: 409, body: { error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: ui("model.unavailable") } } };
      if (retired || signal?.aborted) return stale();
      if (error?.message === "PHASE3_CYCLE_A_ACTION_STALE" || error?.message === "PHASE3_CYCLE_A_GPU_OWNER_STALE") return stale();
      if (error?.message === "PHASE3_CYCLE_A_GPU_SELECTION_INVALID") return invalid();
      return { status: 409, body: { error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: ui("model.unavailable") } } };
    }
    finally { signal?.removeEventListener("abort", abort); controllers.delete(action.controller); }
  }
  async function continueGpuChoice(body, { signal, onStart, onProgress, rememberedId, hasLiveReply } = {}) {
    if (retired || cleanupDebt || !actionToken(body?.actionToken) || body.incarnationId !== incarnationId || body.uiRevision !== revision()) return cleanupDebt ? cleanupFailed() : stale();
    const action = actions.get(body.actionToken); if (!action) return stale();
    const cancelling = keys(body, ["kind", "actionToken", "incarnationId", "uiRevision"]) && body.kind === "cancel";
    const continuing = keys(body, ["kind", "actionToken", "incarnationId", "uiRevision", "selectedDeviceIds", "remember"]) && body.kind === "continue" && Array.isArray(body.selectedDeviceIds) && body.selectedDeviceIds.length > 0 && new Set(body.selectedDeviceIds).size === body.selectedDeviceIds.length && body.selectedDeviceIds.every((id) => typeof id === "string") && typeof body.remember === "boolean";
    if (!cancelling && !continuing) return invalid();
    actions.delete(action.token); clearTimeout(action.timeout);
    if (cancelling || hasLiveReply?.()) {
      action.controller.abort();
      if (startup.action === action) { unsettleStartup(); if (cancelling) wake(null); }
      return cancelling ? { status:200, body:{ cancelled:true } } : replyBusy();
    }
    const abort = () => action.controller.abort(signal?.reason);
    if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
    controllers.add(action.controller);
    const operation = startOperation({ controller: action.controller, onStart, onProgress });
    const cancelled = () => retired || action.controller.signal.aborted;
    const stopped = () => operation?.record.cancelRequested ? { status: 200, body: { cancelled: true } } : stale();
    const promise = track((async () => {
      if (cancelled()) return stopped();
      if (action.facts) {
        await assertCycleAModelFactsCurrent(action.facts);
        if (cancelled()) return stopped();
        const evidence = await freshEvidence(action);
        if (cancelled()) return stopped();
        const settled = await commitActionDecision(action, body.selectedDeviceIds, body.remember, evidence, continuing);
        if (!settled.accepted && cancelled()) return stopped();
        if (settled.refresh) return await response(settled.action, settled.recommendation);
        // F00-A15 — the accepted GPU choice is irrevocable, but the model
        // work it was chained to is still cancellable: a late abort/retire
        // stops the load (no fit, no router/Pi mutation) and reports the
        // existing unavailable 409; a genuine separate model-planning
        // cancellation keeps its truthful cancelled:200.
        if (settled.accepted && cancelled()) return operation?.record.cancelRequested ? { status: 200, body: { cancelled: true } } : { status: 409, body: { error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: ui("model.unavailable") } } };
        if (hasLiveReply?.()) return replyBusy();
        if (action.settingsOnly) return { status:200, body:{cancelled:false, saved:body.remember} };
        return await complete(action.facts, evidence.devices, settled.ids, evidence.topology, evidence.ownedMemory, action.controller.signal, operation, action.remembered);
      }
      const evidence = await freshEvidence(action);
      if (cancelled()) return stopped();
      const settled = await commitActionDecision(action, body.selectedDeviceIds, body.remember, evidence, continuing);
      if (!settled.accepted && cancelled()) return stopped();
      if (settled.refresh) return await response(settled.action, settled.recommendation);
      // F00-A15 — same irrevocability for the startup-origin branch: the
      // accepted GPU choice stands; only the model browse/load is stopped
      // by a late abort/retire.
      if (settled.accepted && cancelled()) return operation?.record.cancelRequested ? { status: 200, body: { cancelled: true } } : { status: 409, body: { error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: ui("model.unavailable") } } };
      // F00-G5 — the pending action was a startup-origin decision (no model
      // file yet): the browse continues from the file chooser with the
      // settled GPU set. This is the retained backward-compatible path for
      // surfaces that answer the shared decision through the browse
      // continuation endpoint.
      return await runBrowseAfterDecision(action.controller, operation, rememberedId, hasLiveReply);
    })());
    try { return await promise; }
    catch (error) {
      // F00-A15 — post-commit errors keep the owner's original I/O outcome:
      // never re-label an accepted EIO as stale merely because the
      // controller aborted; the deliberate fatal propagation for readback
      // mismatch is retained, everything else reports the existing typed
      // unavailable 409.
      if (error?.message === "PHASE3_CYCLE_A_POSTCOMMIT_VERIFICATION_FAILED") throw error;
      if (action.accepted) return { status: 409, body: { error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: ui("model.unavailable") } } };
      if (operation?.record.cancelRequested) return expectedCancellation(operation.record, error) ? { status: 200, body: { cancelled: true } } : retainCleanupDebt(error);
      if (error?.message === "PHASE3_CYCLE_A_ACTION_STALE" || error?.message === "PHASE3_CYCLE_A_GPU_OWNER_STALE") return stale();
      if (error?.message === "PHASE3_CYCLE_A_GPU_SELECTION_INVALID") return invalid();
      return { status: 409, body: { error: { code: "LOCAL_MODEL_CONTEXT_UNAVAILABLE", message: ui("model.unavailable") } } };
    }
    finally { signal?.removeEventListener("abort", abort); controllers.delete(action.controller); if (operation) { operations.delete(operation.record.operationId); operation.record.settle(); } }
  }
  function cancelPlanning(request) {
    if (!keys(request, ["operationId", "incarnationId", "uiRevision"]) || !actionToken(request.operationId)) return Promise.resolve(invalid());
    const { operationId: requested, incarnationId: requestedIncarnation, uiRevision: requestedRevision } = request;
    if (requestedIncarnation !== incarnationId || requestedRevision !== revision()) return stale();
    const record = operations.get(requested);
    if (!record || record.operationId !== requested || record.incarnationId !== requestedIncarnation || record.uiRevision !== requestedRevision || record.finalizing) return Promise.resolve(stale());
    if (record.cancelPromise) return record.cancelPromise;
    if (record.controller.signal.aborted) return Promise.resolve(stale());
    record.cancelRequested = true; record.cancelReason = new Error("PHASE3_CYCLE_C_PLANNING_CANCELLED");
    record.cancelPromise = record.settlement.then(() => cleanupDebt ? cleanupFailed() : { status: 200, body: { cancelled: true } });
    record.controller.abort(record.cancelReason);
    return record.cancelPromise;
  }
  return Object.freeze({ waitForStartupChoice, restoreGpuIds, imagePlacement: (signal, active) => track(imagePlacement(signal, active)), beginBrowse: (...args) => track(beginBrowse(...args)), startupDecision: (...args) => track(startupDecision(...args)), continueStartupDecision: (...args) => track(continueStartupDecision(...args)), continueGpuChoice: (...args) => track(continueGpuChoice(...args)), cancelPlanning, retire, owner, incarnationId, async quiesce() { await Promise.allSettled([...pending]); if (cleanupDebt) throw cleanupDebt; } });
}
