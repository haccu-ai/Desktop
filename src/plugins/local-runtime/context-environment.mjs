import { lstat, open, readFile } from "node:fs/promises";
import { homedir, arch, cpus, freemem, platform, release, totalmem } from "node:os";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, resolve } from "node:path";
import { inspectCycleAModel } from "./model-facts.mjs";
import { sharesHostMemory, readCycleADevices, readCycleATopologySupplement, readCycleAOwnedMemory } from "./gpu-facts.mjs";
import { assessCycleAResources } from "./profile-policy.mjs";
import { sameLiveFileFacts } from "./selection-state.mjs";

const GiB = 1024 ** 3;
export const hostReserveBytes = total => Math.max(4 * GiB, total * .1);
const MiB = 1024 ** 2;
const integer = (value, minimum = 0) => Number.isSafeInteger(value) && value >= minimum;
const fail = (code) => { throw new Error(code); };
// F00-A15 — host RAM: /proc/meminfo "MemAvailable: N kB" is the fresh
// physical availability including reclaimable cache. One bounded
// nonnegative integer line is parsed, multiplied by 1024 and capped at
// os.totalmem(). Absent or invalid input falls back to the conservative
// os.freemem(); SwapFree is never counted as free RAM.
export async function observeHostRam() {
  const totalBytes = totalmem();
  let freeBytes;
  try {
    const handle = await open("/proc/meminfo", "r");
    try {
      const buffer = Buffer.alloc(65536);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const match = /^MemAvailable:\s*(\d+)\s*kB$/m.exec(buffer.subarray(0, bytesRead).toString("utf8"));
      const parsed = match ? Number(match[1]) : null;
      if (Number.isSafeInteger(parsed) && parsed >= 0) freeBytes = Math.min(totalBytes, parsed * 1024);
    } finally { await handle.close(); }
  } catch { /* conservative fallback below */ }
  return Object.freeze({ freeBytes: freeBytes ?? freemem(), totalBytes });
}

export async function assertNativeConfigAbsent({ env = process.env, cwd = process.cwd(), stat = lstat, userInfo = () => ({ homedir: homedir() }) } = {}) {
  const xdg = typeof env.XDG_CONFIG_HOME === "string" && env.XDG_CONFIG_HOME ? env.XDG_CONFIG_HOME : undefined;
  const home = typeof env.HOME === "string" && env.HOME ? env.HOME : userInfo().homedir;
  const userRoot = xdg ? (isAbsolute(xdg) ? xdg : resolve(cwd, xdg)) : resolve(home, ".config");
  const paths = ["/etc/llama.cpp/config.ini", resolve(userRoot, "llama.cpp/config.ini")];
  for (const path of paths) {
    try { await stat(path); fail("PHASE3_CYCLE_B_EXTERNAL_CONFIG_UNSUPPORTED"); }
    catch (error) { if (error?.message === "PHASE3_CYCLE_B_EXTERNAL_CONFIG_UNSUPPORTED") throw error; if (error?.code !== "ENOENT") throw error; }
  }
  return Object.freeze({ cwd, paths: Object.freeze(paths) });
}

function stableSelected(devices, selectedDeviceIds) {
  if (!Array.isArray(devices) || !Array.isArray(selectedDeviceIds) || new Set(selectedDeviceIds).size !== selectedDeviceIds.length) fail("gpu_environment_changed");
  const selected = selectedDeviceIds.map((id) => devices.find((device) => device.id === id));
  if (selected.some((device) => !device || !integer(device.totalBytes, 1) || !integer(device.freeBytes) || device.freeBytes > device.totalBytes || typeof device.name !== "string" || !device.name) || new Set(selected.map((device) => device.name)).size !== selected.length) fail("gpu_environment_changed");
  return selected;
}

function sameStableDevice(expected, actual) {
  return expected.id === actual.id && expected.name === actual.name && expected.description === actual.description && expected.type === actual.type && expected.totalBytes === actual.totalBytes;
}

