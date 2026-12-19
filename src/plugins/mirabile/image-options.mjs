import { readFile } from "node:fs/promises";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";

// Public Pi examples, not a promise that every image model supports these sizes.
export const imageChoices = Object.freeze({
  aspectRatio: Object.freeze(["1:1", "16:9", "4:3", "9:16"]),
  size: Object.freeze(["1K", "2K", "4K"]),
});
export function imageOptions(input) {
  const options = {};
  for (const [key, choices] of Object.entries(imageChoices)) {
    if (input[key] === undefined) continue;
    if (!choices.includes(input[key])) throw Object.assign(new Error("MIRA_ROLE_INPUT_INVALID"), {code:"MIRA_ROLE_INPUT_INVALID"});
    options[key] = input[key];
  }
  return options;
}

export function imageDefaults(file, retirementSignal) {
  let current = {}, pending, recovery;
  return {
    async initialize() {
      let raw;
      try { raw = await readFile(file, "utf8"); }
      catch (error) {
        if (error.code !== "ENOENT") recovery = "unreadable";
        return;
      }
      try {
        const saved = JSON.parse(raw);
        if (!saved || typeof saved !== "object" || Array.isArray(saved) ||
            Object.keys(saved).some(key => !Object.hasOwn(imageChoices, key))) throw new Error("Invalid image settings");
        current = imageOptions(saved);
      } catch { recovery = "invalid"; }
    },
    snapshot: () => ({ choices: imageChoices, selected: {...current}, ...(recovery && {recovery}) }),
    forRequest: args => ({ ...current, ...imageOptions(args) }),
    update(value, signal) {
      if (recovery === "unreadable") throw Object.assign(new Error("MIRA_ROLE_UNAVAILABLE"), {code:"MIRA_ROLE_UNAVAILABLE"});
      if (pending) throw Object.assign(new Error("SPECIALIST_BUSY"), {code:"SPECIALIST_BUSY"});
      const next = imageOptions(Object.fromEntries(Object.entries(value).filter(([,v]) => v !== null)));
      pending = atomicReplaceFile(file, JSON.stringify(next) + "\n", {signal: AbortSignal.any([signal, retirementSignal])})
        .then(() => { current = next; recovery = undefined; }).finally(() => { pending = undefined; });
      return pending;
    },
    settle: () => pending,
  };
}
