import { needsMappedWeights } from "./gpu-facts.mjs";
import { duringStartupLoad } from "./startup-readahead.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { parseStoredBasis } from "./context-native.mjs";
import { normalizeExecutionConfig } from "./execution-config.mjs";

const fail = (code) => { throw new Error(code); };
// Loading includes reading multi-gigabyte weights and native GPU initialization.
// Keep a bounded load budget distinct from the short unload budget; cancellation
// and native terminal failures still settle immediately.
const LOAD_TIMEOUT_MS = 180000;
const liveStates = new Set(["loaded", "sleeping", "loading"]);
const activeStates = new Set(["loaded", "sleeping", "loading", "downloading"]);
const vendorStates = new Set(["downloading", "downloaded", "unloaded", "loading", "loaded", "sleeping"]);
const checkSignal = (signal) => { if (signal?.aborted) throw signal.reason || new Error("PHASE3_CYCLE_B_RETIRED"); };
const pause = (ms, signal) => new Promise((done, reject) => {
  checkSignal(signal);
  const finish = () => { signal?.removeEventListener("abort", abort); done(); };
  const timer = setTimeout(finish, ms);
  const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(signal.reason || new Error("PHASE3_CYCLE_B_RETIRED")); };
  signal?.addEventListener("abort", abort, { once: true });
});

