import { portableSummary } from "../../lib/portable-summary.mjs";
import { matchesTruncatedDelivery } from "./truncated-delivery.mjs";
import { interruptedGroups } from "./interrupted-tool-history.mjs";
import { importPublicRound } from "./conference-context.mjs";
import { browserMessageIdentitySha256, browserMessageCorrelationDigests } from "./browser-message.mjs";
import { appendImportedMessages, readCorrelation, validateCorrelationData } from "./correlation.mjs";
import { canonicalizeRfc8785, validateBrowserPathSnapshot } from "./browser-path.mjs";
import { projectBrowserBranch, readTurnProjections } from "./turn-projection.mjs";
import { createHash } from "node:crypto";

const fail = () => { throw Object.assign(new Error("This conversation history could not be confirmed. Start a new conversation to continue."), { code: "MIRA_HISTORY_REALIZATION_INCOMPLETE", status: 409 }); };
const string = value => { if (typeof value !== "string") fail(); return value; };
const id = value => { string(value); if (!value || Buffer.byteLength(value) > 512 || /[\x00-\x1f\x7f]/u.test(value)) fail(); return value; };
const zeroUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
function json(value, depth = 0) {
  if (depth > 64) fail();
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") { if (!Number.isFinite(value)) fail(); return; }
  if (!value || typeof value !== "object") fail();
  for (const item of Array.isArray(value) ? value : Object.values(value)) json(item, depth + 1);
}
function content(value, images, audio = false) {
  if (typeof value === "string") return [{ type: "text", text: value }];
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) fail();
  return value.map(part => {
    if (part?.type === "text") return { type: "text", text: string(part.text) };
    if (audio && part?.type === "input_audio") {
      if (Object.keys(part).sort().join() !== "input_audio,type" || !part.input_audio ||
        Object.keys(part.input_audio).sort().join() !== "data,format" ||
        typeof part.input_audio.data !== "string" || !["wav","mp3"].includes(part.input_audio.format)) fail();
      return Object.freeze({ type:"input_audio", input_audio:Object.freeze({...part.input_audio}) });
    }
    if (!images || part?.type !== "image_url" || typeof part.image_url?.url !== "string") fail();
    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(part.image_url.url);
    if (!match || !match[2] || Buffer.from(match[2], "base64").toString("base64") !== match[2]) fail();
    return { type: "image", mimeType: match[1], data: match[2] };
  });
}
function provenance(message, kind) {
  const timestamp = message.timestamp ?? null, label = message.model ?? null;
  if (!(timestamp === null || typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp >= 0) ||
    !(label === null || typeof label === "string" && label.length > 0 && Buffer.byteLength(label) <= 4096)) fail();
  return { originalTimestamp: timestamp, originalModelLabel: label, usage: kind === "assistant" ? "unavailable-browser-import" : null };
}
// Only an authenticated prefix can supply the missing predecessor of a
// browser assistant suffix. Never authorize a dangling or duplicate result.
function afterCompletedTools(nodes, prefixLength, messages) {
  if (nodes[prefixLength]?.role !== "assistant") return false;
  let start = prefixLength;
  while (start && nodes[start - 1].role === "tool") start--;
  if (!start || start === prefixLength || nodes[start - 1].role !== "assistant") return false;
  const calls = messages[nodes[start - 1].requestIndex].tool_calls;
  const results = new Set(nodes.slice(start, prefixLength).map(node => messages[node.requestIndex].tool_call_id));
  return Array.isArray(calls) && results.size === prefixLength - start && results.size === calls.length &&
    new Set(calls.map(call => call.id)).size === calls.length && calls.every(call => results.has(call.id));
}
function convert(nodes, messages, importedAt, allowFinalTool = false, preparedUsers, interrupted, followsToolGroup) {
  const pending = new Map(), usedCalls = new Set(), converted = [], media = [];
  let previous = followsToolGroup ? "tool" : null, interruptedTail = false;
  for (const node of nodes) {
    const source = messages[node.requestIndex], kind = source.role, p = provenance(source, kind);
    if (kind !== "tool" && portableSummary(node.miraHandover)) p.summary = node.miraHandover;
    const timestamp = p.originalTimestamp ?? importedAt;
    let message;
    if (kind === "user") {
      if (interruptedTail) pending.clear();
      interruptedTail = false;
      if (pending.size || previous === "user") fail();
      const parts = content(source.content, true, true);
      const hasMedia = parts.some(part => part.type === "input_audio" || part.type === "image");
      const prepared = hasMedia ? preparedUsers?.get(node.id) : null;
      if (prepared && prepared.requestMessageSha256 !== node.requestMessageSha256) fail();
      if (hasMedia && !prepared) media.push(Object.freeze({ nodeId:node.id,
        requestMessageSha256:node.requestMessageSha256, parts:Object.freeze(parts.map(Object.freeze)) }));
      // An unresolved plan is not executable. Its whole browser/tool suffix
      // is validated now; only the existing media owner supplies Pi content.
      message = { role: "user", content:prepared?.content ?? (hasMedia ? [] : parts), timestamp };
    } else if (kind === "assistant") {
      if (pending.size || previous === null || previous === "assistant") fail();
      const parts = content(source.content, false);
      if (source.reasoning_content !== undefined && source.reasoning_content !== null) parts.unshift({ type: "thinking", thinking: string(source.reasoning_content) });
      interruptedTail = interrupted.has(node.id);
      const calls = source.tool_calls ?? [];
      if (!Array.isArray(calls) || calls.length > 128) fail();
      let groupBytes = 0;
      for (const call of calls) {
        if (call?.type !== "function") fail();
        const callId = id(call.id), name = id(call.function?.name), raw = string(call.function?.arguments);
        groupBytes += Buffer.byteLength(raw);
        if (Buffer.byteLength(raw) > 1048576 || groupBytes > 16 * 1048576 || usedCalls.has(callId)) fail();
        let args; try { args = JSON.parse(raw); } catch { fail(); }
        if (!args || typeof args !== "object" || Array.isArray(args)) fail(); json(args);
        usedCalls.add(callId); pending.set(callId, name); parts.push({ type: "toolCall", id: callId, name, arguments: args });
      }
      const qualified = source.provider !== undefined || source.api !== undefined;
      if (qualified && (!source.provider || !source.api || !source.model)) fail();
      message = { role: "assistant", content: parts, api: qualified ? id(source.api) : "openai-completions",
        provider: qualified ? id(source.provider) : "browser-import", model: qualified ? id(source.model) : p.originalModelLabel ?? "unavailable-browser-import",
        usage: zeroUsage(), stopReason: calls.length ? "toolUse" : "stop", timestamp };
    } else if (kind === "tool") {
      const callId = id(source.tool_call_id), name = pending.get(callId);
      if (!name || !(previous === "assistant" || previous === "tool") || source.name !== undefined && source.name !== name) fail();
      if (source.isError !== undefined && typeof source.isError !== "boolean") fail();
      pending.delete(callId);
      message = { role: "toolResult", toolCallId: callId, toolName: name, content: content(source.content, true), isError: interruptedTail || (source.isError ?? false), timestamp };
    } else fail();
    previous = kind; converted.push({ node, message, importProvenance: p });
  }
  if ((!interruptedTail && (pending.size || previous === "tool" && !allowFinalTool)) || previous === "user") fail();
  return { converted, media };
}

