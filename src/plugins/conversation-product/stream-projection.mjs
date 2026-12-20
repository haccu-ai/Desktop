// C-R8/C-R9 — canonical message persistence bridge, browser row wire conversion,
// and post-persistence turn-projection publication. The bridge identifies each
// newly persisted message by exact object identity against entries appended after
// the captured start length; it executes no tools and alters no Pi messages.
import { browserMessageCorrelationDigests } from "./browser-message.mjs";
import { beginTurnProjection, finishTurnProjection } from "./turn-projection.mjs";

const bridgeError = (code, cause) => Object.assign(new Error(code), { code, status: 409, ...(cause ? { cause } : {}) });
const roles = ["user", "assistant", "toolResult"];

// C-R11/T11 seam: onPersisted observes each proved entry exactly once, after the
// identity proof and push. A thrown/rejected observer fences the bridge like any
// persistence failure; the C-R8 proof itself is unchanged.
export function createPersistenceBridge({ manager, operation, session, onPersisted }) {
  if (!manager || !operation || !session) throw bridgeError("MIRA_STREAM_BRIDGE_INVALID");
  const start = manager.getEntries().length;
  const generation = session.sessionGeneration;
  const messages = [];
  let chain = Promise.resolve(), firstError = null, closed = false;
  const branchContains = (id) => manager.getBranch().some((item) => item.id === id);
  function fence(cause) {
    if (firstError) return;
    firstError = cause instanceof Error ? cause : bridgeError("MIRA_STREAM_BRIDGE_INCOMPLETE", cause);
    try { session.markIncomplete(); } catch { /* already fenced by the same owner */ }
    try { session.abort(); } catch { /* the existing idempotent abort owner */ }
  }
  function onMessageEnd(event) {
    if (closed) return undefined;
    // Only terminal message events carry a provably appended entry: the vendor
    // emits message_start with the identical message object before persistence,
    // and a proof started there can only fail and fence the live turn.
    if (event?.type !== "message_end") return undefined;
    const message = event?.message;
    if (!message || !roles.includes(message.role)) return undefined;
    const job = new Promise((resolve, reject) => {
      queueMicrotask(async () => {
        if (firstError) return resolve();
        try {
          // The synchronous vendor append runs before this microtask; search only
          // entries after the captured start length for the exact object.
          (operation.assertSettlement ?? operation.assertCurrent)();
          if ((session.settlementGeneration ? session.settlementGeneration() : session.sessionGeneration) !== generation) throw bridgeError("MIRA_STREAM_BRIDGE_GENERATION_STALE");
          const matches = manager.getEntries().slice(start).filter((entry) => entry.type === "message" && entry.message === message);
          if (matches.length !== 1 || !branchContains(matches[0].id)) throw bridgeError("MIRA_STREAM_BRIDGE_PERSISTENCE_UNPROVED");
          messages.push({ id: matches[0].id, role: message.role, message });
          if (typeof onPersisted === "function") await onPersisted({ id: matches[0].id, role: message.role, message });
          resolve();
        } catch (cause) { reject(firstError ?? cause); }
      });
    });
    job.catch((cause) => { fence(cause); }); // first error fences: markIncomplete + idempotent abort owner
    chain = chain.then(() => job, () => job); // serialize by event arrival order
    chain.catch(() => {}); // rejection observer: the chain is handled even before drain/track attach
    try { (operation.trackSettlement ?? operation.track)(chain); }
    catch (cause) { fence(cause); } // never throw synchronously from the SDK subscriber
    return undefined;
  }
  return Object.freeze({
    onMessageEnd,
    get failed() { return firstError; },
    get persisted() { return Object.freeze(messages.map(({ id, role }) => ({ id, role }))); },
    async checkpoint() { await chain; if (firstError) throw firstError; return Object.freeze([...messages]); },
    async drain() {
      const pending = chain;
      chain = Promise.resolve();
      closed = true;
      await pending;
      if (firstError) throw firstError;
      return Object.freeze([...messages]);
    },
  });
}