export async function readCapacityResources({ facts, devices, selectedDeviceIds, runFacts, payloadPid, signal, ram = undefined, planning = false, config, auxiliaryReservations = { epoch: 0, upperHostBytes: 0 } } = {}) {
  if (!facts || !integer(facts.nativeContext, 1) || facts.nativeContext > 0xffffffff || !integer(facts.fileBytes) || !config) fail("PHASE3_CYCLE_B_CAPACITY_INVALID");
  const freshFacts = await inspectCycleAModel(facts.canonicalFile, { runFacts, signal });
  if (!sameLiveFileFacts(freshFacts, facts)) fail("PHASE3_CYCLE_A_FILE_DRIFT");
  const freshDevices = await readCycleADevices({ runFacts, signal });
  const expected = stableSelected(devices, selectedDeviceIds), selected = stableSelected(freshDevices, selectedDeviceIds);
  if (expected.some((device, index) => !sameStableDevice(device, selected[index]))) fail("gpu_environment_changed");
  const [topology, ownedMemory] = await Promise.all([
    readCycleATopologySupplement(freshDevices, { signal }),
    readCycleAOwnedMemory(freshDevices, { payloadPid: typeof payloadPid === "function" ? payloadPid() : payloadPid, signal })
  ]);
  if (!Number.isFinite(topology?.factor) || topology.factor < 0) fail("gpu_environment_changed");
  const observedRam = ram ? await ram(signal) : await observeHostRam();
  if (!integer(observedRam?.freeBytes) || !integer(observedRam?.totalBytes, 1) || observedRam.freeBytes > observedRam.totalBytes || !Number.isSafeInteger(auxiliaryReservations?.epoch) || auxiliaryReservations.epoch < 0 || !integer(auxiliaryReservations?.upperHostBytes)) fail("PHASE3_CYCLE_B_CAPACITY_INVALID");
  const availableRam = Object.freeze({ ...observedRam, freeBytes: Math.max(0, observedRam.freeBytes - auxiliaryReservations.upperHostBytes) });
  const topologyAllowance = Math.max(0, selected.length - 1) * 256 * MiB * Math.max(1, topology.factor);
  const hostReserve = hostReserveBytes(availableRam.totalBytes);
  // Native estimate rows are keyed by the vendor device name, while later
  // freshness checks use the stable device ID.  Both names must identify the
  // same immutable budget; otherwise every GPU estimate is rejected.
  const gpus = new Map();
  for (const device of selected) {
    const budget = Object.freeze({ budget: device.freeBytes, shared: sharesHostMemory(device) });
    gpus.set(device.id, budget); gpus.set(device.name, budget);
  }
  // Budget transient shared-memory startup costs when offering sizes.
  // Rechecks use actual free memory and never debit the same buffers twice.
  const startup = planning && selected.some(sharesHostMemory) ? observedRam.sharedStartupBytes ?? 0 : 0;
  if (!integer(startup)) fail("PHASE3_CYCLE_B_CAPACITY_INVALID");
  const budgets = Object.freeze({ host: Math.max(0, availableRam.freeBytes - hostReserve - topologyAllowance - startup), gpus, ram: Object.freeze({ ...availableRam, reserve: hostReserve, topologyAllowance }) });
  const { admission } = assessCycleAResources({ facts: freshFacts, devices: freshDevices, selectedDeviceIds, topologyFactor: topology.factor, ownedMemory, ram: availableRam });
  return Object.freeze({ facts: freshFacts, devices: freshDevices, selectedDeviceIds: Object.freeze([...selectedDeviceIds]), ram: availableRam, topology, ownedMemory, admission, practical: admission.admitted && budgets.host > 0, budgets, config, resource: Object.freeze({ ...auxiliaryReservations }) });
}

export const canonicalFitHelperCwd = (binary) => dirname(binary);

function affinity(value) {
  if (typeof value !== "string" || !value) fail("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
  const ids = new Set();
  for (const part of value.split(",")) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!match) fail("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last < first || last - first > 65536) {
      fail("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
    }
    for (let id = first; id <= last; id += 1) ids.add(id);
  }
  if (!ids.size) fail("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
  return Object.freeze([...ids].sort((left, right) => left - right));
}

export async function readOwnedExecutionHardware({ payloadPid, signal, assertCurrent = () => {} } = {}) {
  if (!Number.isSafeInteger(payloadPid) || payloadPid < 1 || typeof assertCurrent !== "function") {
    fail("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
  }
  signal?.throwIfAborted();
  assertCurrent();
  let status;
  try { status = await readFile(`/proc/${payloadPid}/status`, "utf8"); }
  catch { fail("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE"); }
  signal?.throwIfAborted();
  assertCurrent();
  const match = /^Cpus_allowed_list:\s*(.+)$/m.exec(status);
  const inventory = cpus();
  if (!Array.isArray(inventory) || !inventory.length || inventory.some(cpu => typeof cpu?.model !== "string" || !cpu.model)) {
    fail("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
  }
  const hardware = Object.freeze({
    platform: platform(),
    arch: arch(),
    kernelRelease: release(),
    cpuModels: Object.freeze([...new Set(inventory.map(cpu => cpu.model))].sort()),
    logicalCpuCount: inventory.length,
    affinityCpuIds: affinity(match?.[1]),
  });
  if (![hardware.platform, hardware.arch, hardware.kernelRelease].every(value => typeof value === "string" && value)) {
    fail("MIRA_EXECUTION_QUALIFICATION_UNAVAILABLE");
  }
  const hardwareDigest = createHash("sha256").update(JSON.stringify(hardware)).digest("hex");
  signal?.throwIfAborted();
  assertCurrent();
  return Object.freeze({ hardware, hardwareDigest });
}
