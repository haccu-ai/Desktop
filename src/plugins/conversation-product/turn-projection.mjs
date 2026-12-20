import { withInterruptedTools } from "./interrupted-tool-history.mjs";
import { validatePendingProjection, validateCompletedProjection } from "./turn-projection-schema.mjs";
import { applyCancelledDeliveries } from "./cancelled-delivery.mjs";
import { browserMessageCorrelationDigests } from "./browser-message.mjs";
import { readCorrelation } from "./correlation.mjs";
import { projectValidatedBranch } from "./turn-projection-branch.mjs";

const pendingType = "mira.browser.turn.pending.v1";
const completedType = "mira.browser.turn.projection.v1";
const uncertainManagers = new WeakSet();
const fail = () => { throw Object.assign(new Error("This conversation history could not be confirmed. Start a new conversation to continue."), { code: "MIRA_HISTORY_REALIZATION_INCOMPLETE", status: 409 }); };
const semantic = entry => entry?.type === "message" && ["user", "assistant", "toolResult"].includes(entry.message?.role);
const entry = (manager, id) => { const found = manager.getEntry(id); if (!found) fail(); return found; };
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const freeze = value => Object.freeze(value);
const appendProjection = (manager, type, data) => {
  if (uncertainManagers.has(manager)) fail();
  try { return manager.appendCustomEntry(type, data); }
  catch (error) { uncertainManagers.add(manager); throw error; }
};

function branch(manager, id = undefined) {
  const result = id === undefined ? manager.getBranch() : manager.getBranch(id);
  if (!Array.isArray(result)) fail();
  return result;
}
function pendingRecord(manager, pendingEntryId) {
  const value = entry(manager, pendingEntryId);
  if (value.type !== "custom" || value.customType !== pendingType) fail();
  return validatePendingProjection(value.data);
}
function semanticSuffix(manager, basePiEntryId, leafId = undefined) {
  const messages = branch(manager, leafId).filter(semantic);
  const base = basePiEntryId === null ? -1 : messages.findIndex(item => item.id === basePiEntryId);
  if (basePiEntryId !== null && base < 0) fail();
  return messages.slice(base + 1).map(item => item.id);
}
function validateCompletedData(manager, data, pending, leafId = undefined) {
  const suffix = semanticSuffix(manager, pending.basePiEntryId, leafId);
  if (suffix.length !== data.ownMessageIds.length || data.ownMessageIds.some((id, index) => suffix[index] !== id)) fail();
  const allowed = new Set([null, pending.basePiEntryId, ...data.ownMessageIds]);
  let previousRank = -1;
  for (const row of data.rows) {
    const rank = row.semanticAnchorId === null ? 0 : row.semanticAnchorId === pending.basePiEntryId ? 0 : data.ownMessageIds.indexOf(row.semanticAnchorId) + 1;
    if (rank < 0 || rank < previousRank || (!pending.conference || row.kind === "user") && row.snapshotId !== pending.snapshotId || !allowed.has(row.semanticAnchorId)) fail();
    previousRank = rank;
  }
  if (data.outcome === "unchanged" && (pending.mode !== "next-turn" || data.ownMessageIds.length || data.rows.length)) fail();
  if (data.outcome === "cancelled" && (pending.mode !== "user" || data.ownMessageIds.length || data.replaces !== null ||
    ![1, 2].includes(data.rows.length) || data.rows[0].kind !== "user" || data.rows[0].parentId !== pending.baseBrowserAnchorId ||
    data.rows.some(row => row.semanticAnchorId !== pending.basePiEntryId) ||
    data.rows.length === 2 && (data.rows[1].kind !== "assistant" || data.rows[1].parentId !== data.rows[0].id ||
      data.rows[1].requestMessageSha256 !== browserMessageCorrelationDigests({role:"assistant",content:""}).requestMessageSha256))) fail();
  if (!["unchanged", "cancelled"].includes(data.outcome) && pending.mode === "user" && !data.ownMessageIds.some(id => entry(manager, id).message?.role === "user")) fail();
  if (data.replaces !== null) {
    if (pending.mode !== "append") fail();
    const replaced = entry(manager, data.replaces.projectionEntryId);
    if (replaced.type !== "custom" || replaced.customType !== completedType) fail();
    const old = validateCompletedRecord(manager, replaced);
    const tail = old.data.rows.at(-1);
    if (!tail || tail.id !== data.replaces.browserAnchorId || tail.requestMessageSha256 !== data.replaces.previousRequestMessageSha256 ||
      !data.rows.length || data.rows[0].id !== tail.id || data.rows[0].kind !== "assistant" || data.rows[0].parentId !== tail.parentId ||
      pending.baseBrowserAnchorId !== tail.id) fail();
  } else {
    if (data.rows.length && data.rows[0].parentId !== pending.baseBrowserAnchorId) fail();
  }
}
function validateCompletedRecord(manager, record) {
  const data = validateCompletedProjection(record.data), pending = pendingRecord(manager, data.pendingEntryId);
  if (!branch(manager, record.id).some(item => item.id === data.pendingEntryId) || bytes(data) > 1048576) fail();
  validateCompletedData(manager, data, pending, record.id);
  return freeze({ entryId: record.id, data, pendingEntryId: data.pendingEntryId, pending });
}

