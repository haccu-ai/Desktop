import { portableSummary } from "../../lib/portable-summary.mjs";
import { canonicalizeRfc8785 } from "./browser-path.mjs";

const customType = "mira.browser.correlation.v1";
const pendingProjectionType = "mira.browser.turn.pending.v1";
const completedProjectionType = "mira.browser.turn.projection.v1";
const uncertainManagers = new WeakSet();
const fail = () => { throw Object.assign(new Error("This conversation history could not be confirmed. Start a new conversation to continue."), { code: "MIRA_HISTORY_REALIZATION_INCOMPLETE", status: 409 }); };
const bounded = (value, limit = 512) => typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= limit;
const anchor = value => bounded(value) && /^(?:s:.+|n:-?(?:0|[1-9][0-9]*))$/u.test(value);
const snapshot = value => typeof value === "string" && /^[A-Za-z0-9_-]{22}$/u.test(value) && Buffer.from(value, "base64url").length === 16;
const fields = ["version", "browserConversationId", "personaId", "browserAnchorId", "kind", "piEntryId", "requestMessageSha256", "snapshotId", "targetIdentity"];
export function validateCorrelationData(data) {
  if (!data || typeof data !== "object" || Array.isArray(data) ||
    Object.keys(data).some(key => !fields.includes(key) && key !== "importProvenance" && key !== "continuationOf" && key !== "requestMessageIdentitySha256") ||
    fields.some(key => !Object.hasOwn(data, key)) || data.version !== 1 ||
    !bounded(data.browserConversationId) || !(data.personaId === null || bounded(data.personaId)) ||
    !anchor(data.browserAnchorId) || !["user", "assistant", "tool"].includes(data.kind) ||
    !bounded(data.piEntryId) || !/^[a-f0-9]{64}$/.test(data.requestMessageSha256 || "") ||
    !snapshot(data.snapshotId) || !bounded(data.targetIdentity, 8192) || !/^mt1\.[A-Za-z0-9_-]+$/.test(data.targetIdentity)) fail();
  const result = Object.fromEntries(fields.map(key => [key, data[key]]));
  if (Object.hasOwn(data, "requestMessageIdentitySha256")) {
    if (data.kind !== "assistant" || !/^[a-f0-9]{64}$/.test(data.requestMessageIdentitySha256 || "")) fail();
    result.requestMessageIdentitySha256 = data.requestMessageIdentitySha256;
  }
  if (Object.hasOwn(data, "importProvenance")) {
    const p = data.importProvenance;
    if (!p || Object.keys(p).filter(k => k !== "summary").sort().join(",") !== "originalModelLabel,originalTimestamp,usage" ||
      (Object.hasOwn(p,"summary") && (data.kind === "tool" || !portableSummary(p.summary))) ||
      !(p.originalTimestamp === null || typeof p.originalTimestamp === "number" && Number.isFinite(p.originalTimestamp) && p.originalTimestamp >= 0) ||
      !(p.originalModelLabel === null || bounded(p.originalModelLabel, 4096)) ||
      p.usage !== (data.kind === "assistant" ? "unavailable-browser-import" : null)) fail();
    result.importProvenance = Object.freeze({ originalTimestamp: p.originalTimestamp, originalModelLabel: p.originalModelLabel, usage: p.usage, ...(p.summary ? {summary:p.summary} : {}) });
  }
  if (Object.hasOwn(data, "continuationOf")) {
    if (data.kind !== "assistant" || Object.hasOwn(data, "importProvenance") || !bounded(data.continuationOf)) fail();
    result.continuationOf = data.continuationOf;
  }
  return Object.freeze(result);
}
function messageFor(manager, data) {
  const entry = manager.getEntry(data.piEntryId);
  if (entry?.type !== "message" || entry.message?.role !== (data.kind === "tool" ? "toolResult" : data.kind)) fail();
  return entry;
}
function boundRecord(manager, entry) {
  if (uncertainManagers.has(manager)) fail();
  const data = validateCorrelationData(entry.data); messageFor(manager, data);
  // Custom metadata must follow its actual message on this same vendor branch.
  if (entry.parentId !== data.piEntryId && !manager.getBranch(entry.id).some(item => item.id === data.piEntryId)) fail();
  if (data.continuationOf) validateContinuation(manager, data);
  return Object.freeze({ entryId: entry.id, data });
}
function validateContinuation(manager, data) {
  const previous = manager.getEntry(data.continuationOf);
  if (previous?.type !== "custom" || previous.customType !== customType) fail();
  const old = validateCorrelationData(previous.data); messageFor(manager, old);
  if (old.kind !== "assistant" || old.browserConversationId !== data.browserConversationId ||
    old.personaId !== data.personaId || old.browserAnchorId !== data.browserAnchorId || old.piEntryId === data.piEntryId) fail();
  const messages = manager.getBranch(data.piEntryId).filter(entry => entry.type === "message");
  if (messages.at(-2)?.id !== old.piEntryId) fail();
}
export function readCorrelation(manager) {
  if (uncertainManagers.has(manager)) fail();
  const records = [], seen = new Map(), earlier = new Set();
  for (const entry of manager.getEntries()) {
    if (entry.type !== "custom" || entry.customType !== customType) continue;
    const record = boundRecord(manager, entry), d = record.data;
    if (d.continuationOf && !earlier.has(d.continuationOf)) fail();
    earlier.add(entry.id);
    const key = correlationKey(d);
    if (seen.has(key) && canonicalizeRfc8785(seen.get(key)) !== canonicalizeRfc8785(d)) fail();
    seen.set(key, d); records.push(record);
  }
  return Object.freeze(records);
}
// A historical import is one synchronous append sequence. Validate the
// existing keys once; never reuse this index outside the sequence.
function correlationKey(d) {
  return canonicalizeRfc8785([d.browserConversationId, d.personaId, d.snapshotId, d.browserAnchorId]);
}
export function appendImportedMessages(manager, additions, parent) {
  const keys = new Set();
  for (const entry of manager.getEntries()) {
    if (entry.type === "custom" && entry.customType === customType)
      keys.add(correlationKey(validateCorrelationData(entry.data)));
  }
  for (const item of additions) {
    const piEntryId = manager.appendMessage(item.message);
    appendChecked(manager, { ...item.correlation, piEntryId }, parent, keys);
    parent = piEntryId;
  }
  return parent;
}
export function appendCorrelation(manager, value, { expectedParentId } = {}) {
  return appendChecked(manager, value, expectedParentId);
}
function appendChecked(manager, value, expectedParentId, keys) {
  if (uncertainManagers.has(manager)) fail();
  const data = validateCorrelationData(value); messageFor(manager, data);
  if (data.continuationOf) validateContinuation(manager, data);
  // Caller supplies the exact preceding semantic Pi message, including null at root.
  if (!(expectedParentId === null || bounded(expectedParentId))) fail();
  // Pi gives us both the active leaf and direct parent ids. Use them
  // for adjacent message/correlation pairs; retain branch checks for forks.
  const message = manager.getEntry(data.piEntryId);
  const previous = manager.getEntry(message.parentId);
  if (manager.getLeafId() !== data.piEntryId || previous?.type !== "custom" || previous.customType !== customType ||
      previous.parentId !== expectedParentId || manager.getEntry(expectedParentId)?.type !== "message") {
    const messages = manager.getBranch(data.piEntryId).filter(entry => entry.type === "message");
    if (messages.at(-1)?.id !== data.piEntryId || (messages.at(-2)?.id ?? null) !== expectedParentId ||
      !manager.getBranch().some(entry => entry.id === data.piEntryId)) fail();
  }
  const key = correlationKey(data);
  if (keys) {
    if (keys.has(key)) fail();
    keys.add(key);
  } else for (const entry of manager.getEntries()) {
    if (entry.type === "custom" && entry.customType === customType &&
        correlationKey(validateCorrelationData(entry.data)) === key) fail();
  }
  try { return manager.appendCustomEntry(customType, data); }
  catch (error) { uncertainManagers.add(manager); throw error; }
}

