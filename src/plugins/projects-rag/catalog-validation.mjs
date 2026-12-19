import { decodeTargetIdentity } from "../../lib/model-target-identity.mjs";
import { validPersonaOrigin, splitOrigin, stateKeys, validatePlacements } from "./catalog-import.mjs";

export const KINDS = new Set(["projects", "libraries", "portfolios", "personas"]);
// The closed durable source-owner class the live source writer enforces; a
// persona owns private files by its real id only (validated against state).
const SOURCE_KINDS = new Set(["projects", "libraries", "portfolios", "personas"]);
export const ID = /^[a-z0-9-]{1,80}$/;
export const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
export const plain = (value) => value !== null && typeof value === "object" &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
export const frozen = (value) => {
  if (value && typeof value === "object") for (const child of Object.values(value)) frozen(child);
  return Object.freeze(value);
};
export const copy = (value) => structuredClone(value);
const timestamp = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));
export const revision = (value) => Number.isSafeInteger(value) && value > 0;
const string = (value, low, high) => typeof value === "string" && value.length >= low && value.length <= high;
export const title = (value) => {
  if (typeof value !== "string") fail("MIRA_CATALOG_INVALID");
  const output = value.trim().replace(/(^|\s)([^\p{L}\p{N}]*)(\p{Ll})/gu,
    (_, prefix, punctuation, letter) => `${prefix}${punctuation}${letter.toUpperCase()}`);
  if (!string(output, 1, 80)) fail("MIRA_CATALOG_INVALID");
  return output;
};
export const trimmed = (value, low, high) => {
  if (typeof value !== "string") fail("MIRA_CATALOG_INVALID");
  const output = value.trim(); if (!string(output, low, high)) fail("MIRA_CATALOG_INVALID"); return output;
};
export function applyPersonaBinding(record, input) {
  if (Object.hasOwn(input, "discussionPrompt")) {
    const value = trimmed(input.discussionPrompt, 0, 20000);
    if (value) record.discussionPrompt = value;
    else delete record.discussionPrompt;
  }
  if (Object.hasOwn(input, "colour")) {
    if (typeof input.colour !== "string" || !/^#[0-9a-f]{6}$/i.test(input.colour)) fail("MIRA_CATALOG_INVALID");
    record.colour = input.colour.toLowerCase();
  }
  if (!Object.hasOwn(input, "modelBinding")) return record;
  if (input.modelBinding === null) delete record.modelBinding;
  else {
    if (!decodeTargetIdentity(input.modelBinding)) fail("MIRA_CATALOG_INVALID");
    record.modelBinding = input.modelBinding;
  }
  return record;
}
export const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const recordFields = new Set(["id", "name", "summary", "system", "revision", "createdAt", "updatedAt"]);
const collectionFields = new Set(["id", "name", "description", "projectIds", "revision", "createdAt", "updatedAt"]);
const personaFields = new Set(["id", "title", "instructions", "revision", "createdAt", "updatedAt"]);
const keysExactly = (value, fields) => plain(value) && Object.keys(value).length === fields.size &&
  Object.keys(value).every((key) => fields.has(key));
export const ids = (value) => Array.isArray(value) && value.every((id) => typeof id === "string" && ID.test(id)) &&
  new Set(value).size === value.length;
// A project or portfolio may also carry the import identity it was created with.
const validRecord = (input) => { const { rest: record, ok } = splitOrigin(input); return ok && keysExactly(record, recordFields) && ID.test(record.id) &&
  string(record.name, 1, 80) && string(record.summary, 0, 1000) && typeof record.system === "boolean" &&
  revision(record.revision) && timestamp(record.createdAt) && timestamp(record.updatedAt); };
const validCollection = (input) => { const { rest: record, ok } = splitOrigin(input); return ok && keysExactly(record, collectionFields) && ID.test(record.id) &&
  string(record.name, 1, 80) && string(record.description, 0, 1000) && ids(record.projectIds) &&
  revision(record.revision) && timestamp(record.createdAt) && timestamp(record.updatedAt); };
const boundPersonaFields = new Set([...personaFields, "modelBinding", "discussionPrompt"]);
const validPersona = (record) => plain(record) && Object.keys(record).every(key => boundPersonaFields.has(key) || key === "colour") &&
  (!Object.hasOwn(record,"discussionPrompt") || string(record.discussionPrompt, 1, 20000)) &&
  (!Object.hasOwn(record,"colour") || /^#[0-9a-f]{6}$/.test(record.colour)) &&
  (!Object.hasOwn(record,"modelBinding") || decodeTargetIdentity(record.modelBinding)) && ID.test(record.id) &&
  string(record.title, 1, 80) && string(record.instructions, 1, 20000) && revision(record.revision) &&
  timestamp(record.createdAt) && timestamp(record.updatedAt);
export const closed = (object, keys) => plain(object) && Object.keys(object).length === keys.length && keys.every((key) => Object.hasOwn(object, key));
const sourceFields = new Set(["id", "ownerKind", "ownerId", "name", "revision", "contentHash", "contentRef", "format", "bytes", "createdAt", "origin", "typedMemory"]);
export const validSource = (source) => keysExactly(source, sourceFields) && typeof source.id === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(source.id) && SOURCE_KINDS.has(source.ownerKind) && ID.test(source.ownerId) &&
  string(source.name, 1, 180) && revision(source.revision) && /^[0-9a-f]{64}$/.test(source.contentHash) &&
  // Immutable source bytes are hash-addressed: the store selects the
  // contentRef as the record's exact contentHash, so restart must bind it.
  source.contentRef === source.contentHash &&
  typeof source.contentRef === "string" && source.contentRef.length > 0 && !source.contentRef.includes("\0") && !source.contentRef.startsWith("/") && !source.contentRef.split("/").includes("..") &&
  typeof source.format === "string" && Number.isSafeInteger(source.bytes) && source.bytes >= 0 && timestamp(source.createdAt) &&
  plain(source.origin) && (source.typedMemory === null || (source.ownerKind !== "personas" && ["note", "decision", "assumption", "instruction"].includes(source.typedMemory)));

export function initial(now) {
  const at = now().toISOString();
  return { schema: 1, revision: 0, projects: [{ id: "general", name: "Unfiled chats", summary: "", system: true, revision: 1, createdAt: at, updatedAt: at }],
    libraries: [], portfolios: [], personas: [], chats: {}, personaChats: {}, sources: [] };
}
// Undo snapshots use the same roster schema and must follow the same
// deletions as live selections: a removed slug may later be reused.
export function* rosters(state) {
  yield* Object.entries(state.personaChats);
  for (const [chat, placement] of Object.entries(state.importPlacements ?? {}))
    if (Object.hasOwn(placement, "priorPersonas")) yield [chat, placement.priorPersonas];
}
export function validateState(state) {
  const stateFields = ["schema", "revision", "projects", "libraries", "portfolios", "personas", "chats", "personaChats", "sources"];
  if (!plain(state) || stateKeys(state).length !== stateFields.length || !stateFields.every((key) => Object.hasOwn(state, key)) ||
      state.schema !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 0 ||
      !Array.isArray(state.projects) || !Array.isArray(state.libraries) || !Array.isArray(state.portfolios) ||
      !Array.isArray(state.personas) || !plain(state.chats) || !plain(state.personaChats) || !Array.isArray(state.sources)) fail("MIRA_CATALOG_INVALID");
  if (state.projects.length < 1 || !validRecord(state.projects[0]) || state.projects[0].id !== "general" || !state.projects[0].system) fail("MIRA_CATALOG_INVALID");
  for (const record of state.projects) if (!validRecord(record)) fail("MIRA_CATALOG_INVALID");
  // Exactly one system project, and it is the retained general project: no
  // other record may carry the system flag.
  if (state.projects.slice(1).some((record) => record.system)) fail("MIRA_CATALOG_INVALID");
  for (const kind of ["libraries", "portfolios"]) for (const record of state[kind]) if (!validCollection(record)) fail("MIRA_CATALOG_INVALID");
  for (const row of state.personas) {
    const { rest, ok } = splitOrigin(row);
    if (!ok || (row?.importOrigin && !validPersonaOrigin(row.importOrigin)) || !validPersona(rest)) fail("MIRA_CATALOG_INVALID");
  }
  // Record ids are unique across the whole catalog, not only within a kind:
  // the live generator reserves every candidate against all four entity
  // kinds, so a cross-kind collision is impossible through live creation.
  const recordIds = [...state.projects, ...state.libraries, ...state.portfolios, ...state.personas].map((value) => value.id);
  if (new Set(recordIds).size !== recordIds.length) fail("MIRA_CATALOG_INVALID");
  const projectIds = new Set(state.projects.map((value) => value.id));
  for (const kind of ["libraries", "portfolios"]) for (const record of state[kind])
    if (record.projectIds.some((id) => !projectIds.has(id))) fail("MIRA_CATALOG_INVALID");
  for (const [chat, projectIdsForChat] of Object.entries(state.chats))
    if (!chat || Buffer.byteLength(chat, "utf8") > 512 || !ids(projectIdsForChat) || projectIdsForChat.some((id) => !projectIds.has(id) || id === "general")) fail("MIRA_CATALOG_INVALID");
  validatePlacements(state);
  for (const [chat, value] of rosters(state)) {
    if (!state.chats[chat] || !closed(value, ["selections"]) || !plain(value.selections)) fail("MIRA_CATALOG_INVALID");
    // The durable assignment shape is {selections:{projectId:{personaIds}}}:
    // the wrapper object is part of the schema, not an HTTP projection.
    for (const [projectId, selection] of Object.entries(value.selections))
      if (!projectIds.has(projectId) || !closed(selection, ["personaIds"]) || !ids(selection.personaIds) ||
          selection.personaIds.some((id) => !state.personas.some((row) => row.id === id))) fail("MIRA_CATALOG_INVALID");
  }
  const sourceIds = new Set();
  const ownerNames = new Set();
  for (const source of state.sources) {
    if (!validSource(source) || sourceIds.has(source.id) || !state[source.ownerKind].some((row) => row.id === source.ownerId)) fail("MIRA_CATALOG_INVALID");
    // (ownerKind, ownerId, name) is the unique owner-local replacement/CAS
    // key: one owner cannot hold two rows under the same normalized name.
    const ownerKey = `${source.ownerKind}\u0000${source.ownerId}\u0000${source.name}`;
    if (ownerNames.has(ownerKey)) fail("MIRA_CATALOG_INVALID");
    ownerNames.add(ownerKey);
    sourceIds.add(source.id);
  }
  return frozen(copy(state));
}