function currentMappings(manager, projections, correlations) {
  const current = new Set(branch(manager).map(item => item.id));
  const mappings = [];
  for (const record of correlations) if (current.has(record.entryId)) mappings.push({
    conversationId: record.data.browserConversationId, personaId: record.data.personaId,
    piEntryId: record.data.piEntryId, browserAnchorId: record.data.browserAnchorId,
  });
  for (const record of projections) if (record.data !== null && current.has(record.entryId)) {
    for (const row of record.data.rows) mappings.push({
      conversationId: record.pending.conversationId, personaId: record.pending.personaId,
      piEntryId: row.semanticAnchorId, browserAnchorId: row.id,
    });
  }
  return mappings;
}

function authenticateBegin(manager, data, projections, correlations) {
  const current = new Set(branch(manager).map(item => item.id));
  if (projections.some(record => record.data === null && current.has(record.entryId))) fail();
  // Authenticate the same attested browser tail used by projectBrowserBranch.
  const mappings = currentMappings(manager, applyCancelledDeliveries(manager, projections), correlations);
  if (mappings.some(mapping => mapping.conversationId !== data.conversationId || mapping.personaId !== data.personaId)) fail();
  if (projections.some(record => record.data?.ownMessageIds.length === 0 && record.data.rows.length && current.has(record.entryId))) {
    const last = projectBrowserBranch(manager).at(-1);
    if (!last || last.id !== data.baseBrowserAnchorId || last.semanticAnchorId !== data.basePiEntryId) fail();
    return;
  }
  if (data.basePiEntryId === null) {
    if (data.baseBrowserAnchorId !== null || mappings.length) fail();
    return;
  }
  const base = mappings.filter(mapping => mapping.piEntryId === data.basePiEntryId);
  if (base.length === 1 && base[0].browserAnchorId === data.baseBrowserAnchorId) return;
  // Shared conference rows can map several browser IDs to one Pi answer.
  if (base.length < 2) fail();
  const tip = projectBrowserBranch(manager).at(-1);
  if (!tip || tip.semanticAnchorId !== data.basePiEntryId || tip.id !== data.baseBrowserAnchorId) fail();
}

