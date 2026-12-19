import { decodeTargetIdentity } from "../../lib/model-target-identity.mjs";
const fail = () => { throw Object.assign(new Error("This conversation history could not be confirmed. Start a new conversation to continue."), { code: "MIRA_HISTORY_REALIZATION_INCOMPLETE", status: 409 }); };
const text = (value, limit = 512) => typeof value === "string" && value.length > 0 &&
  Buffer.byteLength(value) <= limit && !/[\x00-\x1f\x7f]/u.test(value);
const browserId = value => text(value) && /^(?:s:.+|n:-?(?:0|[1-9][0-9]*))$/u.test(value);
// R02-K: the pending coordinator identity is a canonical randomUUID() shape;
// numeric/opaque fallback ids are rejected, not widened.
const coordinatorUuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value);
const vendorId = value => text(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const snapshot = value => typeof value === "string" && /^[A-Za-z0-9_-]{22}$/u.test(value) && Buffer.from(value, "base64url").length === 16 && Buffer.from(value, "base64url").toString("base64url") === value;
const persona = value => value === null || text(value) && Buffer.byteLength(value) <= 512;
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype &&
  !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const frozen = value => Object.freeze(value);

const pendingKeys = ["version", "turnId", "conversationId", "personaId", "mode", "snapshotId", "basePiEntryId", "baseBrowserAnchorId"];
export function validatePendingProjection(value) {
  const keys = [...pendingKeys];
  if (value && Object.hasOwn(value, "targetIdentity")) { keys.push("targetIdentity"); if (!decodeTargetIdentity(value.targetIdentity)) fail(); }
  if (value && Object.hasOwn(value, "conference")) { keys.push("conference"); if (value.conference !== true || value.mode !== "user") fail(); }
  if (!exact(value, keys) || value.version !== 1 || !coordinatorUuid(value.turnId) || !text(value.conversationId) || !persona(value.personaId) ||
    !["user", "append", "next-turn"].includes(value.mode) || !snapshot(value.snapshotId) ||
    !(value.basePiEntryId === null || vendorId(value.basePiEntryId)) || !(value.baseBrowserAnchorId === null || browserId(value.baseBrowserAnchorId))) fail();
  return frozen(Object.fromEntries(keys.map(key => [key, value[key]])));
}

const rowKeys = ["id", "parentId", "kind", "requestMessageSha256", "requestMessageIdentitySha256", "snapshotId", "semanticAnchorId"];
function row(value) {
  if (!exact(value, rowKeys) || !browserId(value.id) || !(value.parentId === null || browserId(value.parentId)) || !["user", "assistant", "tool"].includes(value.kind) ||
    !digest(value.requestMessageSha256) || !(value.requestMessageIdentitySha256 === null || digest(value.requestMessageIdentitySha256)) ||
    (value.kind === "assistant") !== (value.requestMessageIdentitySha256 !== null) || !snapshot(value.snapshotId) || !(value.semanticAnchorId === null || vendorId(value.semanticAnchorId))) fail();
  return frozen(Object.fromEntries(rowKeys.map(key => [key, value[key]])));
}

const completedKeys = ["version", "pendingEntryId", "ownMessageIds", "rows", "outcome", "replaces"];
export function validateCompletedProjection(value) {
  if (!exact(value, completedKeys) || value.version !== 1 || !vendorId(value.pendingEntryId) || !Array.isArray(value.ownMessageIds) ||
    value.ownMessageIds.length > 8192 || !Array.isArray(value.rows) || value.rows.length > 8192 || !["success", "error", "unchanged", "cancelled"].includes(value.outcome)) fail();
  const ownMessageIds = value.ownMessageIds.map(item => { if (!vendorId(item)) fail(); return item; });
  if (new Set(ownMessageIds).size !== ownMessageIds.length || value.outcome === "unchanged" && ownMessageIds.length) fail();
  const rows = value.rows.map(row), ids = new Set();
  let previous;
  for (const [index, item] of rows.entries()) {
    if (ids.has(item.id) || index > 0 && item.parentId !== previous || !ids.add(item.id)) fail();
    previous = item.id;
  }
  let replaces = null;
  if (value.replaces !== null) {
    const keys = ["projectionEntryId", "browserAnchorId", "previousRequestMessageSha256"];
    if (!exact(value.replaces, keys) || !vendorId(value.replaces.projectionEntryId) || !browserId(value.replaces.browserAnchorId) || !digest(value.replaces.previousRequestMessageSha256)) fail();
    replaces = frozen({ ...value.replaces });
  }
  return frozen({ version: 1, pendingEntryId: value.pendingEntryId, ownMessageIds: frozen(ownMessageIds), rows: frozen(rows), outcome: value.outcome, replaces });
}
