import { sharesHostMemory } from "./gpu-facts.mjs";
import { createHash } from "node:crypto";
import { mkdir as nodeMkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile, durableUnlink } from "../../lib/atomic-file.mjs";

const GiB = 1024 ** 3;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const sorted = (values) => [...new Set(values)].sort();
const validDevices = (devices) => Array.isArray(devices) && devices.every((device) => device && typeof device.id === "string" && device.id && typeof device.name === "string" && typeof device.description === "string" && Number.isSafeInteger(device.freeBytes) && Number.isSafeInteger(device.totalBytes) && device.freeBytes >= 0 && device.totalBytes > 0) && new Set(devices.map((device) => device.id)).size === devices.length;
const fail = (code) => { throw new Error(code); };

// Image placement only. Chat uses llama.cpp’s native GPU target.
export const deviceReserveBytes = (totalBytes) => Math.max(Math.round(1.5 * GiB), Math.min(Math.round(3 * GiB), Math.round(totalBytes * .08)));

export function recommendGpuSet(devices, explicitIds) {
  if (!validDevices(devices)) fail("PHASE3_CYCLE_A_GPU_INVALID");
  const known = new Set(devices.map((device) => device.id));
  if (Array.isArray(explicitIds) && explicitIds.length && explicitIds.every((id) => known.has(id))) return sorted(explicitIds);
  if (devices.length <= 1) return devices.map((device) => device.id);
  // ggml type 2 is integrated: shared system RAM is not dedicated VRAM.
  // As in llama.cpp, prefer discrete GPUs unless the user explicitly chose.
  const dedicated = devices.filter(device => !sharesHostMemory(device));
  if (dedicated.length) devices = dedicated;
  const largest = Math.max(...devices.map((device) => device.totalBytes)); const freest = Math.max(...devices.map((device) => device.freeBytes));
  const qualified = devices.filter((device) => device.totalBytes >= Math.max(4 * GiB, largest * .5) && device.freeBytes >= Math.max(4 * GiB, freest * .5));
  return (qualified.length ? qualified : [...devices].sort((a, b) => b.freeBytes - a.freeBytes || b.totalBytes - a.totalBytes || a.id.localeCompare(b.id)).slice(0, 1)).sort((a, b) => b.freeBytes - a.freeBytes || b.totalBytes - a.totalBytes || a.id.localeCompare(b.id)).map((device) => device.id);
}

// The canonical no-remember form — exactly the bytes a `remember: false`
// commit writes; the selected subset then lives only in the incarnation.
const NOT_REMEMBERED_BYTES = Buffer.from('{"v":1,"remember":false}\n');

export function canonicalPreferenceBytes({ devices, selectedDeviceIds, remember }) {
  if (!validDevices(devices)) fail("PHASE3_CYCLE_A_GPU_INVALID");
  if (remember === false) return NOT_REMEMBERED_BYTES;
  const selected = sorted(selectedDeviceIds); const known = new Set(devices.map((device) => device.id));
  if (remember !== true || !selected.length || !selected.every((id) => known.has(id))) fail("PHASE3_CYCLE_A_GPU_SELECTION_INVALID");
  const inventory = [...devices].sort((a, b) => a.id.localeCompare(b.id)).map(({ id, name, description, totalBytes, freeBytes }) => ({ id, name, description, totalBytes, freeBytes }));
  return Buffer.from(`${JSON.stringify({ v: 1, remember: true, inventory, selected })}\n`);
}

