const active = new WeakSet();
const controlType = "mira.browser.continue.v1";
const invalid = () => Object.assign(new Error("MIRA_CONTINUATION_INVALID"), { code: "MIRA_CONTINUATION_INVALID", status: 409 });
const text = value => typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= 512;
export const continuationInstruction = "Continue the assistant response at the end of the supplied history. Return only its continuation; do not repeat the retained prefix.";
export function filterContinuationControls(messages) {
  return messages.filter(message => {
    if (message.role !== "custom" || message.customType !== controlType) return true;
    if (message.details?.transport === "hosted-instruction") {
      if (message.details.version !== 1 || message.details.mode !== "append" ||
        message.display !== false || message.content !== continuationInstruction) throw invalid();
      return true;
    }
    if (message.details?.transport !== undefined && message.details.transport !== "empty-control" ||
      !Array.isArray(message.content) || message.content.length !== 0) throw invalid();
    return false;
  });
}

// Called only through the tracked product-session handle after idle admission/preflight.
export async function runContinuation(session, operation, requestContext, { mode, local, snapshotId, outputAssistantId, anchorEntryId }) {
  operation.assertCurrent(); operation.signal.throwIfAborted();
  if (!["append", "next-turn"].includes(mode) || typeof local !== "boolean" ||
    !text(snapshotId) || !text(outputAssistantId) || !text(anchorEntryId) || typeof operation.systemPrompt !== "string" ||
    active.has(session) || !session.isIdle || session.isCompacting || session.isBashRunning) throw invalid();
  const tail = session.sessionManager.getBranch().filter(entry => entry.type === "message").at(-1);
  if (tail?.id !== anchorEntryId || tail.message.role !== (mode === "append" ? "assistant" : "toolResult")) throw invalid();
  const agent = session.agent, prepare = agent.prepareNextTurnWithContext, payloadHook = agent.onPayload;
  if (typeof prepare !== "function" || payloadHook !== undefined && typeof payloadHook !== "function") throw invalid();
  const tools = session.getActiveToolNames();
  active.add(session);
  const assert = () => { operation.assertCurrent(); operation.signal.throwIfAborted(); };
  const prepareWrapper = async function(...args) {
    assert(); const prepared = await Reflect.apply(prepare, this, args); assert();
    // Pi projects the prompt from before_agent_start onto the request. Its
    // structured transcript and read-only systemPrompt are not ours to edit.
    return prepared;
  };
  const payloadWrapper = async function(payload, model) {
    assert();
    const replacement = payloadHook ? await Reflect.apply(payloadHook, this, [payload, model]) : undefined;
    assert(); const selected = replacement === undefined ? payload : replacement;
    const request = requestContext.getStore();
    if (!request || request.operation !== operation) throw invalid();
    if (request.kind !== "semantic" || mode !== "append" || !local) return selected;
    if (!selected || !Array.isArray(selected.messages) || selected.messages.at(-1)?.role !== "assistant" ||
      selected.tools !== undefined && (!Array.isArray(selected.tools) || selected.tools.length) ||
      Object.hasOwn(selected, "continue_final_message") && selected.continue_final_message !== true ||
      Object.hasOwn(selected, "add_generation_prompt") && selected.add_generation_prompt !== false) throw invalid();
    return { ...selected, continue_final_message: true, add_generation_prompt: false };
  };
  let installed = false, toolsChanged = false, primaryFailure;
  try {
    // The stock frozen token-continuation action advertises no tools.
    if (mode === "append") { session.setActiveToolsByName([]); toolsChanged = true; }
    agent.prepareNextTurnWithContext = prepareWrapper; agent.onPayload = payloadWrapper; installed = true;
    assert();
    const hostedInstruction = mode === "append" && !local;
    await session.sendCustomMessage({ customType: controlType,
      content: hostedInstruction ? continuationInstruction : [], display: false,
      details: { version: 1, mode, snapshotId, outputAssistantId,
        transport: hostedInstruction ? "hosted-instruction" : "empty-control" } }, { triggerTurn: true });
    assert();
  } catch (error) { primaryFailure = error; throw error; } finally {
    // Never restore over another owner's hook; that is unresolved binding cleanup.
    try {
      if (installed && (agent.prepareNextTurnWithContext !== prepareWrapper || agent.onPayload !== payloadWrapper)) throw invalid();
      if (installed) { agent.prepareNextTurnWithContext = prepare; agent.onPayload = payloadHook; }
      if (toolsChanged) session.setActiveToolsByName(tools);
      active.delete(session);
    } catch (cleanupFailure) {
      if (primaryFailure) throw new AggregateError([primaryFailure, cleanupFailure], "MIRA_CONTINUATION_CLEANUP_FAILED");
      throw cleanupFailure;
    }
  }
}

// One browser loop can span several speakers. Only committed result groups
// may close tool use; never grant a permission, retry a tool, or start a prompt.
const answerOnly = new WeakSet();
export function isAnswerOnly(operation) { return answerOnly.has(operation); }
export function finishToolRounds(operation) { answerOnly.add(operation); }

export async function withAnswerBoundary(session, operation, action) {
  const agent = session.agent;
  const prepare = agent.prepareNextTurnWithContext;
  let saved;
  function restrict() {
    operation.assertCurrent();
    operation.signal.throwIfAborted();
    saved = session.getActiveToolNames();
    session.setActiveToolsByName([]);
    if (session.getActiveToolNames().length) throw invalid();
  }
  // Pi reads the active loadout inside prepareNextTurn, after settlement.
  // A noncompliant model requesting another tool gets no further round.
  async function next(...args) {
    if (saved) throw invalid();
    if (answerOnly.has(operation)) restrict();
    return Reflect.apply(prepare, this, args);
  }
  agent.prepareNextTurnWithContext = next;
  try {
    if (answerOnly.has(operation)) restrict();
    return await action();
  } finally {
    if (agent.prepareNextTurnWithContext !== next) throw invalid();
    agent.prepareNextTurnWithContext = prepare;
    if (saved) session.setActiveToolsByName(saved);
  }
}
