import { isAnswerOnly } from "./continuation.mjs";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";

// Persisted and incoming preferences are Pi level tokens. The active model's
// available levels always come from Pi at the point of use.
const levels = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const isReasoningLevel = value => levels.has(value);

const fail = () => { throw Object.assign(new Error("MIRA_REASONING_UNAVAILABLE"), { code: "MIRA_REASONING_UNAVAILABLE", status: 409 }); };
// Pi exposes selectable tokens, including aliases that send the same Responses
// effort. Prefer the matching token, never an effort outside Pi's offered set.
export function canonicalPreference(model, offered, level) {
  if (!level || !model?.thinkingLevelMap || !["openai-responses", "openai-codex-responses"].includes(model.api)) return level;
  const effort = key => model.thinkingLevelMap[key] ?? key;
  const value = effort(level);
  const matches = offered.filter(key => effort(key) === value);
  return matches.includes(value) ? value : matches[0] ?? level;
}
function qualifiedLevels(levels, model, { local = false, qualified = true } = {}) {
  const known = levels.filter(isReasoningLevel);
  if (new Set(known).size !== known.length) fail();
  if (local && model?.reasoning && !qualified) return known.includes("off") ? ["off"] : [];
  return local ? known : known.filter(level => canonicalPreference(model, known, level) === level);
}
function state(levels, preferred, medium = "medium") {
  const defaultLevel = levels.includes(medium) ? medium : levels.includes(preferred) ? preferred : levels[0] ?? null;
  return Object.freeze({ levels: Object.freeze(levels), defaultLevel, available: levels.length > 0 });
}
// ChatGPT Subscription has its own account level set.
export const isDirectTarget = target => target?.kind === "hosted" && target.profileId === "openai-chatgpt";
export function reasoningStateForModel(model, qualification = {}) {
  if (!model) fail();
  const medium = qualification.direct === true ? clampThinkingLevel(model, "medium") : "medium";
  const offered = qualifiedLevels(getSupportedThinkingLevels(model), model, qualification);
  return state(offered, undefined, canonicalPreference(model, offered, medium));
}
export function reasoningState(session, qualification = {}) {
  return state(qualifiedLevels(session.getAvailableThinkingLevels(), session.model, qualification), session.thinkingLevel);
}
export function applyReasoning(binding, requested, qualification = {}) {
  const state = reasoningState(binding.session, qualification);
  if (!state.available) fail();
  const selected = requested === undefined || requested === null ? state.defaultLevel : requested;
  if (!state.levels.includes(selected)) fail();
  binding.setThinkingLevel(selected);
  const actual = binding.session.thinkingLevel;
  if (!state.levels.includes(actual)) fail();
  return Object.freeze({ level: actual, available: true });
}

// C-R4 — reasoning-history projection through the public Pi transformContext
// hook. Operation-local reference projection; retains the existing
// level/preference functions unchanged. Not a plugin, serializer or compactor.
const presentFail = (code) => Object.assign(new Error(code), { code, status: 409 });
const hasThinking = (message) => Array.isArray(message?.content)
  && message.content.some((block) => block?.type === "thinking");