export function beginTurnProjection(manager, value) {
  if (uncertainManagers.has(manager)) fail();
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.hasOwn(value, "version")) fail();
  const data = validatePendingProjection({ version: 1, ...value });
  const messages = branch(manager).filter(semantic), projections = readTurnProjections(manager), correlations = readCorrelation(manager);
  if (bytes(data) > 1048576 || (messages.at(-1)?.id ?? null) !== data.basePiEntryId ||
    (data.basePiEntryId !== null && !semantic(entry(manager, data.basePiEntryId))) ||
    (data.basePiEntryId === null && messages.length) ||
    manager.getEntries().some(record => record.type === "custom" && record.customType === pendingType &&
      pendingRecord(manager, record.id).turnId === data.turnId)) fail();
  authenticateBegin(manager, data, projections, correlations);
  return appendProjection(manager, pendingType, data);
}

export function finishTurnProjection(manager, value) {
  if (uncertainManagers.has(manager)) fail();
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.hasOwn(value, "version")) fail();
  const data = validateCompletedProjection({ version: 1, ...value });
  const pending = pendingRecord(manager, data.pendingEntryId);
  if (bytes(data) > 1048576) fail();
  if (!branch(manager).some(item => item.id === data.pendingEntryId) || manager.getEntries().some(record =>
    record.type === "custom" && record.customType === completedType && record.data?.pendingEntryId === data.pendingEntryId)) fail();
  validateCompletedData(manager, data, pending);
  if (pending.mode === "user" && data.outcome !== "cancelled") {
    const first = data.ownMessageIds[0], row = data.rows.find(item => item.kind === "user");
    if (!first || entry(manager, first).message?.role !== "user" || !row || row.semanticAnchorId !== first) fail();
  }
  const firstRow = data.rows[0];
  if (pending.mode === "append" && firstRow?.id === pending.baseBrowserAnchorId && data.replaces === null) fail();
  if (data.replaces !== null && firstRow?.id !== pending.baseBrowserAnchorId) fail();
  return appendProjection(manager, completedType, data);
}

export function readTurnProjections(manager) {
  if (uncertainManagers.has(manager)) fail();
  const pending = new Map();
  const completedPending = new Set();
  const records = [];
  for (const record of manager.getEntries()) {
    if (record.type !== "custom") continue;
    if (record.customType === pendingType) {
      if (pending.has(record.id)) fail();
      const value = pendingRecord(manager, record.id);
      const placeholder = { entryId: record.id, data: null, pendingEntryId: record.id, pending: value, remove: false };
      pending.set(record.id, placeholder);
      records.push(placeholder);
    }
    if (record.customType === completedType) {
      const value = validateCompletedRecord(manager, record);
      if (!pending.has(value.pendingEntryId) || completedPending.has(value.pendingEntryId)) fail();
      completedPending.add(value.pendingEntryId);
      pending.get(value.pendingEntryId).remove = true;
      records.push(value);
    }
  }
  const corrections = manager.getEntries().filter(e => e.customType === "mira.browser.conference-row-correction.v1");
  for (const change of corrections) {
    const index = records.findIndex(r => r.entryId === change.data?.entryId && r.data);
    const original = records[index];
    if (bytes(change.data) > 1048576 || !original || !original.pending.personaId || original.pending.conference ||
        original.data.outcome !== "success" || !branch(manager,change.id).some(e => e.id === original.entryId)) fail();
    const data = validateCompletedProjection({...original.data, rows:change.data.rows});
    validateCompletedData(manager,data,original.pending,original.entryId);
    records[index] = freeze({...original,data});
  }
  return freeze(withInterruptedTools(manager,records.filter(record => !record.remove)).map(record => {
    if (record.data !== null) return record;
    return freeze({ entryId: record.entryId, data: null, pendingEntryId: record.pendingEntryId, pending: record.pending });
  }));
}

export function projectBrowserBranch(manager, leafId, { throughBrowserAnchorId } = {}) {
  if (uncertainManagers.has(manager)) fail();
  const projections = readTurnProjections(manager);
  if (projections.some(record => record.data === null && branch(manager, leafId).some(item => item.id === record.entryId))) fail();
  return projectValidatedBranch({
    manager,
    leafId,
    projections: applyCancelledDeliveries(manager, projections),
    correlations: readCorrelation(manager),
    throughBrowserAnchorId,
  });
}
