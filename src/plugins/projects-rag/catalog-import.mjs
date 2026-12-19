// Import identity and the importer's provisional chat placements, as pure
// functions of catalog state. catalog.mjs applies them inside its own
// durable write, so each check and its effect commit together.
import { decodeTargetIdentity } from "../../lib/model-target-identity.mjs";

export function portableBinding(binding, key, targets, version = 2) {
  if (key === undefined) return binding;
  if (version !== 2 || typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key) || decodeTargetIdentity(binding)?.k !== "l")
    fail("MIRA_PERSONA_FILE_INVALID");
  if (targets.some(target => target.identity === binding)) return binding;
  const matches = targets.filter(target => target.target.provider === "local-runtime" && target.metadata.portableModelKey === key);
  return matches.length === 1 ? matches[0].identity : binding;
}

const ID = /^[a-z0-9-]{1,80}$/;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const text = (value, max) => typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") <= max;
const sameSet = (left, right) => left.length === right.length && [...left].sort().join("\u0000") === [...right].sort().join("\u0000");

export function validImportOrigin(value) {
  if (!plain(value)) return false;
  const keys = Object.keys(value);
  return keys.every((key) => ["app", "sourceId", "jobId"].includes(key)) && text(value.app, 64) && text(value.sourceId, 512) &&
    (!Object.hasOwn(value, "jobId") || text(value.jobId, 64));
}
export const sameOrigin = (left, right) => Boolean(left && right) && left.app === right.app && left.sourceId === right.sourceId &&
  (left.jobId ?? null) === (right.jobId ?? null);

// Only restore can attribute a persona to a job. Older records have no origin.
export function validPersonaOrigin(origin) {
  return validImportOrigin(origin) && origin.app === "mira" && origin.sourceId.startsWith("backup:persona:") && Boolean(origin.jobId);
}

// A project, portfolio or library record may carry an importOrigin; anything else
// about the record is checked by the caller without it.
export function splitOrigin(record) {
  if (!plain(record) || !Object.hasOwn(record, "importOrigin")) return { rest: record, ok: true };
  const { importOrigin, ...rest } = record;
  return { rest, ok: validImportOrigin(importOrigin) };
}

// The optional top-level importPlacements: conversation id -> { app, sourceId, projectIds }.
export function stateKeys(state) {
  return Object.keys(state ?? {}).filter((key) => key !== "importConfirmed" && key !== "importPlacements" && key !== "importUndo" && key !== "importWatch" && key !== "importMerges");
}
export function validatePlacements(state) {
  validateClaim(state);
  if (Object.hasOwn(state,"importConfirmed")) {
    const receipt = state.importConfirmed;
    if (!plain(receipt) || !text(receipt.jobId,64) || !validIds(receipt.ids)) fail("MIRA_CATALOG_INVALID");
  }
  if (Object.hasOwn(state, "importWatch")) {
    const watch = state.importWatch;
    for (const item of watch?.prior ? [watch, watch.prior] : [watch]) {
      if (!plain(item) || !text(item.jobId, 64) || !validIds(item.ids)) fail("MIRA_CATALOG_INVALID");
    }
  }
  if (Object.hasOwn(state, "importMerges")) {
    if (!Array.isArray(state.importMerges)) fail("MIRA_CATALOG_INVALID");
    const seen = new Set(), present = memberships(state);
    for (const row of state.importMerges) {
      if (!plain(row) || Object.keys(row).sort().join() !== "id,jobId,kind,projectId" || !text(row.jobId, 64)
        || !["portfolios", "libraries"].includes(row.kind) || !present(row)) fail("MIRA_CATALOG_INVALID");
      const key = [row.kind, row.id, row.projectId].join(":");
      if (seen.has(key)) fail("MIRA_CATALOG_INVALID");
      seen.add(key);
    }
  }
  if (!Object.hasOwn(state, "importPlacements")) return;
  const placements = state.importPlacements;
  if (!plain(placements)) fail("MIRA_CATALOG_INVALID");
  const projectIds = new Set(state.projects.map((row) => row.id));
  for (const [chat, entry] of Object.entries(placements)) {
    if (Object.hasOwn(entry ?? {}, "move") && (!plain(entry.move) || !text(entry.move.jobId, 64)
      || !Array.isArray(entry.move.before) || !entry.move.before.every((id) => typeof id === "string" && ID.test(id)))) fail("MIRA_CATALOG_INVALID");
    if (Object.hasOwn(entry ?? {}, "priorPersonas") && !state.personaChats[chat]) fail("MIRA_CATALOG_INVALID");
    if (!text(chat, 512) || !plain(entry) || !["app,projectIds,sourceId", "app,move,projectIds,sourceId"].includes(Object.keys(entry).filter(key => key !== "priorPersonas").sort().join()) || !text(entry.app, 64) || !text(entry.sourceId, 512) ||
        !Array.isArray(entry.projectIds) || new Set(entry.projectIds).size !== entry.projectIds.length ||
        entry.projectIds.some((id) => typeof id !== "string" || !ID.test(id) || id === "general" || !projectIds.has(id))) fail("MIRA_CATALOG_INVALID");
  }
}