// F00-A01/A04/A05 — startup evaluation of a persisted Remember selection.
// The fresh vendor device read is the only hardware authority: the saved
// inventory may identify which devices were selected, but every selected
// device is re-validated against the current facts. The selection is
// settled without a prompt only when each selected id still exists (not
// replaced), the saved entry still describes the same physical device
// (name/description/capacity). Leave transient GPU usage to native fitting.
// Otherwise the chooser is forced and the saved
// ids are never substituted. The saved freeBytes snapshot is not compared.
export function evaluateRememberedStartupSelection(bytes, devices) {
  if (!validDevices(devices)) return Object.freeze({ selected: null, reason: "INVALID" });
  let preference;
  try { preference = JSON.parse(Buffer.from(bytes).toString("utf8")); } catch { return Object.freeze({ selected: null, reason: "INVALID" }); }
  if (!preference || preference.v !== 1 || preference.remember !== true || !Array.isArray(preference.selected) || !preference.selected.length
    || new Set(preference.selected).size !== preference.selected.length) return Object.freeze({ selected: null, reason: "NOT_REMEMBERED" });
  if (!Array.isArray(preference.inventory)) return Object.freeze({ selected: null, reason: "INVALID" });
  // F00-A04 (J4A-003) — the persisted inventory is trusted only when it is
  // structurally canonical: exactly the five canonical fields, well-formed
  // values, and no duplicated device identity. A duplicate or malformed
  // entry fails closed to the chooser instead of silently settling the
  // remembered selection.
  const saved = new Map();
  for (const item of preference.inventory) {
    const canonical = item && typeof item === "object" && !Array.isArray(item)
      && Object.keys(item).length === 5
      && typeof item.id === "string" && item.id
      && typeof item.name === "string" && item.name
      && typeof item.description === "string"
      && Number.isSafeInteger(item.totalBytes) && item.totalBytes > 0
      && Number.isSafeInteger(item.freeBytes) && item.freeBytes >= 0;
    if (!canonical || saved.has(item.id)) return Object.freeze({ selected: null, reason: "INVALID" });
    saved.set(item.id, item);
  }
  const current = new Map(devices.map((device) => [device.id, device]));
  for (const id of preference.selected) {
    const fresh = current.get(id);
    if (!fresh) return Object.freeze({ selected: null, reason: "REPLACED" });
    const prior = saved.get(id);
    if (!prior || prior.name !== fresh.name || prior.description !== fresh.description || prior.totalBytes !== fresh.totalBytes) return Object.freeze({ selected: null, reason: "CAPACITY_CHANGED" });
  }
  return Object.freeze({ selected: sorted(preference.selected), reason: null });
}

export function validateRememberedGpuSelection(bytes, devices) {
  return evaluateRememberedStartupSelection(bytes, devices).selected;
}

// A recommendation is not a reservation. Only inventory changes require
// another choice; llama.cpp checks current capacity when fitting the model.
function inventoryChanged(displayed, fresh) {
  if (!validDevices(displayed) || !validDevices(fresh) || displayed.length !== fresh.length) return true;
  const now = new Map(fresh.map((device) => [device.id, device]));
  for (const old of displayed) { const current = now.get(old.id); if (!current || current.name !== old.name || current.description !== old.description || current.totalBytes !== old.totalBytes) return true; }
  return false;
}

// v1 was machine-wide: never turn it into permission for an arbitrary model.
// Use the existing atomic owner, including its generation and quarantine fences.
export function modelGpuChoices(bytes) {
  if (!bytes) return {};
  try {
    const record = JSON.parse(bytes.toString());
    if (record?.v === 2 && record.models && typeof record.models === "object" && !Array.isArray(record.models))
      return record.models;
  } catch { /* Damaged preferences need a fresh choice. */ }
  return {};
}

function savedChoice(bytes, devices, modelKey, hidden) {
  if (!bytes) return null;
  if (!modelKey) return validateRememberedGpuSelection(bytes, devices);
  return validateModelChoice(modelGpuChoices(bytes)[modelKey], devices, hidden);
}

