import { readCycleADevices } from "./gpu-facts.mjs";
import { stableRecoveryDevices } from "./selection-qualification.mjs";
import { deviceReserveBytes } from "./gpu-policy.mjs";

// llama.cpp reports per-device model, KV and compute buffers. Exclude the
// admission rounding allowance and every unrelated process on the machine.
export function modelMemory({ context, rows }) {
  let gpuMiB = 0, hostMiB = 0;
  for (const {name, modelMiB, contextMiB, computeMiB, projectorMiB = 0} of rows) {
    const total = modelMiB + contextMiB + computeMiB + projectorMiB;
    if (name === "Host") hostMiB += total;
    else gpuMiB += total;
  }
  return { context, gpuMiB, hostMiB };
}

export function createBrowseDevices({startup, ensureStartupDecision, runFacts}) {
  // F00-B4/B5 — re-validate the incarnation's settled selection against a
  // fresh vendor read after the model facts are known. Every selected device
  // must still exist with the same stable identity (name/description/
  // capacity). Native fitting handles current GPU availability. Identity drift
  // invalidates the decision and forces a fresh prompt; it never silently
  // switches devices.
  const validateStartupSelection = (fresh) => {
    if (startup.state !== "SELECTED" || !Array.isArray(startup.decisionDevices)) return null;
    const saved = new Map(startup.decisionDevices.map((device) => [device.id, device]));
    const now = new Map(fresh.map((device) => [device.id, device]));
    for (const id of startup.selectedDeviceIds) {
      const prior = saved.get(id);
      const current = now.get(id);
      if (!prior || !current || prior.name !== current.name || prior.description !== current.description || prior.totalBytes !== current.totalBytes) return null;
    }
    return [...startup.selectedDeviceIds].sort();
  };
  async function restoreGpuIds(devices, signal) {
    await ensureStartupDecision({ signal });
    signal.throwIfAborted();
    const ids = validateStartupSelection(devices);
    if (!ids || (devices.length && !ids.length) || JSON.stringify(stableRecoveryDevices(devices)) !== JSON.stringify(stableRecoveryDevices(startup.decisionDevices)))
      throw new Error("PHASE3_CYCLE_C_DEVICE_DRIFT");
    return ids;
  }
  async function imagePlacement(signal, active) {
    // A browse may be cancelled or fail after planning. Only the admitted
    // model, never a pending choice, can route an auxiliary image decoder.
    if (active ? !active.devices.length : startup.state !== "SELECTED" || !startup.selectedDeviceIds.length) return null;
    let devices;
    try { devices = await readCycleADevices({ runFacts, signal }); }
    catch { signal?.throwIfAborted(); return null; }
    signal?.throwIfAborted();
    const ids = active ? active.devices : validateStartupSelection(devices);
    if (active && JSON.stringify(stableRecoveryDevices(devices)) !== JSON.stringify(active.recovery?.devices)) return null;
    if (!ids?.length) return null;
    const selected = devices.filter(d => ids.includes(d.id) && d.freeBytes >= deviceReserveBytes(d.totalBytes));
    if (!selected.length) return null;
    return { devices: selected.map(d => d.name).join(","),
      margin: String(Math.ceil(Math.max(...selected.map(d => deviceReserveBytes(d.totalBytes))) / 1048576)) };
  }
  return {restoreGpuIds, imagePlacement};
}