export function findByImportOrigin(state, kind, origin) {
  if (kind === "personas" ? !validPersonaOrigin(origin) : !["projects", "portfolios", "libraries"].includes(kind) || !validImportOrigin(origin)) fail("MIRA_CATALOG_INVALID");
  return state[kind].find((row) => sameOrigin(row.importOrigin, origin)) ?? null;
}

// Any filing by the owner ends the importer's claim on those chats.
export function clearPlacements(next, conversationIds) {
  if (next.importWatch) {
    const changed = new Set(conversationIds);
    for (const watch of [next.importWatch, next.importWatch.prior]) if (watch) watch.ids = watch.ids.filter(id => !changed.has(id));
  }
  if (!next.importPlacements) return;
  for (const id of conversationIds) delete next.importPlacements[id];
  if (!Object.keys(next.importPlacements).length) delete next.importPlacements;
}
// Chats held by a project that is being removed.
export const chatsHolding = (next, projectId) => Object.entries(next.chats).filter(([, ids]) => ids.includes(projectId)).map(([chat]) => chat);

function checkTarget(next, conversationId, projectIds, origin) {
  if (!text(conversationId, 512) || !Array.isArray(projectIds) || new Set(projectIds).size !== projectIds.length ||
      projectIds.some((id) => typeof id !== "string" || !ID.test(id) || id === "general" || !next.projects.some((row) => row.id === id)) ||
      !plain(origin) || !text(origin.app, 64) || !text(origin.sourceId, 512)) fail("MIRA_CATALOG_INVALID");
}
function setChat(next, conversationId, projectIds) {
  if (projectIds.length || next.personaChats?.[conversationId]) next.chats[conversationId] = [...projectIds];
  else delete next.chats[conversationId];
}

// Places an imported chat that has no membership, recording the placement.
// Returns null when the same placement is already recorded.
export function placeImportedChat(next, conversationId, projectIds, origin) {
  checkTarget(next, conversationId, projectIds, origin);
  const current = next.chats[conversationId] ?? [];
  const entry = next.importPlacements?.[conversationId];
  if (entry) {
    if (entry.app !== origin.app || entry.sourceId !== origin.sourceId || !sameSet(current, entry.projectIds) || !sameSet(projectIds, entry.projectIds)) fail("MIRA_IMPORT_CHAT_FILED");
    return null;
  }
  if (current.length) fail("MIRA_IMPORT_CHAT_FILED");
  // The last confirming job can lose its reply. An absent placement after
  // that job filed this chat means the owner has since revoked the claim.
  if (origin.jobId) {
    if (!text(origin.jobId,64)) fail("MIRA_CATALOG_INVALID");
    if (next.importConfirmed?.jobId !== origin.jobId) next.importConfirmed = {jobId:origin.jobId,ids:[]};
    if (next.importConfirmed.ids.includes(conversationId)) fail("MIRA_IMPORT_CHAT_FILED");
    next.importConfirmed.ids.push(conversationId);
  }
  setChat(next, conversationId, projectIds);
  next.importPlacements = { ...(next.importPlacements ?? {}), [conversationId]: { app: origin.app, sourceId: origin.sourceId, projectIds: [...projectIds] } };
  return { revision: next.revision + 1, projectIds: [...projectIds], sourceIds: [], personaIds: [] };
}

