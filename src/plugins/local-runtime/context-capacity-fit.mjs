import { extendedContexts, contextExtensionArgs } from "./context-extension.mjs";
import { impossibleWeights } from "./weight-limit.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { projectorFailure, assertPlannedProjector, withProjector } from "./projector-fit.mjs";
import { reserveFailure } from "./reserve-diagnostic.mjs";
import { reusableProfile } from "./remembered-models.mjs";
import { assessCycleAProfiles, contextMenuProfiles, projectContextProfiles } from "./profile-policy.mjs";
import {
  buildNativeArguments,
  cpBasisArgs,
  fitsBudgets,
  parseNativeFitOutput,
  parseNativeMemoryEstimate,
} from "./context-native.mjs";

const UINT32_MAX = 0xffffffff;
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const aligned = value => Number.isSafeInteger(value) && value > 0 && value <= UINT32_MAX && value % 256 === 0;
const unavailable = () => { throw new Error("LOCAL_MODEL_CONTEXT_UNAVAILABLE"); };
const progress = (observe, phase, context = null) => { try { observe?.({ phase, context }); } catch {} };

function stable(snapshot) {
  return {
    facts: snapshot.facts, projector: snapshot.projector?.key,
    devices: snapshot.devices.map(({ id, name, description, type, totalBytes }) => ({ id, name, description, type, totalBytes })),
    selectedDeviceIds: snapshot.selectedDeviceIds,
    config: snapshot.config,
    resource: snapshot.resource ? { epoch: snapshot.resource.epoch, reservationDigest: snapshot.resource.reservationDigest } : null,
  };
}