// One frozen browser row can be several consecutive, explicitly linked Pi segments.
export function correlatedBrowserBranch(manager, leafId, records = readCorrelation(manager)) {
  const byPi = new Map();
  for (const record of records) {
    const list = byPi.get(record.data.piEntryId) || []; list.push(record); byPi.set(record.data.piEntryId, list);
  }
  const rows = [];
  for (const entry of manager.getBranch(leafId).filter(entry => entry.type === "message")) {
    const matches = byPi.get(entry.id); if (!matches?.length) fail();
    const first = matches[0].data;
    if (matches.some(({data}) => ["browserConversationId", "personaId", "browserAnchorId", "kind", "continuationOf"].some(key => data[key] !== first[key]))) fail();
    if (first.continuationOf) {
      const previous = rows.at(-1), old = manager.getEntry(first.continuationOf)?.data;
      if (!previous || previous.entryIds.at(-1) !== old?.piEntryId || previous.browserAnchorId !== first.browserAnchorId) fail();
      previous.entryIds.push(entry.id); previous.correlations = matches;
    } else rows.push({ browserAnchorId: first.browserAnchorId, kind: first.kind, entryIds: [entry.id], correlations: matches });
  }
  return Object.freeze(rows.map(row => Object.freeze({ ...row, entryIds: Object.freeze(row.entryIds), correlations: Object.freeze(row.correlations) })));
}