// Only the already validated native fit vector is transported into llama's
// public preset input. This adapter neither fits nor chooses model placement.
export function candidatePresetFields({ candidate, aliasHandle }) {
  const args = candidate?.fitArgs;
  if (!/^mira-local-[a-f0-9]{24}$/.test(candidate?.routerId || "") || !Array.isArray(args) || args[0] !== "--ctx-size" || args[1] !== String(candidate.context) || args[2] !== "--n-gpu-layers" || !/^(?:-1|0|[1-9][0-9]*)$/.test(args[3] || "") || !Array.isArray(candidate.deviceNames)) fail("PHASE3_CYCLE_B_PRESET_INVALID");
  const fields = [["model", aliasHandle?.modelPath], ["ctx-size", args[1]], ["n-gpu-layers", args[3]], ["device", candidate.deviceNames.length ? candidate.deviceNames.join(",") : "none"], ["fit", "false"], ["cache-type-k", "q8_0"], ["cache-type-v", "q8_0"]];
  if (candidate.recovery?.devices.some(device => candidate.devices.includes(device.id) && needsMappedWeights(device)))
    fields.push(["load-mode", "mmap"]);
  if (aliasHandle.projectorPath) fields.push(["mmproj", aliasHandle.projectorPath]);
  let index = 4;
  for (const [flag, key] of [["--tensor-split", "tensor-split"], ["--override-tensor", "override-tensor"]]) if (args[index] === flag) { fields.push([key, args[index + 1]]); index += 2; }
  let basis;
  try { basis = parseStoredBasis(args); } catch { fail("PHASE3_CYCLE_B_PRESET_INVALID"); }
  // parseStoredBasis has allowlisted the complete suffix, including old receipts.
  if (basis === "CP") for (; index < args.length; index += 2) fields.push([args[index].slice(2), args[index + 1]]);
  if (index !== args.length || fields.some(([, value]) => typeof value !== "string" || !value || /[\r\n\0;#]/.test(value))) fail("PHASE3_CYCLE_B_PRESET_INVALID");
  if (candidate.v === 3) {
    const execution = normalizeExecutionConfig(candidate.execution), acceleration = execution.acceleration;
    fields.push(["spec-type", acceleration.mechanism]);
    if (acceleration.mechanism === "ngram-simple" && execution.v === 1) fields.push(["spec-ngram-simple-size-n", String(acceleration.n)], ["spec-ngram-simple-size-m", String(acceleration.m)], ["spec-ngram-simple-min-hits", String(acceleration.minHits)]);
  } else if (candidate.v !== undefined && candidate.v !== 1 && candidate.v !== 2) fail("PHASE3_CYCLE_B_PRESET_INVALID");
  return fields;
}

export function serializeCandidatePreset(input) {
  return Buffer.from(`[${input.candidate.routerId}]\n${candidatePresetFields(input).map(([key, value]) => `${key}=${value}`).join("\n")}\n`, "utf8");
}

export async function stageCandidatePreset({ dataRoot, candidate, aliasHandle, signal, fileOps = { atomicReplaceFile, readFile } }) {
  checkSignal(signal);
  const path = join(dataRoot, "local-runtime/models.ini"), bytes = serializeCandidatePreset({ candidate, aliasHandle });
  await fileOps.atomicReplaceFile(path, bytes, { signal });
  try { if (!Buffer.from(await fileOps.readFile(path)).equals(bytes)) fail("PHASE3_CYCLE_B_PRESET_READBACK_FAILED"); }
  catch (error) { error.presetReplaced = true; throw error; }
  return Object.freeze({ path, bytes });
}

export async function stageEmptyPreset({ dataRoot, signal, fileOps = { atomicReplaceFile, readFile } }) {
  checkSignal(signal);
  const path = join(dataRoot, "local-runtime/models.ini"), bytes = Buffer.alloc(0);
  await fileOps.atomicReplaceFile(path, bytes, { signal });
  if (!Buffer.from(await fileOps.readFile(path)).equals(bytes)) fail("PHASE3_CYCLE_C_EMPTY_PRESET_READBACK_FAILED");
  return Object.freeze({ path, bytes });
}

export function assertRouterIdentityOwnership({ candidate, rows, selection, journal }) {
  if (!/^[a-f0-9]{64}$/.test(candidate?.qualifiedSelectionDigest || "") || candidate.routerId !== `mira-local-${candidate.qualifiedSelectionDigest.slice(0, 24)}` || !Array.isArray(rows)) fail("LOCAL_ROUTER_ID_COLLISION");
  const matches = rows.filter((row) => row.id === candidate.routerId);
  if (matches.length > 1) fail("LOCAL_ROUTER_ID_COLLISION");
  if (!matches.length) return;
  const owners = [selection, journal?.candidate].filter((value) => value?.routerId === candidate.routerId);
  if (!owners.length || owners.some((owner) => owner.qualifiedSelectionDigest !== candidate.qualifiedSelectionDigest)) fail("LOCAL_ROUTER_ID_COLLISION");
}

export function assertCandidateCatalogue({ rows, candidate, aliasHandle, requireLoaded = false }) {
  catalogueMap(rows);
  const matches = rows.filter((row) => row.id === candidate.routerId);
  if (matches.length !== 1) fail("PHASE3_CYCLE_B_CATALOGUE_MISMATCH");
  const row = matches[0], args = row.status?.args, preset = row.status?.preset;
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string") || typeof preset !== "string") fail("PHASE3_CYCLE_B_CATALOGUE_MISMATCH");
  if (!preset.startsWith(`[${candidate.routerId}]\n`)) fail("PHASE3_CYCLE_B_CATALOGUE_MISMATCH");
  for (const [key, value] of candidatePresetFields({ candidate, aliasHandle })) {
    const positions = args.flatMap((arg, index) => arg === `--${key}` ? [index] : []);
    if (positions.length !== 1 || args[positions[0] + 1] !== value) fail("PHASE3_CYCLE_B_CATALOGUE_MISMATCH");
    const lines = preset.split("\n").filter((line) => line.startsWith(`${key} = `));
    if (lines.length !== 1 || lines[0] !== `${key} = ${value}`) fail("PHASE3_CYCLE_B_CATALOGUE_MISMATCH");
  }
  const allowed = new Set(candidatePresetFields({ candidate, aliasHandle }).map(([key]) => `--${key}`));
  for (const flag of ["--tensor-split", "--override-tensor", "--parallel", "--batch-size", "--ubatch-size", "--flash-attn", "--split-mode", "--main-gpu"]) if (!candidate.fitArgs.includes(flag) && args.includes(flag)) fail("PHASE3_CYCLE_B_CATALOGUE_MISMATCH");
  for (const arg of args) if ((arg.startsWith("--spec-") || arg.startsWith("--rope-") || arg.startsWith("--yarn-") || arg === "--mmproj" || arg === "--load-mode") && !allowed.has(arg)) fail("PHASE3_CYCLE_B_CATALOGUE_MISMATCH");
  if (requireLoaded && (!["loaded", "sleeping"].includes(row.status.value) || row.meta?.n_ctx !== candidate.context)) fail("PHASE3_CYCLE_B_CONTEXT_MISMATCH");
  return row;
}

export async function reloadCandidate({ router, candidate, aliasHandle, signal }) {
  checkSignal(signal);
  const rows = await router.reloadModels({ signal });
  await observeOwnedModels({ router: { models: async () => rows }, owned: [{ candidate, aliasHandle }], signal });
  return assertCandidateCatalogue({ rows, candidate, aliasHandle });
}

export async function unloadPrevious({ router, previous, signal }) {
  if (!previous) return;
  checkSignal(signal);
  await router.unload({ model: previous.routerId }, { signal });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    checkSignal(signal);
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))].filter(Boolean));
    const rows = await router.models({ signal: bounded }); catalogueMap(rows);
    const row = rows.find((item) => item.id === previous.routerId);
    if (!row || !liveStates.has(row.status?.value)) return;
    await pause(Math.min(100, Math.max(0, deadline - Date.now())), signal);
  }
  fail("PHASE3_CYCLE_B_UNLOAD_TIMEOUT");
}