export function validateModelChoice(entry, devices, excluded) {
  if (!entry) return null;
  // #800 hides Vulkan adapters on CUDA hosts. Project a valid legacy
  // preference onto that same family without adding cards or rewriting it.
  if (excluded?.length && validDevices(entry.inventory) && entry.inventory.length > devices.length) {
    if (!validateRememberedGpuSelection(Buffer.from(JSON.stringify(entry)), entry.inventory)) return null;
    // Only discard adapters still observed by this probe, never missing hardware.
    const hidden = new Set(entry.inventory.filter(old => excluded.some(d =>
      d.id === old.id && d.name === old.name && d.description === old.description)).map(d => d.id));
    entry = { ...entry, inventory: entry.inventory.filter(d => !hidden.has(d.id)),
      selected: entry.selected.filter(id => !hidden.has(id)) };
  }
  const ids = validateRememberedGpuSelection(Buffer.from(JSON.stringify(entry)), devices);
  return ids && !inventoryChanged(entry.inventory, devices) ? ids : null;
}

function updatedChoices(bytes, modelKey, choice, remember) {
  if (!modelKey) return choice;
  if (!/^[a-f0-9]{64}$/.test(modelKey)) fail("PHASE3_CYCLE_A_GPU_SELECTION_INVALID");
  const models = modelGpuChoices(bytes);
  if (remember) models[modelKey] = JSON.parse(choice);
  else delete models[modelKey];
  return Buffer.from(JSON.stringify({v:2, models}) + "\n");
}