const receiptFields = ["coordinatorId", "snapshotId", "conversationId", "triggerUserId", "outputAssistantId", "receiptParentId"];
function receiptValue(value) {
  if (!value || !bounded(value.coordinatorId) || !snapshot(value.snapshotId) || !bounded(value.conversationId) ||
    ![value.triggerUserId, value.outputAssistantId, value.receiptParentId].every(anchor)) fail();
  return Object.freeze(Object.fromEntries(receiptFields.map(key => [key, value[key]])));
}
export function createReceiptTombstones({ readCompletedProjection } = {}) {
  if (readCompletedProjection !== undefined && typeof readCompletedProjection !== "function") fail();
  const entries = new Map();
  function expire(now = Date.now()) {
    let count = 0;
    for (const [id, entry] of entries) if (entry.expiresAt < now) { entries.delete(id); count++; }
    return count;
  }
  function validate(value, now = Date.now()) {
    expire(now);
    const entry = entries.get(value?.snapshotId);
    if (!entry) return { status: 404 };
    if (receiptFields.some(key => value[key] !== entry[key])) return { status: 409 };
    return entry.received ? { status: 204, duplicate: true, ...(entry.summary ? {summary: entry.summary} : {}) } : { status: 204, entry };
  }
  return Object.freeze({
    create(value, completed, now = Date.now()) {
      const receipt = receiptValue(value); expire(now);
      if (!Number.isFinite(now) || !Array.isArray(completed) || !completed.length || entries.has(receipt.snapshotId)) fail();
      for (const witness of completed) {
        const { manager, correlationEntryId, projectionEntryId, personaId } = witness || {};
        if (!manager?.isPersisted?.() || !(personaId === null || bounded(personaId))) fail();
        if (projectionEntryId !== undefined) {
          if (correlationEntryId !== undefined || !readCompletedProjection) fail();
          const projection = readCompletedProjection(manager, projectionEntryId), data = projection?.data;
          // E19 repair: identify the receipt's claimed output row by ID (the
          // first assistant row, anchored under the receipt parent) instead of
          // assuming it is the span's last row; tool rows and later
          // continuation assistant rows chain beneath it in the same span.
          const row = data?.rows?.find((candidate) => candidate.id === receipt.outputAssistantId);
          const persisted = manager.getEntry(projectionEntryId);
          const pendingEntry = manager.getEntry(data?.pendingEntryId);
          if (!projection || projection.entryId !== projectionEntryId || persisted?.type !== "custom" || persisted.customType !== completedProjectionType ||
            canonicalizeRfc8785(persisted.data) !== canonicalizeRfc8785(data) ||
            pendingEntry?.type !== "custom" || pendingEntry.customType !== pendingProjectionType || canonicalizeRfc8785(pendingEntry.data) !== canonicalizeRfc8785(projection.pending) ||
            data.outcome !== "success" || !row || row.kind !== "assistant" ||
            row.parentId !== receipt.receiptParentId || row.snapshotId !== receipt.snapshotId ||
            projection.pending?.conversationId !== receipt.conversationId || projection.pending?.personaId !== personaId) fail();
          continue;
        }
        const entry = manager.getEntry(correlationEntryId);
        if (entry?.type !== "custom" || entry.customType !== customType) fail();
        const { data } = boundRecord(manager, entry);
        if (data.kind !== "assistant" || data.importProvenance || data.personaId !== personaId || data.browserConversationId !== receipt.conversationId || data.browserAnchorId !== receipt.outputAssistantId || data.snapshotId !== receipt.snapshotId) fail();
      }
      // Assistant append triggers Pi's native initial flush; successful custom append precedes this call.
      // A completed single-person conversation is the only portable scope.
      // Never mix a private roundtable participant's history into a public turn.
      const witness = completed.length === 1 && completed[0].personaId === null ? completed[0] : null;
      const summary = witness && checkpointForExport(witness);
      entries.set(receipt.snapshotId, { ...receipt, expiresAt: now + 30000, received: false, ...(summary ? {summary} : {}) });
    },
    validate,
    commit(snapshotId) { const entry = entries.get(snapshotId); if (entry) entry.received = true; },
    expire,
    receipt(value, now = Date.now()) {
      const result = validate(value, now);
      if (result.entry) result.entry.received = true;
      return result;
    },
    clear() { entries.clear(); },
  });
}

// Stop at the previous completed turn, not the beginning of a long thread.
// A failed optional projection must never change acknowledgement semantics.
function checkpointForExport({manager,projectionEntryId,correlationEntryId}) {
  try {
    const seen = new Set();
    let id = manager.getEntry(projectionEntryId ?? correlationEntryId)?.parentId;
    while (id && !seen.has(id)) {
      seen.add(id);
      const entry = manager.getEntry(id);
      if (!entry || entry.type === "branch_summary" || entry.customType === completedProjectionType) return;
      if (entry.type === "compaction") return entry.details?.recentImport ? undefined : portableSummary(entry.summary);
      id = entry.parentId;
    }
  } catch { /* Transcript and native backup are unaffected. */ }
}