// Moves a provisionally placed chat only while the placement is still
// exactly the importer's; the claim ends with the move.
export function moveImportedChat(next, conversationId, projectIds, origin) {
  checkTarget(next, conversationId, projectIds, origin);
  const entry = next.importPlacements?.[conversationId];
  const current = next.chats[conversationId] ?? [];
  if (!entry || entry.app !== origin.app || entry.sourceId !== origin.sourceId || !sameSet(current, entry.projectIds)) fail("MIRA_IMPORT_MOVED_SINCE");
  setChat(next, conversationId, projectIds);
  if (origin.jobId) {
    entry.move = { jobId: origin.jobId, before: [...current] };
    entry.projectIds = [...projectIds];
  } else clearPlacements(next, [conversationId]);
  return { revision: next.revision + 1, projectIds: [...new Set([...current, ...projectIds])], sourceIds: [], personaIds: [] };
}

// Undo: returns a chat the importer filed to where it was (no membership),
// only while the placement is still exactly the importer's.
export function unplaceImportedChat(next, conversationId, origin) {
  const entry = next.importPlacements?.[conversationId];
  const current = next.chats[conversationId] ?? [];
  if (!entry || entry.app !== origin?.app || entry.sourceId !== origin?.sourceId || !sameSet(current, entry.projectIds)) fail("MIRA_IMPORT_MOVED_SINCE");
  clearPlacements(next, [conversationId]);
  // Revert only this placement. A user roster edit revokes the placement.
  const personaIds = [next.personaChats?.[conversationId], entry.priorPersonas]
    .flatMap(roster => Object.values(roster?.selections ?? {}).flatMap(selection => selection.personaIds));
  if (entry.priorPersonas) next.personaChats[conversationId] = entry.priorPersonas;
  else if (next.personaChats) delete next.personaChats[conversationId];
  setChat(next, conversationId, []);
  return { revision: next.revision + 1, projectIds: [...current], sourceIds: [], personaIds: [...new Set(personaIds)] };
}

