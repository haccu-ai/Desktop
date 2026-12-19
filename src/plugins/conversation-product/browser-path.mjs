import crypto from "node:crypto";

const MAX_ID_BYTES = 512;
const MAX_PATH_NODES = 8192;
const MAX_SNAPSHOT_BYTES = 1_048_576;
const encodedId = /^(?:s:.+|n:-?(?:0|[1-9][0-9]*))$/u;
const sha256 = (value) => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const utf8 = (value) => Buffer.byteLength(value, "utf8");

export function canonicalizeRfc8785(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") { if (!Number.isFinite(value)) throw new TypeError("RFC 8785 does not permit non-finite numbers"); return JSON.stringify(value); }
  if (Array.isArray(value)) return `[${value.map(canonicalizeRfc8785).join(",")}]`;
  if (typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalizeRfc8785(value[key])}`).join(",")}}`;
  throw new TypeError("RFC 8785 accepts JSON values only");
}

const validId = (value) => typeof value === "string" && encodedId.test(value) && utf8(value) <= MAX_ID_BYTES;
const validSnapshotId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{22}$/u.test(value) && Buffer.from(value, "base64url").length === 16;
const validDigest = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const invalid = () => ({ ok: false, code: "mira_browser_path_invalid" });

function validateSnapshot({ snapshot, conversationId, messages }) {
  if (!snapshot || typeof snapshot !== "object" || snapshot.version !== 3 || !Array.isArray(messages)
    || typeof conversationId !== "string" || !conversationId || utf8(conversationId) > MAX_ID_BYTES
    || snapshot.conversationId !== conversationId || !validSnapshotId(snapshot.snapshotId) || !validId(snapshot.currNodeId)
    || !validDigest(snapshot.messagesSha256) || !Array.isArray(snapshot.nodes)
    || !snapshot.nodes.length || snapshot.nodes.length > MAX_PATH_NODES) return invalid();
  const mapped = [];
  const ids = new Set();
  for (let index = 0; index < snapshot.nodes.length; index += 1) {
    const node = snapshot.nodes[index];
    if (!node || !validId(node.id) || ids.has(node.id) || (index === 0 ? node.parentId !== null : node.parentId !== snapshot.nodes[index - 1].id)) return invalid();
    ids.add(node.id);
    if (node.requestIndex === null) {
      const omission = (index === 0 && node.role === "structural-root") || node.role === "system"
        || (index === snapshot.nodes.length - 1 && node.role === "assistant");
      if (node.requestMessageSha256 !== null || !omission) return invalid();
      continue;
    }
    if (!Number.isInteger(node.requestIndex) || node.requestIndex < 0 || node.requestIndex >= messages.length
      || !validDigest(node.requestMessageSha256) || (mapped.length && node.requestIndex <= mapped.at(-1).requestIndex)
      || node.role !== messages[node.requestIndex]?.role || sha256(canonicalizeRfc8785(messages[node.requestIndex])) !== node.requestMessageSha256) return invalid();
    mapped.push(node);
  }
  const last = snapshot.nodes.at(-1);
  if (snapshot.outputAssistantId !== snapshot.currNodeId || last.id !== snapshot.currNodeId || last.role !== "assistant" || last.parentId !== snapshot.receiptParentId || snapshot.nodes.at(-2)?.id !== snapshot.receiptParentId) return invalid();
  if (!Array.isArray(snapshot.requestOnlyIndexes) || snapshot.requestOnlyIndexes.some((value, index) => !Number.isInteger(value) || value < 0 || value >= messages.length || (index && value <= snapshot.requestOnlyIndexes[index - 1]))) return invalid();
  const mappedIndexes = new Set(mapped.map((node) => node.requestIndex));
  if (snapshot.requestOnlyIndexes.some(index => mappedIndexes.has(index))) return invalid();
  const partition = new Set([...mappedIndexes, ...snapshot.requestOnlyIndexes]);
  if (partition.size !== messages.length || sha256(canonicalizeRfc8785(messages)) !== snapshot.messagesSha256
    || ![snapshot.outputAssistantId, snapshot.receiptParentId, snapshot.triggerUserId].every(validId)
    || (snapshot.triggerParentId !== null && !validId(snapshot.triggerParentId))) return invalid();
  let trigger = snapshot.nodes.length - 2;
  while (trigger >= 0 && snapshot.nodes[trigger].role !== "user") trigger -= 1;
  if (trigger < 0 || snapshot.nodes[trigger].id !== snapshot.triggerUserId || (trigger === 0 ? snapshot.triggerParentId !== null : snapshot.nodes[trigger - 1].id !== snapshot.triggerParentId)
    || utf8(JSON.stringify(snapshot)) > MAX_SNAPSHOT_BYTES) return invalid();
  return { ok: true };
}

export function validateBrowserPathSnapshot(input) {
  try { return validateSnapshot(input); } catch { return invalid(); }
}

export function admitBrowserPath(body, conversationId, { requireSnapshot = true } = {}) {
  const forwarded = { ...body };
  delete forwarded.__mira_stock_source_message_ids_v1;
  const snapshot = forwarded.__mira_browser_path_v1;
  delete forwarded.__mira_browser_path_v1;
  if (!requireSnapshot) return { ok: true, body: forwarded, snapshot: null };
  if (!snapshot) return { ok: false, status: 409, code: "mira_browser_path_required", body: forwarded };
  const result = validateBrowserPathSnapshot({ snapshot, conversationId, messages: forwarded.messages });
  if (!result.ok) return { ok: false, status: 409, code: result.code, body: forwarded };
  // Validate the complete browser lineage first. Leading system rows feed the
  // system prompt separately and cannot be parents of Pi conversation turns.
  const firstUser = snapshot.nodes.findIndex(node => node.role !== "structural-root" && node.role !== "system");
  const prefix = snapshot.nodes.slice(0, firstUser);
  if (firstUser <= 0 || snapshot.nodes[firstUser].role !== "user" || !prefix.some(node => node.role === "system")) return { ok: true, body: forwarded, snapshot };
  const nodes = snapshot.nodes.slice(firstUser);
  nodes[0] = { ...nodes[0], parentId: null };
  const prefixIndexes = prefix.flatMap(node => node.requestIndex === null ? [] : [node.requestIndex]);
  return { ok: true, body: forwarded, snapshot: { ...snapshot, nodes,
    triggerParentId: nodes[0].id === snapshot.triggerUserId ? null : snapshot.triggerParentId,
    requestOnlyIndexes: [...snapshot.requestOnlyIndexes, ...prefixIndexes].sort((a, b) => a - b) } };
}