// Pure full-prefix validation precedes any branch/append operation.
export function prepareHistoricalImport({ manager, snapshot, messages, conversationId, personaId, targetIdentity, importedAt, intent = "user", preparedUsers }) {
  if (!Number.isFinite(importedAt) || importedAt < 0 || !validateBrowserPathSnapshot({ snapshot, messages, conversationId }).ok) fail();
  if (!["user", "append", "next-turn"].includes(intent)) fail();
  const trigger = snapshot.nodes.findIndex(node => node.id === snapshot.triggerUserId);
  if (trigger < 0) fail();
  const nodes = (intent === "user" ? snapshot.nodes.slice(0, trigger) : snapshot.nodes).filter(node => node.requestIndex !== null && node.role !== "system");
  if (intent !== "user" && nodes.at(-1)?.role !== (intent === "append" ? "assistant" : "tool")) fail();
  const allRecords = readCorrelation(manager);
  const allProjections = readTurnProjections(manager);
  const current = new Set(manager.getBranch().map(entry => entry.id));
  if (allProjections.some(record => record.data === null && current.has(record.entryId))) fail();
  const records = allRecords.filter(record => current.has(record.entryId));
  const projections = allProjections.filter(record => record.data !== null && current.has(record.entryId));
  if (records.some(({data}) => data.browserConversationId !== conversationId || data.personaId !== personaId) ||
    projections.some(record => record.pending.conversationId !== conversationId || record.pending.personaId !== personaId)) fail();
  const matching = (record, node) => record.data.browserAnchorId === node.id && record.data.kind === node.role && (record.data.requestMessageSha256 === node.requestMessageSha256 ||
    node.role === "assistant" && record.data.requestMessageIdentitySha256 === browserMessageIdentitySha256(messages[node.requestIndex]));
  // Existing C-R9 spans are the same persistent semantic evidence as legacy
  // correlations.  Neither representation may be treated as an unconfirmed
  // append merely because the other representation is absent.  Confirmation
  // evidence may also sit off the current branch: a correlation custom entry
  // is appended after its own message, and a later rebranch (or a sibling
  // regeneration) leaves that confirming entry on a sibling path.  The
  // binding itself — the message is the record's own ancestor on one vendor
  // path, enforced by readCorrelation — is what confirms the message, not the
  // record's current-branch position.  Divergent siblings still reject below
  // through the maximal-ancestor filter.
  const covered = new Set(allRecords.map(record => record.data.piEntryId));
  for (const projection of allProjections) {
    if (projection.data === null) continue;
    for (const id of projection.data.ownMessageIds) covered.add(id);
  }
  // Pi 1.5.0 persists the system prompt as diffed vendor `system` messages in the transcript
  // (replayed via getCurrentSystemMessage); they are prompt infrastructure without browser
  // anchors, so they never participate in the conversation-coverage requirement.
  if (manager.getBranch().some(entry => entry.type === "message" && entry.message?.role !== "system" && !covered.has(entry.id))) fail();
  let prefixLength = 0, ancestor = null;
  for (let length = nodes.length; length > 0; length--) {
    const candidates = [
      ...allRecords.filter(record => matching(record, nodes[length - 1])).map(record => ({ leafId: record.data.piEntryId })),
      ...allProjections.filter(record => record.data !== null).map(record => ({ leafId: record.entryId })),
    ];
    const valid = candidates.flatMap(candidate => {
      // The completed C-R9 span is the canonical browser projection.  Legacy
      // correlations remain a validated fallback inside that projector; this
      // importer never reconstructs a parallel browser branch itself.
      let projected;
      try { projected = projectBrowserBranch(manager, candidate.leafId, { throughBrowserAnchorId: nodes[length - 1].id }); }
      catch { return []; }
      if (!(projected.length === length && projected.every((row, index) => row.id === nodes[index].id &&
        row.parentId === nodes[index].parentId && row.kind === nodes[index].role && (row.requestMessageSha256 === nodes[index].requestMessageSha256 ||
          row.kind === "assistant" && (row.requestMessageIdentitySha256 ===
            browserMessageIdentitySha256(messages[nodes[index].requestIndex]) ||
            matchesTruncatedDelivery(manager, allProjections, row, messages[nodes[index].requestIndex])))))) return [];
      const last = projected.at(-1)?.semanticAnchorId;
      const semanticRows = projected.map(({ projectionEntryId, personaId, ...row }) => row);
      return typeof last === "string" || last === null ? [{ ...candidate, ancestor: last, equivalence: canonicalizeRfc8785(semanticRows) }] : [];
    });
    // Reasoning-only append can leave the displayed answer text unchanged. A
    // later explicitly linked segment dominates its own ancestor, not a sibling.
    const equivalent = new Map();
    for (const candidate of valid) {
      // Equivalent metadata observations may have distinct custom-entry IDs
      // while resolving to the same semantic Pi leaf.  Keep one provenance
      // representative before testing proper semantic descendants.
      equivalent.set(candidate.equivalence, candidate);
    }
    const maximal = [...equivalent.values()].filter(candidate => ![...equivalent.values()].some(other =>
      other !== candidate && other.ancestor !== candidate.ancestor &&
      manager.getBranch(other.leafId).some(entry => entry.id === candidate.ancestor)));
    if (maximal.length > 1) fail();
    if (maximal.length === 1) { prefixLength = length; ancestor = maximal[0].ancestor; break; }
  }
  // An existing matching anchor with incompatible lineage cannot be reimported
  // as new data.  Sibling-branch regenerations are included: an anchor already
  // realized anywhere in this manager's tree is not new data.
  const knownAnchors = new Set(allRecords.map(record => record.data.browserAnchorId));
  for (const projection of allProjections) {
    if (projection.data === null) continue;
    for (const row of projection.data.rows) knownAnchors.add(row.id);
  }
  if (nodes.slice(prefixLength).some(node => knownAnchors.has(node.id))) fail();
  // A confirmed prefix already has its exact Pi semantic realization.
  // Its raw browser audio/image parts are provenance, not input to a second
  // serializer. Convert only genuinely new historical messages.
  const { converted, media } = convert(nodes.slice(prefixLength), messages, importedAt, intent === "next-turn", preparedUsers, interruptedGroups(snapshot.nodes, messages), afterCompletedTools(nodes, prefixLength, messages));
  const additions = converted.map(value => ({ ...value,
    correlation: { version: 1, browserConversationId: conversationId, personaId, browserAnchorId: value.node.id,
      kind: value.node.role, ...browserMessageCorrelationDigests(messages[value.node.requestIndex]), snapshotId: snapshot.snapshotId,
      targetIdentity, importProvenance: value.importProvenance },
  }));
  for (const item of additions) validateCorrelationData({ ...item.correlation, piEntryId: "pending-import" });
  // Retain exact manager identity/leaf and immutable bytes, not executable request objects.
  return Object.freeze({ manager, leafId: manager.getLeafId(), entries: manager.getEntries().length,
    ancestor, prefixLength, unpreparedMedia:Object.freeze(media), requiresRebind: manager.getBranch().filter(entry => entry.type === "message").at(-1)?.id !== (ancestor ?? undefined) ||
      (projectBrowserBranch(manager).at(-1)?.id ?? null) !== (nodes.at(-1)?.id ?? null), additionsJson: canonicalizeRfc8785(additions),
    sourceDigest: createHash("sha256").update(canonicalizeRfc8785(messages)).digest("hex") });
}
export function realizeHistoricalImport(plan) {
  const { manager } = plan;
  if (plan.unpreparedMedia?.length) fail();
  if (manager.getLeafId() !== plan.leafId || manager.getEntries().length !== plan.entries) fail();
  const additions = JSON.parse(plan.additionsJson);
  if (!additions.length && !plan.requiresRebind) return Object.freeze({ ancestor: plan.ancestor, appended: 0 });
  // Caller has already disposed/joined any AgentSession bound to this manager.
  const activeMessages = manager.getBranch().filter(entry => entry.type === "message" && entry.message?.role !== "system");
  // When extending the current public prefix, keep its attached Pi summaries,
  // conference replies and correlation records on the same branch.
  if (!additions.length || (activeMessages.at(-1)?.id ?? null) !== plan.ancestor) {
    if (plan.ancestor === null) manager.resetLeaf(); else manager.branch(plan.ancestor);
  }
  let parent = plan.ancestor;
  if (additions[0]?.correlation.personaId && additions[0].node.role === "user") {
    let round = [];
    for (const item of additions) {
      if (item.node.role === "user" && round.length) {
        parent = importPublicRound(manager, round, parent);
        round = [];
      }
      round.push(item);
    }
    parent = importPublicRound(manager, round, parent);
    return Object.freeze({ ancestor: parent, appended: additions.length });
  }
  parent = appendImportedMessages(manager, additions, parent);
  return Object.freeze({ ancestor: parent, appended: additions.length });
}