export async function settleCandidate({ router, candidate, aliasHandle, signal }) {
  checkSignal(signal);
  await router.load({ model: candidate.routerId }, { signal });
  const deadline = Date.now() + LOAD_TIMEOUT_MS;
  while (Date.now() < deadline) {
    checkSignal(signal);
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))].filter(Boolean));
    const rows = await router.models({ signal: bounded }); catalogueMap(rows);
    const row = assertCandidateCatalogue({ rows, candidate, aliasHandle });
    if (["loaded", "sleeping"].includes(row.status.value)) return assertCandidateCatalogue({ rows, candidate, aliasHandle, requireLoaded: true });
    if (row.status.failed) fail("PHASE3_CYCLE_B_LOAD_FAILED");
    await pause(Math.min(100, Math.max(0, deadline - Date.now())), signal);
  }
  fail("PHASE3_CYCLE_B_LOAD_TIMEOUT");
}

function catalogueMap(rows) {
  if (!Array.isArray(rows)) fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
  const map = new Map();
  for (const row of rows) {
    const status = row?.status;
    if (!row || typeof row.id !== "string" || !row.id || map.has(row.id) || !status || typeof status !== "object" || !vendorStates.has(status.value) || !Array.isArray(status.args) || !status.args.every((arg) => typeof arg === "string") || (Object.hasOwn(status, "preset") && typeof status.preset !== "string")) fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
    const failed = Object.hasOwn(status, "failed"), exit = Object.hasOwn(status, "exit_code");
    if ((failed || exit) && !(status.failed === true && status.value === "unloaded" && Number.isSafeInteger(status.exit_code) && status.exit_code !== 0)) fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
    map.set(row.id, row);
  }
  return map;
}

export async function observeOwnedModels({ router, owned = [], signal }) {
  checkSignal(signal);
  const rows = await router.models({ signal }), map = catalogueMap(rows);
  const ids = new Set();
  for (const item of owned) {
    const candidate = item?.candidate ?? item;
    if (!candidate?.routerId || ids.has(candidate.routerId)) fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
    ids.add(candidate.routerId);
    const row = map.get(candidate.routerId);
    if (row && activeStates.has(row.status.value) && !item.aliasHandle) fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
    if (row && item.aliasHandle) assertCandidateCatalogue({ rows, candidate, aliasHandle: item.aliasHandle, requireLoaded: false });
  }
  for (const row of rows) if (!ids.has(row.id) && activeStates.has(row.status.value)) fail("PHASE3_CYCLE_C_UNKNOWN_MODEL_ACTIVE");
  return Object.freeze({ rows, byId: map });
}

