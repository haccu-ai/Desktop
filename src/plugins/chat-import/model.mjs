import {portableSummary} from "../../lib/portable-summary.mjs";
// The common model every adapter produces (plan section 5, `model.mjs`).
// A source is { app, chats[], projects[], files[], memory[] }; this module
// checks that shape and fills the optional fields, so that `records.mjs` and
// `placement.mjs` never meet a half-formed item.

const ATTACHMENT_KINDS = new Set(["image", "text", "audio", "pdf", "file"]);
const ROLES = new Set(["user", "assistant", "system"]);

export class ModelError extends Error {
  constructor(message) { super(message); this.code = "MIRA_CHAT_IMPORT_MODEL"; }
}

const fail = (path, what) => { throw new ModelError(`${path}: ${what}`); };
const text = (value, path, { optional = true } = {}) => {
  if (value === undefined || value === null) { if (optional) return ""; fail(path, "is required"); }
  if (typeof value !== "string") fail(path, "must be text");
  return value;
};
export const validSourceId = value => typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= 512;
const id = (value, path) => {
  if (!validSourceId(value)) fail(path, "must be a non-empty id of at most 512 bytes");
  return value;
};
const optionalId = (value, path) => value === undefined || value === null ? null : id(value, path);
const time = (value, path) => {
  if (value === undefined || value === null || value === "") return null;
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms) || ms < 0) fail(path, "must be a time");
  return ms;
};

function attachment(value, path) {
  if (!value || typeof value !== "object") fail(path, "must be an object");
  if (!ATTACHMENT_KINDS.has(value.kind)) fail(path + ".kind", "is not a known kind");
  const out = { kind: value.kind, name: text(value.name, path + ".name") || "file" };
  if (value.kind === "image") out.dataUrl = text(value.dataUrl, path + ".dataUrl", { optional: false });
  if (value.kind === "text" || value.kind === "pdf") out.content = text(value.content, path + ".content");
  if (value.kind === "audio") { out.data = text(value.data, path + ".data", { optional: false }); out.mimeType = text(value.mimeType, path + ".mimeType"); }
  if (value.kind === "file") { out.missing = value.missing === true; if (value.unnamed) out.unnamed = true; if (value.size !== undefined) out.size = value.size; }
  if (value.kind === "file" && !out.missing && typeof value.outputHash==="string" && /^[a-f0-9]{64}$/u.test(value.outputHash)) out.outputHash=value.outputHash;
  if (value.kind === "file" && !out.missing && Buffer.isBuffer(value.bytes)) out.bytes = value.bytes;
  return out;
}

function toolCall(value, path) {
  if (!value || typeof value !== "object") fail(path, "must be an object");
  return { name: text(value.name, path + ".name") || "tool", text: text(value.text, path + ".text") };
}

export function checkMessage(value, path = "message") {
  if (!value || typeof value !== "object") fail(path, "must be an object");
  if (!ROLES.has(value.role)) fail(path + ".role", "must be user, assistant or system");
  return {
    sourceId: optionalId(value.sourceId, path + ".sourceId"),
    parentSourceId: optionalId(value.parentSourceId, path + ".parentSourceId"),
    role: value.role,
    ...(portableSummary(value.miraHandover) ? {miraHandover:value.miraHandover} : {}),
    text: text(value.text, path + ".text"),
    reasoning: text(value.reasoning, path + ".reasoning"),
    model: text(value.model, path + ".model"),
    time: time(value.time, path + ".time"),
    hidden: value.hidden === true,
    attachments: (value.attachments ?? []).map((item, index) => attachment(item, `${path}.attachments[${index}]`)),
    toolText: text(value.toolText, path + ".toolText"),
    toolCalls: (value.toolCalls ?? []).map((item, index) => toolCall(item, `${path}.toolCalls[${index}]`)),
  };
}

export function checkChat(value, path = "chat") {
  if (!value || typeof value !== "object") fail(path, "must be an object");
  if (!Array.isArray(value.messages)) fail(path + ".messages", "must be a list");
  const chat = {
    sourceId: optionalId(value.sourceId, path + ".sourceId"),
    title: text(value.title, path + ".title"),
    createdAt: time(value.createdAt, path + ".createdAt"),
    updatedAt: time(value.updatedAt, path + ".updatedAt"),
    projectRef: optionalId(value.projectRef, path + ".projectRef"),
    systemPrompt: text(value.systemPrompt, path + ".systemPrompt"),
    currentLeaf: optionalId(value.currentLeaf, path + ".currentLeaf"),
    messages: value.messages.map((item, index) => checkMessage(item, `${path}.messages[${index}]`)),
  };
  // A source without ids (AnythingLLM's export files) gives none at all; a
  // chat may not mix messages with and without ids.
  const withIds = chat.messages.filter(message => message.sourceId !== null).length;
  if (withIds && withIds !== chat.messages.length) fail(path + ".messages", "must all have ids or none");
  if (value.native !== undefined) chat.native = value.native;
  return chat;
}

export function checkFile(value, path = "file") {
  if (!value || typeof value !== "object") fail(path, "must be an object");
  return {
    sourceId: optionalId(value.sourceId, path + ".sourceId"),
    name: text(value.name, path + ".name", { optional: false }),
    content: text(value.content, path + ".content"),
    projectRef: optionalId(value.projectRef, path + ".projectRef"),
    ...(Buffer.isBuffer(value.bytes) ? {bytes:value.bytes} : {}),
    ...(Array.isArray(value.linkedChats)?{linkedChats:value.linkedChats.map(ref=>id(ref,path+".linkedChats"))}:{}),
    chatRef: optionalId(value.chatRef, path + ".chatRef"),
  };
}

export function checkProject(value, path = "project") {
  if (!value || typeof value !== "object") fail(path, "must be an object");
  return {
    sourceId: id(value.sourceId, path + ".sourceId"),
    name: text(value.name, path + ".name", { optional: false }),
    description: text(value.description, path + ".description"),
    instructions: text(value.instructions, path + ".instructions"),
    documents: (value.documents ?? []).map((item, index) => checkFile(item, `${path}.documents[${index}]`)),
    memory: (value.memory ?? []).map((item, index) => checkFile(item, `${path}.memory[${index}]`)),
    starter: value.starter === true,
  };
}

export function checkSource(value) {
  if (!value || typeof value !== "object") fail("source", "must be an object");
  const list = (key, check) => {
    if (value[key] === undefined) return [];
    if (!Array.isArray(value[key])) fail(`source.${key}`, "must be a list");
    return value[key].map((item, index) => check(item, `source.${key}[${index}]`));
  };
  return {
    app: id(value.app, "source.app"),
    chats: list("chats", checkChat),
    projects: list("projects", checkProject),
    files: list("files", checkFile),
    memory: list("memory", checkFile),
  };
}
