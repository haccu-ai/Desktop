const denied = new Set(["bert", "modern-bert", "nomic-bert", "nomic-bert-moe", "neo-bert", "jina-bert-v2", "jina-bert-v3", "eurobert", "clip", "gemma-embedding", "llama-embed", "pangu-embedded", "t5encoder", "wavtokenizer-dec", "qwen3tts", "pockettts", "eagle3", "dflash", "gemma4-assistant"]);
const activePooling = new Set(["mean", "cls", "last", "rank"]);
export const cycleAProfileDefinitions = Object.freeze(["quick", "everyday", "long"].map((id) => Object.freeze({ id })));

export function admitCycleAModel(facts) {
  if (!facts || facts.hasDecoder !== true || typeof facts.architecture !== "string" || typeof facts.attentionCausal !== "boolean" || typeof facts.pooling !== "string") return { admitted: false, code: "PHASE3_CYCLE_A_ADMISSION_INVALID" };
  if (denied.has(facts.architecture.toLowerCase())) return { admitted: false, code: "PHASE3_CYCLE_A_MODEL_NOT_CHAT" };
  if (facts.attentionCausal === false && activePooling.has(facts.pooling.toLowerCase())) return { admitted: false, code: "PHASE3_CYCLE_A_MODEL_NOT_CHAT" };
  return { admitted: true };
}

// Admission determines whether to ask llama.cpp, never whether bytes fit.
// Only vendor placement plus checked live budgets establish availability.
export function assessCycleAResources({ facts } = {}) {
  const admission = admitCycleAModel(facts);
  return { admission, practical: admission.admitted };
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