export function installContextPresentation({ session, operationAccess }) {
  const agent = session?.agent, manager = session?.sessionManager;
  if (!agent || typeof agent.transformContext !== "function" || !manager
    || typeof operationAccess?.requireCurrent !== "function") throw presentFail("MIRA_CONTEXT_PRESENTATION_INVALID");
  const original = agent.transformContext;
  const token = {};
  let active = null;
  const entryById = (branch, id) => branch.find((entry) => entry?.id === id);
  const wrapper = async (messages, signal) => {
    const record = active;
    if (record?.failure) throw record.failure;
    if (!record) return Reflect.apply(original, agent, [messages, signal]);
    if (agent.transformContext !== wrapper) throw presentFail("MIRA_CONTEXT_PRESENTATION_OWNER_CHANGED");
    record.operation.assertCurrent();
    if (record.operation.signal.aborted || signal?.aborted) throw presentFail("MIRA_CONTEXT_PRESENTATION_ABORTED");
    let projected = messages;
    if (record.excludeReasoning) {
      projected = messages.map((message) => {
        if (message?.role !== "assistant") return message;
        if (!record.local && !record.historical.has(message)) return message;
        if (!hasThinking(message)) return message;
        return { ...message, content: message.content.filter((block) => block?.type !== "thinking") };
      });
    }
    const result = await Reflect.apply(original, agent, [projected, signal]);
    if (agent.transformContext !== wrapper) throw presentFail("MIRA_CONTEXT_PRESENTATION_OWNER_CHANGED");
    record.operation.assertCurrent();
    if (record.operation.signal.aborted || signal?.aborted) throw presentFail("MIRA_CONTEXT_PRESENTATION_ABORTED");
    // One provider request only: retain Pi's actual results, never invent a
    // user message or persist this instruction in the conversation.
    if (isAnswerOnly(record.operation)) return [...result, {
      role: "system", content: "Summarise what you found so far. If the task is complete, answer normally. Otherwise, explain briefly what remains, say what you would do next and ask whether to continue. Do not call any more tools.", timestamp: Date.now()
    }];
    return result;
  };
  wrapper.presentationToken = token;
  if (agent.transformContext?.presentationToken) throw presentFail("MIRA_CONTEXT_PRESENTATION_DUPLICATE");
  agent.transformContext = wrapper;

  function begin(operation, { mode, local } = {}) {
    if (agent.transformContext !== wrapper) throw presentFail("MIRA_CONTEXT_PRESENTATION_OWNER_CHANGED");
    if (active) throw presentFail("MIRA_CONTEXT_PRESENTATION_ACTIVE");
    if (operation !== operationAccess.requireCurrent()) throw presentFail("MIRA_CONTEXT_PRESENTATION_STALE");
    if (operation.signal.aborted) throw presentFail("MIRA_CONTEXT_PRESENTATION_ABORTED");
    if (!["prompt", "append", "next-turn"].includes(mode)) throw presentFail("MIRA_CONTEXT_PRESENTATION_MODE");
    if (typeof local !== "boolean") throw presentFail("MIRA_CONTEXT_PRESENTATION_INVALID");
    const stateMessages = agent.state?.messages;
    const branch = manager.getBranch();
    if (!Array.isArray(stateMessages) || !Array.isArray(branch)) throw presentFail("MIRA_CONTEXT_PRESENTATION_UNCORRELATED");
    const entryIds = [];
    const historical = new WeakSet();
    for (const message of stateMessages) {
      if (message?.role !== "assistant") continue;
      const entry = branch.find((candidate) => candidate?.type === "message" && candidate.message === message);
      if (!entry) {
        if (hasThinking(message)) throw presentFail("MIRA_CONTEXT_PRESENTATION_UNCORRELATED");
        continue;
      }
      entryIds.push(entry.id);
      if (hasThinking(message)) historical.add(message);
    }
    if (mode === "next-turn" && !local) {
      // R02-I: the branch tail may be a pending projection custom entry (this
      // turn's pending base) or a rebind mapping custom child; the terminal is
      // the last semantic MESSAGE entry, which for next-turn must be the
      // admitted toolResult. Scan backward over the exact entries.
      let terminalIndex = -1;
      for (let index = branch.length - 1; index >= 0; index -= 1) {
        if (branch[index]?.type === "message") { terminalIndex = index; break; }
      }
      const terminal = terminalIndex >= 0 ? branch[terminalIndex] : null;
      if (terminal?.message?.role !== "toolResult") throw presentFail("MIRA_CONTEXT_PRESENTATION_UNCORRELATED");
      let userIndex = -1;
      for (let index = terminalIndex - 1; index >= 0; index -= 1) {
        if (branch[index]?.type === "message" && branch[index].message?.role === "user") { userIndex = index; break; }
      }
      if (userIndex < 0) throw presentFail("MIRA_CONTEXT_PRESENTATION_UNCORRELATED");
      for (let index = userIndex + 1; index < branch.length; index += 1) {
        const entry = branch[index];
        if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
        const position = entryIds.indexOf(entry.id);
        if (position >= 0) entryIds.splice(position, 1);
        historical.delete(entry.message);
      }
    }
    active = { operation, mode, local, excludeReasoning: operation.excludeReasoning, entryIds, historical, failure: null };
  }

  function afterCompaction() {
    const record = active;
    if (!record) return;
    try {
      const stateMessages = agent.state?.messages;
      const branch = manager.getBranch();
      if (!Array.isArray(stateMessages) || !Array.isArray(branch)) throw presentFail("MIRA_CONTEXT_PRESENTATION_UNCORRELATED");
      const stateSet = new Set(stateMessages);
      const historical = new WeakSet();
      for (const entry of branch) {
        if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
        if (!record.entryIds.includes(entry.id) || !stateSet.has(entry.message)) continue;
        if (hasThinking(entry.message)) historical.add(entry.message);
      }
      record.historical = historical;
    } catch (error) {
      if (active === record) record.failure = error;
      throw error;
    }
  }

  function end(operation) {
    const record = active;
    if (!record || record.operation !== operation) throw presentFail("MIRA_CONTEXT_PRESENTATION_STALE");
    if (agent.transformContext !== wrapper) throw presentFail("MIRA_CONTEXT_PRESENTATION_OWNER_CHANGED");
    const failure = record.failure;
    active = null;
    record.entryIds.length = 0;
    record.historical = new WeakSet();
    if (failure) throw failure;
  }

  function dispose() {
    if (active) throw presentFail("MIRA_CONTEXT_PRESENTATION_ACTIVE");
    if (agent.transformContext === wrapper) { agent.transformContext = original; return; }
    throw presentFail("MIRA_CONTEXT_PRESENTATION_OWNER_CHANGED");
  }

  return Object.freeze({ begin, afterCompaction, end, dispose });
}
