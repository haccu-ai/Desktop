import { createHash } from "node:crypto";
import { spawn } from "node:child_process";

const LIMIT = 262144;
const csv = (text, count) => typeof text === "string" ? text.trim().split(/\r?\n/).filter(Boolean).map((line) => line.split(",").map((item) => item.trim())).filter((parts) => parts.length === count) : [];
const exactInteger = (value) => /^\d+$/.test(String(value).trim()) ? Number(value) : null;

export async function readCycleADevices(options) {
  return (await readCycleAInventory(options)).devices;
}

export async function readCycleAInventory({ runFacts, signal } = {}) {
  if (typeof runFacts !== "function") throw new Error("PHASE3_CYCLE_A_GPU_VENDOR_HELPER_MISSING");
  let parsed;
  try {
    parsed = JSON.parse((await runFacts(["devices"], { signal })).stdout);
  } catch (error) {
    if (error?.message === "PHASE3_CYCLE_A_HELPER_ABORTED") signal?.throwIfAborted();
    throw new Error("PHASE3_CYCLE_A_GPU_VENDOR_INVALID", { cause: error });
  }
  if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.devices)) throw new Error("PHASE3_CYCLE_A_GPU_VENDOR_INVALID");
  const devices = parsed.devices.map((device) => {
    if (!device || typeof device.id !== "string" || (!device.id && !virtualAdapter(device)) || typeof device.name !== "string" || typeof device.description !== "string" || !Number.isSafeInteger(device.type) || !Number.isSafeInteger(device.freeBytes) || !Number.isSafeInteger(device.totalBytes) || device.freeBytes < 0 || device.totalBytes <= 0) throw new Error("PHASE3_CYCLE_A_GPU_VENDOR_INVALID");
    return Object.freeze({ id: device.id, name: device.name, description: device.description, type: device.type, freeBytes: device.freeBytes, totalBytes: device.totalBytes });
  });
  // ggml exposes each backend; our explicit --device list bypasses llama's
  // automatic choice. Never count a physical CUDA card twice or undo a mask.
  const cuda = devices.filter(d => /^CUDA\d+$/.test(d.name));
  const filtered = devices.flatMap(d => {
    if (!isVulkan(d) && !isMetal(d)) return [d];
    if (d.type !== 1 && d.type !== 2) return [];
    const pci = normalizePci(d.id);
    if (pci && cuda.some(c => normalizePci(c.id) === pci)) return [];
    // The probe deliberately leaves NVIDIA to CUDA. Never promote an
    // untested Vulkan mirror, even if CUDA is absent or masked.
    if (isVulkan(d) && /NVIDIA/i.test(d.description)) return [];
    if (d.id) return [d];
    // A bridge without PCI can only distinguish unique named adapters.
    if (devices.filter(v => virtualAdapter(v) && isMetal(v) === isMetal(d) && v.description === d.description).length !== 1) return [];
    return [Object.freeze({ ...d, id: (isMetal(d) ? "metal:" : "vk:") + createHash("sha256").update(d.description).digest("hex") })];
  });
  if (new Set(filtered.map(d => d.id)).size !== filtered.length) throw new Error("PHASE3_CYCLE_A_GPU_VENDOR_INVALID");
  // #800: one family for the chooser, fit, restore and launch. llama.cpp
  // exposes all adapters; splitting CUDA and Iris made prefill 24x slower.
  if (cuda.length) return { devices: Object.freeze(cuda), hidden: filtered.filter(isVulkan) };
  const families = [isAmd, isIntel];
  const family = families.find(matches => filtered.some(d => matches(d) && !sharesHostMemory(d)))
    ?? families.find(matches => filtered.some(matches));
  return { devices: Object.freeze(family ? filtered.filter(family) : filtered) };
}

const isAmd = d => isVulkan(d) && /\b(?:AMD|Radeon|ATI|Advanced Micro Devices)\b/i.test(d.description);
const isIntel = d => isVulkan(d) && /\bIntel\b/i.test(d.description);
const isVulkan = device => /^Vulkan\d+$/.test(device.name);
const direct3D = /^Microsoft Direct3D12 \((.*)\)$/;
// #766: llama auto disables mmap on integrated Vulkan. Reading a Windows
// model directly into Dozen's mapped GPU buffer can fail with EFAULT.
export const needsMappedWeights = device => isVulkan(device) && device.type === 2 && direct3D.test(device.description);
const isMetal = device => /^MTL\d+$/.test(device.name);
// The arm64 Metal backend reports GPU (1) even though its memory is unified.
export const sharesHostMemory = device => device.type === 2 || isMetal(device);
const virtualAdapter = device => !device.id && (isVulkan(device) || isMetal(device)) && typeof device.description === "string" && Boolean(device.description.trim());