// A qualified-selection digest identifies the semantic model choice, not its
// complete native basis.  The router can therefore have one row whose ID is
// shared by an old representation and a CP representation.  Resolve that row
// only against handles this incarnation already owns; never adopt a handle
// from the row itself.
export async function observePhysicalOwned({ router, owned = [], representations = [], signal }) {
  checkSignal(signal);
  const groups = new Map();
  for (const item of owned) {
    const candidate = item?.candidate ?? item;
    if (!candidate?.routerId || !/^[a-f0-9]{64}$/.test(candidate.qualifiedSelectionDigest || "")) fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
    const prior = groups.get(candidate.routerId);
    if (prior && prior.qualifiedSelectionDigest !== candidate.qualifiedSelectionDigest) fail("LOCAL_ROUTER_ID_COLLISION");
    if (!prior) groups.set(candidate.routerId, candidate);
  }
  const rows = await router.models({ signal });
  catalogueMap(rows);
  const resolved = new Map();
  for (const [routerId, semantic] of groups) {
    const row = rows.find((entry) => entry.id === routerId);
    const matches = representations.filter((item) => {
      const candidate = item?.candidate ?? item;
      if (!candidate || candidate.routerId !== routerId || candidate.qualifiedSelectionDigest !== semantic.qualifiedSelectionDigest || !item?.aliasHandle) return false;
      try { assertCandidateCatalogue({ rows, candidate, aliasHandle: item.aliasHandle }); return true; } catch { return false; }
    });
    const distinct = matches.filter((item, index) => !matches.slice(0, index).some((other) => other.aliasHandle === item.aliasHandle && JSON.stringify(other.candidate.fitArgs) === JSON.stringify(item.candidate.fitArgs) && other.candidate.context === item.candidate.context));
    if (distinct.length > 1) fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
    if (row && activeStates.has(row.status.value) && distinct.length !== 1) fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
    resolved.set(routerId, distinct[0] ? { candidate: distinct[0].candidate, aliasHandle: distinct[0].aliasHandle } : { candidate: semantic, aliasHandle: undefined });
  }
  const observation = await observeOwnedModels({ router: { models: async () => rows }, owned: [...resolved.values()], signal });
  return Object.freeze({ ...observation, resolved });
}

const waitForState = async ({ router, candidate, aliasHandle, signal, wantLoaded }) => {
  const deadline = Date.now() + (wantLoaded ? LOAD_TIMEOUT_MS : 15000);
  while (Date.now() < deadline) {
    checkSignal(signal);
    const observation = await observeOwnedModels({ router, owned: [{ candidate, aliasHandle }], signal: AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))].filter(Boolean)) });
    const row = observation.byId.get(candidate.routerId);
    if (wantLoaded) {
      if (row && ["loaded", "sleeping"].includes(row.status.value)) return assertCandidateCatalogue({ rows: observation.rows, candidate, aliasHandle, requireLoaded: true });
      if (!row || row.status.value === "unloaded") return row ?? null;
    } else if (!row || row.status.value === "unloaded") return null;
    await pause(Math.min(100, Math.max(1, deadline - Date.now())), signal);
  }
  fail(wantLoaded ? "PHASE3_CYCLE_C_LOAD_TIMEOUT" : "PHASE3_CYCLE_C_UNLOAD_TIMEOUT");
};

export async function ensureOwnedUnloaded({ router, candidate, aliasHandle, signal, onUnload }) {
  const observed = await observeOwnedModels({ router, owned: [{ candidate, aliasHandle }], signal });
  const row = observed.byId.get(candidate.routerId);
  if (!row || row.status.value === "unloaded") return null;
  if (!aliasHandle) fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
  if (!["loaded", "sleeping", "loading"].includes(row.status.value)) fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
  onUnload?.(true);
  try {
    try { await router.unload({ model: candidate.routerId }, { signal }); } catch {}
    return await waitForState({ router, candidate, aliasHandle, signal, wantLoaded: false });
  } finally { onUnload?.(false); }
}

export async function ensureOwnedLoaded({ router, candidate, aliasHandle, signal, warm }) {
  if (!aliasHandle) fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
  const initial = await observeOwnedModels({ router, owned: [{ candidate, aliasHandle }], signal });
  let row = initial.byId.get(candidate.routerId);
  if (row && ["loaded", "sleeping"].includes(row.status.value)) {
    return assertCandidateCatalogue({ rows: initial.rows, candidate, aliasHandle, requireLoaded: true });
  }
  if (row?.status.value === "loading") {
    row = await waitForState({ router, candidate, aliasHandle, signal, wantLoaded: true });
    if (row && ["loaded", "sleeping"].includes(row.status.value)) return row;
  }
  if (!row || row.status.value !== "unloaded") fail("PHASE3_CYCLE_C_ROUTER_AMBIGUOUS");
  // A lost response can follow an accepted command. Reconcile the actual
  // catalogue as before, but don't launch speculative work on an uncertain send.
  let reader = warm;
  try { await router.load({ model: candidate.routerId }, { signal }); }
  catch { reader = undefined; }
  row = await duringStartupLoad(reader, aliasHandle, signal, () =>
    waitForState({ router, candidate, aliasHandle, signal, wantLoaded: true }));
  if (!row || !["loaded", "sleeping"].includes(row.status.value)) fail("PHASE3_CYCLE_C_LOAD_FAILED");
  return row;
}
