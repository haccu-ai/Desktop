import { spawn } from "node:child_process";

const LIMIT = 262144;
const csv = (text, count) => typeof text === "string" ? text.trim().split(/\r?\n/).filter(Boolean).map((line) => line.split(",").map((item) => item.trim())).filter((parts) => parts.length === count) : [];
const exactInteger = (value) => /^\d+$/.test(String(value).trim()) ? Number(value) : null;

export async function readCycleADevices({ runFacts, signal } = {}) {
  if (typeof runFacts !== "function") throw new Error("PHASE3_CYCLE_A_GPU_VENDOR_HELPER_MISSING");
  let parsed;
  try {
    parsed = JSON.parse((await runFacts(["devices"], { signal })).stdout);
  } catch (error) {
    if (error?.message === "PHASE3_CYCLE_A_HELPER_ABORTED") signal?.throwIfAborted();
    throw new Error("PHASE3_CYCLE_A_GPU_VENDOR_INVALID", { cause: error });
  }
  if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.devices)) throw new Error("PHASE3_CYCLE_A_GPU_VENDOR_INVALID");
  const ids = new Set();
  return Object.freeze(parsed.devices.map((device) => {
    if (!device || typeof device.id !== "string" || !device.id || ids.has(device.id) || typeof device.name !== "string" || typeof device.description !== "string" || !Number.isSafeInteger(device.type) || !Number.isSafeInteger(device.freeBytes) || !Number.isSafeInteger(device.totalBytes) || device.freeBytes < 0 || device.totalBytes <= 0) throw new Error("PHASE3_CYCLE_A_GPU_VENDOR_INVALID");
    ids.add(device.id); return Object.freeze({ id: device.id, name: device.name, description: device.description, type: device.type, freeBytes: device.freeBytes, totalBytes: device.totalBytes });
  }));
}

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