// The catalogue queue owns the filing claim. Every filing writer crosses
// this check inside mutate, before the replacement file is published.
const validIds = ids => Array.isArray(ids) && ids.every(id => text(id, 512)) && new Set(ids).size === ids.length;
function validateClaim(state) {
  if (!Object.hasOwn(state, "importUndo")) return;
  const claim = state.importUndo;
  if (!plain(claim) || !text(claim.jobId, 64) || !Number.isSafeInteger(claim.revision)
    || claim.revision < 1 || claim.revision > state.revision || !validIds(claim.ids)
    || !validIds(claim.replacements ?? [])) fail("MIRA_CATALOG_INVALID");
}
// Membership receipts are local to the catalog and survive exactly as long as the added link.
function memberships(state) {
  const groups = new Map();
  for (const kind of ["portfolios", "libraries"]) for (const row of state[kind]) groups.set(kind + ":" + row.id, new Set(row.projectIds));
  return row => typeof row.id === "string" && groups.get(row.kind + ":" + row.id)?.has(row.projectId);
}
export function mergedIds(state, kind, id, jobId) {
  return (state.importMerges ?? []).filter(row => row.kind === kind && row.id === id && row.jobId === jobId).map(row => row.projectId);
}
export function changeMembership(next, kind, id, projectIds, jobId, remove, now) {
  if (!["portfolios", "libraries"].includes(kind) || !Array.isArray(projectIds) || new Set(projectIds).size !== projectIds.length
    || projectIds.some(key => typeof key !== "string" || !ID.test(key)) || (jobId !== undefined && !text(jobId, 64))) fail("MIRA_CATALOG_INVALID");
  const row = next[kind].find(item => item.id === id);
  if (remove && !row) return null;
  if (!row || (!remove && projectIds.some(key => !next.projects.some(item => item.id === key)))) fail("MIRA_CATALOG_INVALID");
  const allowed = remove && jobId ? new Set(mergedIds(next, kind, id, jobId)) : null;
  const current = new Set(row.projectIds);
  const changed = projectIds.filter(key => (!allowed || allowed.has(key)) && current.has(key) === remove);
  if (!changed.length) return null;
  if (remove) row.projectIds = row.projectIds.filter(key => !changed.includes(key));
  else {
    row.projectIds.push(...changed);
    if (jobId) for (const projectId of changed) (next.importMerges ??= []).push({ kind, id, projectId, jobId });
  }
  row.revision += 1;
  row.updatedAt = now().toISOString();
  return { revision: next.revision + 1, projectIds: changed, sourceIds: [], personaIds: [] };
}
export function protectFiling(state, next) {
  if (next.importMerges) {
    next.importMerges = next.importMerges.filter(memberships(next));
    if (!next.importMerges.length) delete next.importMerges;
  }
  for (const watch of [next.importWatch, next.importWatch?.prior]) {
    if (!watch || ![state.importWatch?.jobId,state.importWatch?.prior?.jobId].includes(watch.jobId)) continue;
    watch.ids = watch.ids.filter(id => ["chats", "personaChats", "importPlacements"].every(key =>
      JSON.stringify(state[key]?.[id]) === JSON.stringify(next[key]?.[id])));
  }
  const claim = state.importUndo;
  if (!claim || !next.importUndo) return;
  for (const id of [...claim.ids, ...claim.replacements ?? []]) {
    for (const key of ["chats", "personaChats", "importPlacements"]) {
      if (JSON.stringify(state[key]?.[id]) !== JSON.stringify(next[key]?.[id])) fail("MIRA_PROJECT_SCOPE_STALE");
    }
  }
}
const invalidation = (next) => ({ revision: next.revision + 1, projectIds: [], sourceIds: [], personaIds: [] });
// Save the one overwrite set once. A retry never renews a revoked filing.
export function watchReplacements(next, jobId, ids, previous) {
  if (next.importWatch?.jobId === jobId) return null;
  if (next.importUndo || !text(jobId, 64) || !validIds(ids)) fail("MIRA_CATALOG_INVALID");
  const old = [next.importWatch, next.importWatch?.prior].find(row => row && row.jobId === previous);
  next.importWatch = { jobId, ids: [...ids], ...(old ? {prior:{ jobId:old.jobId, ids:old.ids }} : {}) };
  return invalidation(next);
}
export function reserveFiling(next, jobId, app, chats, replacements = []) {
  if (next.importUndo) {
    if (next.importUndo.jobId !== jobId) fail("MIRA_CHAT_IMPORT_BUSY");
    return null;
  }
  const ids = [];
  for (const [sourceId, row] of Object.entries(chats)) {
    const id = row.conversationId, placement = next.importPlacements?.[id];
    if (row.state === "moved" || placement?.move) continue;
    if (!placement || placement.app !== app || placement.sourceId !== sourceId
      || !sameSet(placement.projectIds, row.projectIds) || !sameSet(next.chats[id] ?? [], row.projectIds)) continue;
    ids.push(id);
  }
  if (!text(jobId, 64) || new Set(ids).size !== ids.length) fail("MIRA_CATALOG_INVALID");
  const current = [next.importWatch, next.importWatch?.prior].find(row => row?.jobId === jobId);
  const watched = new Set(current?.ids ?? []);
  next.importUndo = { jobId, revision: next.revision + 1, ids, replacements: replacements.filter(id => watched.has(id)) };
  return invalidation(next);
}
export function settleFiling(next, jobId, revision, removed) {
  const claim = next.importUndo;
  if (!claim || claim.jobId !== jobId || claim.revision !== revision) fail("MIRA_CHAT_IMPORT_STALE");
  const allowed = new Set(claim.ids), change = invalidation(next);
  for (const id of removed) {
    if (!allowed.delete(id)) fail("MIRA_CHAT_IMPORT_STALE");
    const update = unplaceImportedChat(next, id, next.importPlacements[id]);
    change.projectIds.push(...update.projectIds);
    change.personaIds.push(...update.personaIds);
  }
  for (const [id, placement] of Object.entries(next.importPlacements ?? {})) {
    if (placement.move?.jobId !== jobId || !sameSet(next.chats[id] ?? [], placement.projectIds)) continue;
    const previous = placement.move.before;
    if (!previous.every((project) => next.projects.some((row) => row.id === project))) continue;
    change.projectIds.push(...placement.projectIds, ...previous);
    setChat(next, id, previous);
    placement.projectIds = [...previous];
    delete placement.move;
  }
  if (next.importWatch?.jobId === jobId || next.importWatch?.prior?.jobId === jobId) delete next.importWatch;
  if (next.importConfirmed?.jobId === jobId) delete next.importConfirmed;
  delete next.importUndo;
  return change;
}