// F00-A04/A15 — physical cleanup debt: a pre-existing quarantine marker
// left by an earlier failed transaction. Existence is the fence: while the
// marker is present a remembered selection is not trusted at startup
// (fail-closed chooser), and the marker lifts only when a later commit is
// proven (durable write + verified readback). The marker content is
// diagnostic evidence only. The COMMIT_POINT owner never writes a marker of
// its own — a post-accept failure is the owner's original I/O outcome, not a
// new quarantine. Same marker-file mechanism family as the cycle-A
// runtime's containment.debt marker.
export function createGpuPreferenceOwner({ dataRoot, read = readFile, write = atomicReplaceFile, remove = durableUnlink, mkdir: mkdirCall = nodeMkdir } = {}) {
  const path = join(dataRoot, "gpu-selection.json"); const debtPath = join(dataRoot, "gpu-selection.debt"); let generation = 0; let debt = false; let tail = Promise.resolve();
  const snapshot = async () => { try { const bytes = Buffer.from(await read(path)); return { bytes, basis: digest(bytes), generation }; } catch (error) { if (error?.code === "ENOENT") return { bytes: null, basis: "ABSENT", generation }; throw error; } };
  const debtMarkerPresent = async () => { try { await read(debtPath); return true; } catch (error) { if (error?.code === "ENOENT") return false; throw error; } };
  const enqueue = (job) => { const active = tail.then(job, job); tail = active.catch(() => {}); return active; };
  return Object.freeze({ path, debtPath, get generation() { return generation; }, get debt() { return debt; }, snapshot, async initialize(devices, modelKey, hidden) { const state = await snapshot(); const quarantined = await debtMarkerPresent(); debt = quarantined; return { ...state, debt: quarantined, selectedDeviceIds: quarantined ? null : savedChoice(state.bytes, devices, modelKey, hidden) }; }, commitGpuPreference(input) { return enqueue(async () => {
    const { devices, freshDevices = devices, selectedDeviceIds, remember, basis, generation: capturedGeneration, isStale, acceptCommit } = input;
    // F00-A07/A15 — the caller's staleness probe (incarnation retirement or
    // the action's abort) fences every PRE-commit step: a decision that is
    // no longer live must not even approach the commit point.
    const staleProbe = typeof isStale === "function" ? isStale : () => false;
    // F00-A15 — the COMMIT_POINT capability: a synchronous acceptance
    // callback is REQUIRED for every call that can write. A missing or
    // non-function callback means the decision was never authenticated for
    // acceptance: typed stale, zero writes, no implicit default.
    if (typeof acceptCommit !== "function") fail("PHASE3_CYCLE_A_ACTION_STALE");
    // An attempted physical write — success or I/O failure — advances the
    // owner generation exactly once, invalidating the captured basis so no
    // second action can commit on it. Pre-commit failures advance nothing
    // and stay safely retriable on a fresh action.
    let generationAdvanced = false; const advanceGeneration = () => { if (!generationAdvanced) { generation += 1; generationAdvanced = true; } };
    const current = await snapshot(); if (current.basis !== basis || capturedGeneration !== generation) fail("PHASE3_CYCLE_A_ACTION_STALE");
    if (staleProbe()) fail("PHASE3_CYCLE_A_ACTION_STALE");
    const selected = sorted(selectedDeviceIds); if (!selected.length || !selected.every((id) => freshDevices.some((device) => device.id === id))) fail("PHASE3_CYCLE_A_GPU_SELECTION_INVALID");
    if (inventoryChanged(devices, freshDevices)) return { refresh: true, recommendation: recommendGpuSet(freshDevices), generation };
    // F00-A07/A15 — the synchronous gate before directory preparation: a
    // probe hit here starts nothing.
    if (staleProbe()) fail("PHASE3_CYCLE_A_ACTION_STALE");
    await mkdirCall(dataRoot, { recursive: true });
    // F00-A07/A15 — a stale decision must not BEGIN a write: the
    // directory-creation await is fenced, so retirement/abort that landed
    // during it fails typed-stale with zero writes and the pre-commit basis
    // (and captured generation) still valid for a safe retry.
    if (staleProbe()) fail("PHASE3_CYCLE_A_ACTION_STALE");
    const choice = canonicalPreferenceBytes({ devices: freshDevices, selectedDeviceIds: selected, remember });
    const intended = updatedChoices(current.bytes, input.modelKey, choice, remember);
    // F00-A15 — the COMMIT_POINT: the final pre-commit staleness check, then
    // one synchronous no-await acceptance handoff. Throwing, false,
    // nonboolean or thenable results are all pre-accept failures: typed
    // stale, zero preference writes. From a true result the user's explicit
    // choice is irrevocable — a later cancellation may stop model browse
    // and load, but it cannot retroactively revoke this preference.
    if (staleProbe()) fail("PHASE3_CYCLE_A_ACTION_STALE");
    let accepted;
    try { accepted = acceptCommit(); } catch { accepted = false; }
    if (accepted !== true) fail("PHASE3_CYCLE_A_ACTION_STALE");
    // Irrevocable publication: exactly one canonical write, with no further
    // await, stale probe or cancellation between acceptance and the writer
    // start; no cancellation signal reaches the write. No compensating
    // preference write is ever issued after acceptance.
    try { await write(path, intended); } finally { advanceGeneration(); }
    // Verified readback: the write has settled, so the outcome is judged on
    // the bytes alone — never on a later cancellation. A mismatch or failed
    // readback is the actual verification error, not a stale/cancel result.
    const observed = await snapshot();
    if (!observed.bytes?.equals(intended)) fail("PHASE3_CYCLE_A_POSTCOMMIT_VERIFICATION_FAILED");
    // F00-A04/A15 — a proven commit resolves any PRE-EXISTING cleanup debt:
    // the persisted preference is verified current, so the quarantine lifts
    // and the selection is admitted. The marker removal runs only after the
    // proven bytes; a late abort does not re-quarantine or revert the
    // accepted choice, and a failed removal keeps the in-memory fence with
    // the original error (a surviving marker keeps the next incarnation
    // fail-closed; a verified-removed marker admits the proven accepted
    // bytes).
    if (debt) {
      try { await remove(debtPath); } catch (error) { if (error?.code !== "ENOENT") throw error; }
      if (!(await debtMarkerPresent())) debt = false;
    }
    return { committed: true, generation, selectedDeviceIds: selected, bytes: intended };
  }); } });
}