// The capacity owner supplies narrow lifecycle delegates. This helper owns
// only vendor fit/planning calculations and never receives capacity state.
export function createCapacityFit({ runFit, valid, track, assertConfig, snapshot } = {}) {
  if ([runFit, valid, track, assertConfig, snapshot].some(value => typeof value !== "function")) throw new Error("PHASE3_CYCLE_B_CAPACITY_INVALID");
  async function run({ mode, context, fitted, before, token, signal, onProgress }) {
    valid(token, signal); await assertConfig({ token, signal });
    progress(onProgress, mode === "MEASURE" ? "measuring" : "fitting", mode === "MEASURE" ? context : null);
    const args = buildNativeArguments({ facts: before.facts, devices: before.devices, selectedDeviceIds: before.selectedDeviceIds, budgets: before.budgets, projector: before.projector, mode, context, fitted });
    const output = await track(token, runFit(args, { signal })); valid(token, signal);
    return Object.freeze({ args, output });
  }
  async function fit({ mode, context, floor, before, token, signal, onProgress }) {
    const result = await run({ mode, context, fitted: { floor }, before, token, signal, onProgress });
    const parsed = parseNativeFitOutput(Buffer.from(result.output.stdout), { requestedContext: mode === "AUTO" ? before.facts.nativeContext : context, effectiveMinimum: mode === "AUTO" ? floor : context, selectedDeviceCount: before.selectedDeviceIds.length });
    return Object.freeze({ ...parsed, requestArgs: result.args, stdout: Buffer.from(result.output.stdout), stderr: result.output.stderr });
  }
  async function measure({ fitted, before, token, signal, onProgress }) {
    const result = await run({ mode: "MEASURE", context: fitted.context, fitted, before, token, signal, onProgress });
    const names = before.selectedDeviceIds.map(id => before.devices.find(device => device.id === id)?.name);
    return Object.freeze({ rows: withProjector(parseNativeMemoryEstimate(Buffer.from(result.output.stdout), names), before.projector), stdout: Buffer.from(result.output.stdout), stderr: result.output.stderr, requestArgs: result.args });
  }
  async function qualifyExact({ reuseFit, expectedProjector = reuseFit?.expectedProjector, facts, devices, selectedDeviceIds, context, stored = false, token, signal, onProgress }) {
    progress(onProgress, "checking-resources");
    // Current-primary publication path: coherent with the loaded primary's
    // selection, so it is allowed to set the auxiliary topology basis.
    const before = await snapshot({ facts, devices, selectedDeviceIds, token, signal, primaryBasis: true });
    // An absent or rejected companion is safe only before the fresh text-only fit.
    if (before.projector) assertPlannedProjector(expectedProjector, before.projector.file);
    if (!before.admission.admitted || !before.practical) unavailable();
    const cap = Math.floor(before.facts.nativeContext / 256) * 256, floor = Math.min(8192, cap);
    if (!aligned(context) || (!stored && context < floor) || (context > cap && !extendedContexts(before.facts).includes(context))) unavailable();
    // Reuse a server-side vendor plan only for the identical model, placement,
    // context and configuration. Capacity is live: revalidate before and after.
    const reuse = reuseFit?.context === context && same(reuseFit.basis, stable(before)) &&
      fitsBudgets(reuseFit.rows, before.budgets);
    const fitted = reuse ? reuseFit.fitted : await fit({ mode: "EXACT", context, floor, before, token, signal, onProgress });
    if (fitted.context !== context) unavailable();
    const estimated = reuse ? reuseFit : await measure({ fitted, before, token, signal, onProgress });
    const after = await snapshot({ facts: before.facts, devices: before.devices, selectedDeviceIds, token, signal, primaryBasis: true });
    if (!same(stable(before), stable(after)) || !after.practical || !fitsBudgets(estimated.rows, before.budgets) || !fitsBudgets(estimated.rows, after.budgets)) unavailable();
    progress(onProgress, "preparing-options");
    return Object.freeze({ ...fitted, reuseFit: { expectedProjector: after.projector?.file ?? null, context, fitted, rows: estimated.rows, basis: stable(after) }, fitArgs: Object.freeze([...fitted.fitArgs, ...contextExtensionArgs(before.facts, context), ...cpBasisArgs(before.devices, selectedDeviceIds)]), qualification: Object.freeze({ rows: estimated.rows, snapshot: after, basis: "CP" }) });
  }
  async function planProfiles({ facts, devices, selectedDeviceIds, topology, ownedMemory, signal, token, onProgress, remembered } = {}) {
    progress(onProgress, "checking-resources");
    const initial = await snapshot({ facts, devices, selectedDeviceIds, token, signal });
    const result = (profiles, state = initial) => Object.freeze({ expectedProjector: state.projector?.file ?? null, admission: state.admission, profiles, basis: "CP", facts: state.facts, devices: state.devices, selectedDeviceIds: Object.freeze([...selectedDeviceIds]), topology: state.topology, ownedMemory: state.ownedMemory });
    if (!initial.admission.admitted) return result(assessCycleAProfiles({ facts: initial.facts }).profiles);
    if (impossibleWeights(initial.facts, initial.ram?.totalBytes, initial.devices)) {
      throw Object.assign(new Error("LOCAL_MODEL_TOO_LARGE"), {code:"LOCAL_MODEL_TOO_LARGE"});
    }
    const saved = reusableProfile(remembered, initial);
    if (saved) return { ...result([saved]), rememberedProfile: saved.id };
    const cap = Math.floor(initial.facts.nativeContext / 256) * 256, floor = Math.min(8192, cap);
    // Non-practical at entry (no native fit runs) keeps the baseline
    // zero-context catalogue; a native no-fit below is the typed insufficiency.
    if (!initial.practical || cap < 256) {
      const empty = result(projectContextProfiles(0));
      return !initial.practical
        ? { ...empty, insufficientMemory: true } : empty;
    }
    let current = await fit({ mode: "AUTO", context: initial.facts.nativeContext, floor, before: initial, token, signal, onProgress });
    let context = Math.floor(current.context / 256) * 256;
    if (context < floor || context > cap) unavailable();
    if (context !== current.context) current = await fit({ mode: "EXACT", context, floor, before: initial, token, signal, onProgress });
    const cache = new Map();
    const measureContext = async (candidate, fitted = undefined) => {
      if (cache.has(candidate)) return cache.get(candidate);
      const before = await snapshot({ facts: initial.facts, devices: initial.devices, selectedDeviceIds, token, signal });
      if (!same(stable(initial), stable(before)) || !before.practical) unavailable();
      const fitResult = fitted ?? await fit({ mode: "EXACT", context: candidate, floor, before, token, signal, onProgress });
      if (fitResult.context !== candidate) unavailable();
      const estimated = await measure({ fitted: fitResult, before, token, signal, onProgress });
      const after = await snapshot({ facts: initial.facts, devices: initial.devices, selectedDeviceIds, token, signal });
      if (!same(stable(initial), stable(after)) || !after.practical) unavailable();
      const measured = Object.freeze({ context: candidate, fitted: fitResult, rows: estimated.rows, available: fitsBudgets(estimated.rows, before.budgets) && fitsBudgets(estimated.rows, after.budgets) });
      cache.set(candidate, measured); return measured;
    };
    let maximum;
    for (;;) {
      const measured = await measureContext(context, current);
      if (measured.available) { maximum = measured; break; }
      if (context === floor) break;
      context = Math.max(floor, Math.floor(context / 2 / 256) * 256); current = undefined;
    }
    if (!maximum) throw Object.assign(new Error("LOCAL_MODEL_CONTEXT_UNAVAILABLE"), { code: "LOCAL_MODEL_MEMORY_INSUFFICIENT" });
    // Native AUTO can stop at the context floor to keep layers on the GPU.
    // In a split fit, ask the same vendor for fixed sizes; never prescribe
    // layer counts or credit RAM without measuring both budgets.
    const hybrid = rows => selectedDeviceIds.length > 0 &&
      rows.some(row => row.name === "Host" && row.contextMiB > 0 && row.modelMiB > 0);
    // Try the model limit first, then bisect in the native 256-token
    // quantum. Reuse earlier measurements, including failed larger fits.
    // A failed optional probe cannot invalidate an already measured fit.
    // With no layers placed on a single GPU, ask llama.cpp for memory
    // estimates using its original placement. Probes are not load receipts.
    const placement = maximum.fitted;
    const reuse = selectedDeviceIds.length === 1 && placement.gpuLayers === 0 &&
      placement.tensorSplit === undefined && placement.overrideTensor === undefined;
    const probe = async (candidate, confirm = false) => {
      try {
        if (confirm || !reuse || cache.has(candidate)) return await measureContext(candidate);
        const { rows } = await measure({ fitted: { ...placement, context: candidate }, before: initial, token, signal, onProgress });
        const estimate = { context: candidate, rows, available: fitsBudgets(rows, initial.budgets), provisional: true };
        cache.set(candidate, estimate);
        return estimate;
      }
      catch (error) {
        valid(token, signal);
        if (projectorFailure(error) || !["PHASE3_CYCLE_B_FIT_FAILED", "PHASE3_CYCLE_B_FIT_OUTPUT_INVALID",
          "PHASE3_CYCLE_B_MEMORY_ESTIMATE_INVALID"].includes(error.message)) throw error;
        return { available: false };
      }
    };
    let upper = cap;
    for (const measured of cache.values()) {
      if (!measured.available && measured.context > maximum.context)
        upper = Math.min(upper, measured.context - 256);
    }
    if (maximum.context < upper) {
      const largest = await probe(upper);
      if (largest.available) maximum = largest;
      else upper -= 256;
      while (maximum.context < upper) {
        const middle = maximum.context + Math.ceil((upper - maximum.context) / 512) * 256;
        const measured = await probe(middle);
        if (measured.available) maximum = measured;
        else upper = middle - 256;
      }
    }
    // Refit the winning estimate, never publish a speculative placement.
    // If placement changed or failed, retain fully verified smaller fits.
    const candidates = [...cache.values()].filter(item => item.available).sort((a,b) => b.context - a.context);
    let final;
    maximum = undefined;
    for (let item of candidates) {
      if (final && !fitsBudgets(item.rows, final.budgets)) continue;
      if (item.provisional) {
        cache.delete(item.context);
        item = await probe(item.context, true);
        if (!item.available) continue;
        final = undefined;
      }
      final ??= await snapshot({ facts: initial.facts, devices: initial.devices, selectedDeviceIds, token, signal });
      if (!same(stable(initial), stable(final)) || !final.practical) unavailable();
      if (fitsBudgets(item.rows, final.budgets)) { maximum = item; break; }
    }
    if (!maximum) throw Object.assign(new Error("LOCAL_MODEL_CONTEXT_UNAVAILABLE"), { code: "LOCAL_MODEL_MEMORY_INSUFFICIENT" });
    // Derive the menu from the measured ceiling. A choice is not a load
    // receipt: qualifyExact still fits and measures the actual selection.
    const choices = contextMenuProfiles(maximum.context);
    // Only offer fixed extensions after an exact fit and memory measurement.
    // The native winner remains Auto and its reuse receipt is unchanged.
    if (maximum.context === cap) for (const size of extendedContexts(initial.facts)) {
      const measured = await probe(size, true);
      if (!measured.available || !fitsBudgets(measured.rows, final.budgets)) break;
      choices.splice(choices.length - 1, 0, { id: `fixed-${size}`, context: size });
    }
    const profiles = choices.map(({ id, context }) => {
      const prior = cache.get(context);
      const evidence = prior && !prior.provisional ? prior : maximum;
      const available = evidence.available && fitsBudgets(evidence.rows, final.budgets);
      return Object.freeze({ id, context, available,
        ...(available && hybrid(evidence.rows) ? { usesSystemRam: true } : {}) });
    });
    progress(onProgress, "preparing-options");
    return { ...result(profiles, final), reuseFit: { expectedProjector: final.projector?.file ?? null, ...maximum, basis: stable(final) } };
  }
  async function recheck({ qualification, expectedProjector, facts, devices, selectedDeviceIds, context, basis, stage, signal, token } = {}) {
    // Current-primary recheck path: coherent with the loaded primary's
    // selection, so it is allowed to keep the auxiliary topology basis.
    const observe = () => snapshot({ facts, devices, selectedDeviceIds, token, signal, primaryBasis: true });
    let current = await observe();
    // A shared backend can retain temporary warm-up buffers. Re-observe
    // *all* inputs once at the boundary; never retry the load or lower the reserve.
    if (basis === "CP" && stage === "POST_LOAD" && !current.practical &&
        current.admission.admitted && current.ram?.sharedStartupBytes > 0 && selectedDeviceIds?.length) {
      await delay(2000, undefined, { signal });
      current = await observe();
    }
    if (current.projector) assertPlannedProjector(expectedProjector, current.projector.file);
    if (!current.admission.admitted || (basis === "CP" && (!aligned(context) || (stage === "PRE_LOAD" && !qualification)))) unavailable();
    if (qualification?.snapshot) assertPlannedProjector(qualification.snapshot.projector?.file ?? null, current.projector?.file);
    if (qualification?.snapshot && qualification.snapshot.projector?.key !== current.projector?.key) unavailable();
    if (basis === "CP" && stage === "PRE_LOAD" && !fitsBudgets(qualification.rows, current.budgets)) unavailable();
    if (basis === "CP" && stage === "POST_LOAD") {
      const host = current.ram.freeBytes >= current.budgets.ram.reserve + current.budgets.ram.topologyAllowance;
      if (!host) throw reserveFailure(current);
    }
    if (stage !== "IDENTITY" && !current.practical) unavailable();
    return current;
  }
  // Auxiliary specialist decoder fit (CAPACITY_BINDING C3): the same existing
  // run/fit/measure machinery over an explicitly constructed immutable
  // CPU-only before input.  No primary snapshot callback, chat-admission
  // resource path, planProfiles or budget override of a primary basis.
  async function prepareDecoder({ facts, totalRamBytes, hostBudget, minimumContext, maximumContext, token, signal } = {}) {
    valid(token, signal);
    if (!Number.isSafeInteger(totalRamBytes) || totalRamBytes < 1 || !Number.isSafeInteger(hostBudget) || hostBudget < 0) unavailable();
    const nativeCeiling = Math.floor(facts.nativeContext / 256) * 256;
    const floor = Math.min(8192, nativeCeiling);
    if (!aligned(minimumContext) || !aligned(maximumContext) || minimumContext !== floor || maximumContext > nativeCeiling || minimumContext > maximumContext) unavailable();
    const before = Object.freeze({
      facts,
      devices: Object.freeze([]),
      selectedDeviceIds: Object.freeze([]),
      budgets: Object.freeze({ host: hostBudget, ram: Object.freeze({ totalBytes: totalRamBytes }) }),
    });
    const auto = await fit({ mode: "AUTO", context: facts.nativeContext, floor, before, token, signal });
    // CPU-only result: neither the -ngl nor any device tensor spelling
    // authorizes GPU offload for the auxiliary decoder fit.
    if (![0, -1].includes(auto.gpuLayers) || auto.tensorSplit !== undefined || auto.overrideTensor !== undefined) unavailable();
    const context = Math.min(Math.floor(auto.context / 256) * 256, maximumContext);
    if (context < floor) unavailable();
    let selected = auto;
    if (context !== auto.context) {
      selected = await fit({ mode: "EXACT", context, floor, before, token, signal });
      if (selected.context !== context) unavailable();
    }
    const estimated = await measure({ fitted: selected, before, token, signal });
    const host = estimated.rows.find(row => row.name === "Host");
    if (!host || host.upperBytes <= 0 || host.upperBytes > hostBudget) unavailable();
    return Object.freeze({ context, coreEstimateBytes: host.upperBytes });
  }
  return Object.freeze({ planProfiles, qualifyExact, recheck, prepareDecoder });
}
