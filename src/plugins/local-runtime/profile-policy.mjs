import { freemem, totalmem } from "node:os";

const GiB = 1024 ** 3;
const denied = new Set(["bert", "modern-bert", "nomic-bert", "nomic-bert-moe", "neo-bert", "jina-bert-v2", "jina-bert-v3", "eurobert", "clip", "gemma-embedding", "llama-embed", "pangu-embedded", "t5encoder", "wavtokenizer-dec", "qwen3tts", "pockettts", "eagle3", "dflash", "gemma4-assistant"]);
const activePooling = new Set(["mean", "cls", "last", "rank"]);
export const cycleAProfileDefinitions = Object.freeze(["quick", "everyday", "long"].map((id) => Object.freeze({ id })));

export function admitCycleAModel(facts) {
  if (!facts || facts.hasDecoder !== true || typeof facts.architecture !== "string" || typeof facts.attentionCausal !== "boolean" || typeof facts.pooling !== "string") return { admitted: false, code: "PHASE3_CYCLE_A_ADMISSION_INVALID" };
  if (denied.has(facts.architecture.toLowerCase())) return { admitted: false, code: "PHASE3_CYCLE_A_MODEL_NOT_CHAT" };
  if (facts.attentionCausal === false && activePooling.has(facts.pooling.toLowerCase())) return { admitted: false, code: "PHASE3_CYCLE_A_MODEL_NOT_CHAT" };
  return { admitted: true };
}

export function assessCycleAResources({ facts, devices = [], selectedDeviceIds = [], topologyFactor = 1.5, ownedMemory = new Map(), ram = { freeBytes: freemem(), totalBytes: totalmem() } } = {}) {
  const admission = admitCycleAModel(facts);
  if (!admission.admitted) return { admission, practical: false };
  const selected = selectedDeviceIds.map((id) => devices.find((device) => device.id === id)).filter(Boolean);
  const reserve = Math.max(4 * GiB, (ram.totalBytes || 0) * .1);
  const cpu = Math.max(0, (ram.freeBytes || 0) - reserve);
  const gpu = selected.reduce((sum, device) => sum + Math.max(0, device.freeBytes + (ownedMemory.get(device.id) || 0)), 0);
  const usable = Math.max(0, gpu + cpu - Math.max(0, selected.length - 1) * 256 * 1024 ** 2 * Math.max(1, topologyFactor));
  // F00-B6/A08 — the practical gate is a bounded capacity check, never an
  // arbitrary headroom fraction: with no selected GPU the legacy small-CPU
  // rule (4 GiB and inside the usable system reserve) stands; with a
  // selected GPU the model weights must fit inside the total usable memory
  // (usable is already the selected free VRAM plus usable RAM, minus the
  // topology penalty). There is no .22/.38
  // fraction of usable here.
  const practical = selected.length === 0 ? facts.fileBytes <= 4 * GiB && facts.fileBytes <= cpu : facts.fileBytes <= usable;
  return { admission, practical };
}

export function projectContextProfiles(capacity, availability = new Map()) {
  const unavailable = () => cycleAProfileDefinitions.map(({ id }) => Object.freeze({ id, context: 0, available: false }));
  if (!Number.isSafeInteger(capacity) || capacity <= 0) return unavailable();
  const floor = Math.min(8192, capacity), quantum = capacity >= 8192 ? 1024 : 256;
  const down = (value) => Math.floor(value / quantum) * quantum;
  const contexts = [Math.max(floor, down(capacity / 8)), Math.max(floor, down(capacity / 2)), capacity];
  return cycleAProfileDefinitions.map(({ id }, index) => Object.freeze({ id, context: contexts[index], available: availability.get(contexts[index]) === true }));
}

export function assessCycleAProfiles({ capacity = 0, availability = new Map(), ...resources } = {}) {
  const { admission, practical } = assessCycleAResources(resources);
  return { admission, practical, profiles: admission.admitted && practical ? projectContextProfiles(capacity, availability) : projectContextProfiles(0) };
}

// Fixed choices are lease identifiers only. Persist the exact token count
// with the existing fixed-profile class; "long" remains the Auto sentinel.
export function contextMenuProfiles(ceiling) {
  const choices = [];
  for (let context = 8192; context < ceiling; context *= 2) {
    const id = context === 8192 ? "quick" : context === 16384 ? "everyday" : `fixed-${context}`;
    choices.push({ id, context });
  }
  return [...choices, {id:"long", context:ceiling}];
}