const escaped = (title) => title.replace(/([\\*_`[\]])/g, "\\$1");
// C-R9 exact retained heading: the default (unselected) persona emits none.
export function personaHeading(index, title, personaId, attribution = "") {
  if (title === null) return "";
  if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || typeof title !== "string" || !title)
    throw bridgeError("MIRA_STREAM_ROW_INVALID");
  const linkTitle = attribution ? ' "' + attribution.replace(/[&"\\<>\r\n]/g, ch => "&#" + ch.charCodeAt(0) + ";") + '"' : "";
  return (index ? "\n\n" : "") + "**" + (personaId && /^[a-z0-9-]+$/.test(personaId) ? "[" + escaped(title) + "](#mira-persona-" + personaId + linkTitle + ")" : escaped(title)) + "**\n\n";
}

// Pinned stock chat.completion.chunk SSE wire conversion (C-R6: serialize each
// event once; every segment ends with its actual terminal finish_reason plus
// [DONE]; the original submitted model identity is preserved in every chunk).
const sseRecord = (payload) => new TextEncoder().encode(`data: ${payload}\n\n`);
export function sseDone() { return sseRecord("[DONE]"); }
export function stockChunk({ chunkId, model, created, delta, finishReason = null }) {
  if (typeof chunkId !== "string" || !chunkId || typeof model !== "string" || !model
    || !Number.isSafeInteger(created) || created < 0 || !delta || typeof delta !== "object" || Array.isArray(delta)
    || !(finishReason === null || typeof finishReason === "string")) throw bridgeError("MIRA_STREAM_ROW_INVALID");
  return sseRecord(JSON.stringify({
    id: chunkId, object: "chat.completion.chunk", created, model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }));
}
// One composed assistant row -> the ordered stock delta chunks (reasoning,
// content, tool_calls). The tool_call argument delta is the JSON string form.
export function assistantDeltaChunks({ text, reasoning, toolCalls, model, chunkId, created }) {
  const chunks = [];
  if (typeof reasoning === "string" && reasoning) chunks.push(stockChunk({ model, chunkId, created, delta: { reasoning_content: reasoning } }));
  if (typeof text === "string" && text) chunks.push(stockChunk({ model, chunkId, created, delta: { content: text } }));
  for (const [index, part] of (Array.isArray(toolCalls) ? toolCalls : []).entries()) {
    if (!part || part.type !== "toolCall") continue;
    chunks.push(stockChunk({ model, chunkId, created, delta: { tool_calls: [{
      index, id: part.id, type: "function",
      function: { name: part.name, arguments: JSON.stringify(part.arguments ?? {}) },
    }] } }));
  }
  return chunks;
}
// The actual terminal reason plus [DONE]; never a fabricated stop (callers
// pass "stop" only for a successful semantic run).
export function stockTerminalChunk({ model, chunkId, created, finishReason }) {
  return Object.freeze([stockChunk({ model, chunkId, created, delta: {}, finishReason }), sseDone()]);
}

// Pi assistant message -> exact browser assistant wire message (headings belong to
// browser projection only, never canonical assistant content).
export function assistantBrowserMessage(message, heading = "") {
  if (message?.role !== "assistant" || !Array.isArray(message.content)) throw bridgeError("MIRA_STREAM_ROW_INVALID");
  const text = message.content.filter((block) => block?.type === "text").map((block) => block.text ?? "").join("");
  const thinking = message.content.filter((block) => block?.type === "thinking").map((block) => block.thinking ?? "").join("");
  // E19: the stock browser persists the streamed assistant wire message with
  // its tool calls (arguments exactly as chunked on the SSE wire), so the
  // browser row message must carry the same OpenAI tool_calls array; the SSE
  // serializer emits byte-identical argument JSON, keeping row digests equal
  // to the vendor row digests on future history realization.
  const toolCalls = message.content.filter((block) => block?.type === "toolCall").map((part) => Object.freeze({ id: part.id, type: "function", function: Object.freeze({ name: part.name, arguments: JSON.stringify(part.arguments ?? {}) }) }));
  return Object.freeze({ role: "assistant", content: heading + text, ...(thinking ? { reasoning_content: thinking } : {}), ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
}

// One frozen browser row: closed seven-field shape with the exact presentation
// digests of the wire message this row carries.
export function browserRow({ message, id, parentId, kind, snapshotId, semanticAnchorId }) {
  if (!message || typeof id !== "string" || !(parentId === null || typeof parentId === "string") ||
    !["user", "assistant", "tool"].includes(kind) || !snapshotId || !(semanticAnchorId === null || typeof semanticAnchorId === "string"))
    throw bridgeError("MIRA_STREAM_ROW_INVALID");
  const digests = browserMessageCorrelationDigests(message);
  return Object.freeze({ id, parentId, kind, requestMessageSha256: digests.requestMessageSha256,
    requestMessageIdentitySha256: kind === "assistant" ? digests.requestMessageIdentitySha256 : null,
    snapshotId, semanticAnchorId });
}

// Deterministic minting for this turn's new browser rows: the largest existing
// n: counter in the admitted snapshot advances by one per new row. The wire owner
// emits the same IDs, so span publication and browser records cannot diverge.
export function createRowMinter(snapshot) {
  let next = 0;
  for (const node of snapshot?.nodes ?? []) {
    if (node?.id?.startsWith("n:")) {
      const value = Number.parseInt(node.id.slice(2), 10);
      if (Number.isSafeInteger(value) && value >= 0 && value + 1 > next) next = value + 1;
    }
  }
  return () => `n:${next++}`;
}

// Post-persistence publication: assert currentness, then delegate to the validated
// turn-projection owner. No retry after an uncertain append.
export function publishPendingTurn({ operation, session, manager, pending }) {
  operation.assertCurrent();
  session.assertCurrent();
  return beginTurnProjection(manager, pending);
}
export function publishCompletedTurn({ operation, session, manager, completed }) {
  (operation.assertSettlement ?? operation.assertCurrent)();
  (session.assertSettlement ?? session.assertCurrent)();
  return finishTurnProjection(manager, completed);
}

// Only the Pi-persisted user entry can anchor the browser's intervening
// instruction. Never infer it from assistant output or a later turn.
export function steeringRow(record, own, parentId, entryMessage, rowMessages) {
  const { id, text } = record.spanSteering;
  const first = own[0];
  const content = first?.role === "user" && entryMessage(first.id)?.content;
  if (!Array.isArray(content) || content.length !== 1 || content[0].type !== "text" ||
      content[0].text !== text || own.slice(1).some(item => item.role === "user"))
    throw bridgeError("MIRA_STREAM_ROW_INVALID");
  const message = Object.freeze({ role:"user", content:text });
  const row = browserRow({message, id, parentId, kind:"user", snapshotId:record.segmentSnapshotId, semanticAnchorId:first.id});
  rowMessages.set(row, {message});
  return row;
}