function nvidiaQuery(args, { signal, spawnImpl = spawn } = {}) {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolveQuery) => {
    let stdout = ""; let stderr = ""; let settled = false;
    const child = spawnImpl("nvidia-smi", args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const finish = (value) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener("abort", abort); resolveQuery(value); };
    const abort = () => { try { child.kill("SIGKILL"); } catch {} };
    const timer = setTimeout(abort, 5000);
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout?.on("data", (chunk) => { stdout += chunk; if (Buffer.byteLength(stdout) > LIMIT) abort(); });
    child.stderr?.on("data", (chunk) => { stderr += chunk; if (Buffer.byteLength(stderr) > LIMIT) abort(); });
    child.once("error", () => finish(null));
    child.once("close", (code) => finish(code === 0 && Buffer.byteLength(stdout) <= LIMIT && Buffer.byteLength(stderr) <= LIMIT ? stdout : null));
  });
}

const queryGpu = Object.freeze(["--query-gpu=index,uuid,pci.bus_id", "--format=csv,noheader,nounits"]);
const queryTopology = Object.freeze(["topo", "-m"]);
const queryApps = Object.freeze(["--query-compute-apps=pid,gpu_uuid,used_gpu_memory", "--format=csv,noheader,nounits"]);
const correlations = (rows, devices) => new Map(rows.filter(([index, uuid, pci]) => index && uuid && pci).map(([, uuid, pci]) => [uuid, devices.find((device) => device.id.toLowerCase() === pci.toLowerCase())?.id]).filter(([, id]) => id));

export async function readCycleATopologySupplement(devices, options = {}) {
  if (devices.length <= 1) return Object.freeze({ mode: "SINGLE_OR_NONE", factor: 1, identities: Object.freeze([]) });
  const [identityText, topology] = await Promise.all([nvidiaQuery(queryGpu, options), nvidiaQuery(queryTopology, options)]);
  const identities = csv(identityText, 3); const matched = correlations(identities, devices);
  return typeof topology === "string" && matched.size === devices.length ? Object.freeze({ mode: "PROVED", factor: 1, identities: Object.freeze([...matched.entries()].map(([uuid, id]) => ({ uuid, id }))), topology }) : Object.freeze({ mode: "UNPROVED_MULTI", factor: 1.5, identities: Object.freeze([]) });
}

export async function readCycleAOwnedMemory(devices, { payloadPid, ...options } = {}) {
  if (!Number.isSafeInteger(payloadPid) || payloadPid <= 0) return new Map();
  const [identityText, appText] = await Promise.all([nvidiaQuery(queryGpu, options), nvidiaQuery(queryApps, options)]);
  const idsByUuid = correlations(csv(identityText, 3), devices); const owned = new Map();
  for (const [pid, uuid, memory] of csv(appText, 3)) { const bytes = exactInteger(memory); const id = idsByUuid.get(uuid); if (Number(pid) === payloadPid && id && bytes !== null) owned.set(id, bytes * 1024 * 1024); }
  return owned;
}
const normalizePci = (value) => {
  const match = /^(?:([0-9a-f]{4}|[0-9a-f]{8}):)?([0-9a-f]{2}):([0-9a-f]{2})\.([0-7])$/i.exec(String(value).trim());
  return match ? `${(match[1] || "0000").padStart(8, "0")}:${match[2]}:${match[3]}.${match[4]}`.toLowerCase() : null;
};

export async function readCycleADisplayLabels(devices, options = {}) {
  const labels = new Map();
  if (!Array.isArray(devices) || devices.length === 0) return labels;
  for (const device of devices) if (isMetal(device)) labels.set(device.id, device.description || device.name);
  else if (isVulkan(device)) labels.set(device.id, device.description.replace(direct3D, "$1") || device.name);
  if (labels.size === devices.length) return labels;
  const rows = csv(await nvidiaQuery(queryGpu, options), 3).map(([index, , pci]) => ({ index: exactInteger(index), pci: normalizePci(pci) }));
  const pciCounts = new Map();
  for (const device of devices) { const pci = normalizePci(device.id); if (pci) pciCounts.set(pci, (pciCounts.get(pci) || 0) + 1); }
  for (const device of devices) {
    const pci = normalizePci(device.id);
    const hits = pci && pciCounts.get(pci) === 1 ? rows.filter((row) => row.pci === pci && row.index !== null) : [];
    if (hits.length === 1 && rows.filter((row) => row.index === hits[0].index).length === 1) labels.set(device.id, `GPU ${hits[0].index} · ${device.description || device.name}`);
  }
  return labels;
}

export const cycleAGpuSupplementCommands = Object.freeze({ queryGpu, queryTopology, queryApps });
