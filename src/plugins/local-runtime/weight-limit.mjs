import { sharesHostMemory, readCycleADevices } from "./gpu-facts.mjs";
import { inspectMembers, modelMembers } from "./model-facts.mjs";
import { hostReserveBytes, observeHostRam } from "./context-environment.mjs";

// A one-way impossibility proof, NOT a fit estimate. Give the model every
// discrete card, even busy/unselected ones, and ignore optional projectors,
// cache and workspace. Only llama.cpp decides uncertain cases and placement.
export function impossibleWeights(facts, total, devices) {
  if (!Number.isSafeInteger(total) || total <= 0 || !Array.isArray(devices) ||
      !Number.isSafeInteger(facts?.tensorBytes) || facts.tensorBytes <= 0) return false;
  let ceiling = total - hostReserveBytes(total);
  if (ceiling <= 0) return false;
  for (const device of devices) {
    if (!Number.isSafeInteger(device.totalBytes) || device.totalBytes <= 0) return false;
    if (!sharesHostMemory(device)) ceiling += device.totalBytes;
  }
  return facts.tensorBytes > ceiling;
}

// Only inspect GGUF metadata if the on-disk set could exceed even host RAM.
// Deduplicate concurrent listing requests; never reuse a decision at load time.
export function createWeightHints({runFacts, ram = observeHostRam, now = Date.now}) {
  const known = new Map();
  // Display hints only. Bound failed probes and device enumeration even
  // when a broken download remains in the library for days.
  const retryMs = 60000;
  let inventory;
  const cached = probe => {
    const entry = {expires:Infinity};
    entry.value = probe().catch(() => { entry.expires = now() + retryMs; return null; });
    return entry;
  };
  return async function annotate(rows) {
    if (!rows.length || !runFacts) return;
    let total;
    try { total = (await ram())?.totalBytes; } catch { return; }
    if (!Number.isSafeInteger(total) || total <= 0) return;
    const live = new Set();
    for (const row of rows) {
      try {
        const set = await modelMembers(row.file);
        const bytes = set.before.reduce((sum, part) => sum + part.size, 0);
        if (!impossibleWeights({tensorBytes:bytes}, total, [])) continue;
        if (!inventory || inventory.expires <= now()) {
          inventory = cached(() => readCycleADevices({runFacts}));
          inventory.expires = now() + retryMs;
        }
        const cards = await inventory.value;
        if (!impossibleWeights({tensorBytes:bytes}, total, cards)) continue;
        const key = JSON.stringify([set.before,set.changes]);
        live.add(key);
        if (!known.has(key) || known.get(key).expires <= now())
          known.set(key, cached(() => inspectMembers(set, {runFacts})));
        const facts = await known.get(key).value;
        if (impossibleWeights(facts, total, cards)) row.tooLarge = true;
      } catch { /* Unknown metadata is not proof. Browse validates again. */ }
    }
    for (const key of known.keys()) if (!live.has(key)) known.delete(key);
  };
}
