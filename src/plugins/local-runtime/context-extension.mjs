// Vendor profile, not a filename/model list. Original Qwen3 GGUFs advertise
// 40960 positions, but the YaRN base is 32768, not that allocation.
// https://huggingface.co/Qwen/Qwen3-8B#processing-long-texts
// https://huggingface.co/Qwen/Qwen3-30B-A3B#processing-long-texts
// Do not extrapolate from RoPE support alone or rescale longer variants.
const original = 32768;
const sizes = Object.freeze([2 * original, 4 * original]);
export function extendedContexts(facts) {
  // The smaller 28-layer variants also declare 40960 but their model
  // cards do not advertise YaRN. Match only documented configurations,
  // using llama.cpp's model facts (src/models/qwen3{,moe}.cpp).
  const supported = (facts.architecture === "qwen3" && [36,40,64].includes(facts.layerCount) && facts.expertCount === 0) ||
    (facts.architecture === "qwen3moe" && [48,94].includes(facts.layerCount) && facts.expertCount > 0);
  return supported && facts.nativeContext === 40960 && facts.hasDecoder === true &&
    facts.hasEncoder === false && facts.attentionCausal === true
    ? sizes : [];
}

// Stored arguments are accepted only as an exact block. Restore also
// requalifies the actual model and compares the complete fitted arguments.
export function scalingBlock(context) {
  return sizes.includes(context)
    ? ["--rope-scaling", "yarn", "--rope-scale", String(context / original), "--yarn-orig-ctx", String(original)]
    : [];
}

export function contextExtensionArgs(facts, context) {
  return extendedContexts(facts).includes(context) ? scalingBlock(context) : [];
}
