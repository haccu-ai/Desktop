// Turns one common-model chat into the interface's own chat records (A1),
// working on the chat's tree as a whole (plan section 5, `records.mjs`).
// Rules 2 to 8 apply to foreign sources only; a native record set is kept
// exactly as recorded, with rule 1's check, rule 10's measure and the
// import receipt added.
import {codingLabels} from "./coding-labels.mjs";
import { createHash } from "node:crypto";
import uiText from "../../../config/ui-text.json" with { type: "json" };
import { checkChat } from "./model.mjs";

export const ZERO_UUID = "00000000-0000-4000-8000-000000000000";
export const LIMITS = Object.freeze({
  pathNodes: 8192,            // browser-path.mjs MAX_PATH_NODES
  snapshotBytes: 1_048_576,   // browser-path.mjs MAX_SNAPSHOT_BYTES
  requestBytes: 32 * 1024 * 1024, // conversation-http.mjs MAX_COMPLETION_BYTES
  imageBytes: 20 * 1024 * 1024,
  chatBytes: 256 * 1024 * 1024,
});

const strings = uiText.chatImport.chat;
const sha256 = value => createHash("sha256").update(value).digest("hex");
const utf8 = value => Buffer.byteLength(value, "utf8");

// A UUID-shaped id (version 4 layout) made from SHA-256 of its parts.
export function stableId(...parts) {
  const hex = sha256(parts.map(part => String(part ?? "")).join("\u0000"));
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

const damaged = detail => ({ ok: false, reason: "reason.damaged", detail });

// The message the interface sends for one record (text, TEXT extras as text
// parts, IMAGE extras as image_url parts, reasoning as reasoning_content).
export function requestMessage(record) {
  const extras = Array.isArray(record.extra) ? record.extra : [];
  const message = { role: record.role };
  if (!extras.length) message.content = record.content;
  else {
    message.content = [{ type: "text", text: record.content }];
    for (const item of extras) {
      if (item.type === "IMAGE") message.content.push({ type: "image_url", image_url: { url: item.base64Url } });
      else if (item.type === "AUDIO") message.content.push({ type: "input_audio", input_audio: { data: item.base64Data,
        format: /^audio\/(?:wav|wave|x-wav|x-wave|vnd.wave|x-pn-wav)$/iu.test(item.mimeType?.trim()) ? "wav" : "mp3" } });
      else if (item.type === "PDF" && item.processedAsImages && Array.isArray(item.images)) {
        for (const url of item.images) message.content.push({ type: "image_url", image_url: { url } });
      }
      else if (item.type === "TEXT" || item.type === "PDF") message.content.push({ type: "text", text: `${item.name}\n${item.content ?? ""}` });
    }
  }
  if (record.role === "assistant" && record.reasoningContent) message.reasoning_content = record.reasoningContent;
  return message;
}

// Rule 10: every root-to-leaf path is measured as the browser would send it,
// with a pending user turn and the pending assistant reply below it.
function measure(conversation, records, limits) {
  const byId = new Map(records.map(record => [record.id, record]));
  const root = records.find(record => record.type === "root");
  const digest = "0".repeat(64);
  const nodeBytes = (record, parent, index) => utf8(JSON.stringify({ id: `s:${record.id}`, parentId: parent ? `s:${parent.id}` : null,
    role: record.role, requestIndex: index, requestMessageSha256: index === null ? null : digest }));
  const pendingUser = { role: "user", content: "" };
  const fixed = utf8(JSON.stringify({ version: 3, snapshotId: "A".repeat(22), conversationId: conversation.id, currNodeId: `s:${conversation.id}`,
    nodes: [], requestOnlyIndexes: [], messagesSha256: digest, outputAssistantId: `s:${conversation.id}`, receiptParentId: `s:${conversation.id}`,
    triggerUserId: `s:${conversation.id}`, triggerParentId: `s:${conversation.id}` })) + 256;
  const over = [];
  const stack = [];
  for (const child of root.children) stack.push({ id: child, parent: null, nodes: 0, snapshot: fixed, request: 1024, index: 0 });
  while (stack.length) {
    const item = stack.pop();
    const record = byId.get(item.id);
    const mapped = record.type !== "system";
    const index = mapped ? item.index : null;
    const nodes = item.nodes + 1;
    const snapshot = item.snapshot + nodeBytes(record, item.parent, index) + 1;
    const request = item.request + (mapped ? utf8(JSON.stringify(requestMessage(record))) + 1 : 0);
    const next = mapped ? item.index + 1 : item.index;
    if (!record.children.length) {
      const pendingNodes = nodes + 2;
      const pendingSnapshot = snapshot + nodeBytes({ id: record.id, role: "user" }, record, next) + nodeBytes({ id: record.id, role: "assistant" }, record, null) + 2;
      const pendingRequest = request + utf8(JSON.stringify(pendingUser));
      if (pendingNodes > limits.pathNodes || pendingSnapshot > limits.snapshotBytes || pendingRequest > limits.requestBytes) over.push(record.id);
      continue;
    }
    for (const child of record.children) stack.push({ id: child, parent: record, nodes, snapshot, request, index: next });
  }
  return over;
}

// Rule 1 for a native record set; the records are otherwise kept as they are.
function nativeRecords(chat, options) {
  const { conv, messages } = chat.native ?? {};
  if (!conv || typeof conv.id !== "string" || !Array.isArray(messages)) return damaged("native records");
  const byId = new Map();
  for (const message of messages) {
    if (!message || typeof message.id !== "string" || byId.has(message.id)) return damaged("duplicate or missing message id");
    if (message.convId !== conv.id) return damaged("message outside its conversation");
    byId.set(message.id, message);
  }
  const roots = messages.filter(message => message.type === "root");
  if (roots.length !== 1) return damaged("root");
  for (const message of messages) if (message !== roots[0] && !byId.has(message.parent)) return damaged("parent outside the chat");
  if (roots[0].parent != null) return damaged("root parent");
  const reached = new Set([roots[0].id]), queue = [roots[0]];
  for (let index = 0; index < queue.length; index += 1) {
    const parent = queue[index];
    if (!Array.isArray(parent.children)) return damaged("missing children");
    for (const id of parent.children) {
      const child = byId.get(id);
      if (!child || child.parent !== parent.id || reached.has(id)) return damaged("child outside the tree");
      reached.add(id);
      queue.push(child);
    }
  }
  if (reached.size !== messages.length) return damaged("message not reachable from the root");
  if (!byId.has(conv.currNode)) return damaged("current node");
  let records = messages.map(message => ({ ...message }));
  let conversation = { ...conv };
  if (options.copy) {
    const map = new Map(messages.map(message => [message.id, stableId("mira", "message", conv.id, message.id, options.jobId)]));
    conversation = { ...conversation, id: stableId("mira", "chat", conv.id, options.jobId), currNode: map.get(conv.currNode) };
    records = records.map(record => ({ ...record, id: map.get(record.id), convId: conversation.id,
      parent: record.parent === null || record.parent === undefined ? record.parent : map.get(record.parent),
      children: Array.isArray(record.children) ? record.children.map(child => map.get(child) ?? child) : record.children }));
  }
  const labels=codingLabels(conv);
  delete conversation.miraSeam;
  if(labels)conversation.miraSeam=labels;
  conversation.miraImport = { app: options.app, sourceId: conv.id, jobId: options.jobId };
  const outputs = conv.miraImport?.outputs;
  if (typeof outputs === "string" && /^[a-f0-9]{64}$/.test(outputs)) conversation.miraImport.outputs = outputs;
  return { ok: true, conversation, messages: records, producedFiles: [], droppedImages: [], missingFiles: [] };
}

// Rule 1 for a foreign chat: builds the working tree under a synthetic root.
export function buildTree(chat) {
  const ROOT = "\u0000root";
  const withIds = chat.messages.length > 0 && chat.messages[0].sourceId !== null;
  const nodes = new Map([[ROOT, { key: ROOT, role: "root", children: [] }]]);
  chat.messages.forEach((message, index) => {
    const key = withIds ? message.sourceId : `#${index}`;
    if (nodes.has(key)) throw damaged("two messages share an id");
    const parentKey = withIds
      ? (message.parentSourceId === null || message.parentSourceId === ZERO_UUID ? ROOT : message.parentSourceId)
      : (index === 0 ? ROOT : `#${index - 1}`);
    nodes.set(key, { key, parentKey, message, role: message.role, children: [], position: index });
  });
  for (const node of nodes.values()) {
    if (node.key === ROOT) continue;
    const parent = nodes.get(node.parentKey);
    if (!parent) throw damaged("a parent outside the chat");
    parent.children.push(node.key);
  }
  const reached = new Set([ROOT]);
  const queue = [ROOT];
  for (const key of queue) for (const child of nodes.get(key).children) if (!reached.has(child)) { reached.add(child); queue.push(child); }
  if (reached.size !== nodes.size) throw damaged("a message not reachable from the root");
  if (chat.currentLeaf !== null && withIds && !nodes.has(chat.currentLeaf)) throw damaged("the current node is not a message");
  return { ROOT, nodes, withIds };
}

const kept = message => message.role !== "system" && !message.hidden
  && Boolean(message.text.trim() || message.reasoning.trim() || message.toolText.trim() || message.toolCalls.length || message.attachments.length);
const joinText = (a, b) => [a, b].filter(part => part && part.trim()).join("\n\n");

export function delivery({ conversation, messages }, replace = false) {
  return { sourceId: conversation.miraImport.sourceId, replace, conversation, messages };
}

export function toRecords(input, options = {}) {
  const limits = { ...LIMITS, ...(options.limits ?? {}) };
  const settings = { app: options.app, jobId: options.jobId ?? null, copy: options.copy === true };
  if (typeof settings.app !== "string" || !settings.app) throw new TypeError("toRecords needs the source app");
  if (settings.copy && !settings.jobId) throw new TypeError("a copy needs the import's jobId");
  const chat = input.native ? input : checkChat(input);
  let result;
  if (chat.native) result = nativeRecords(chat, settings);
  else {
    try { result = foreignRecords(chat, settings, limits); }
    catch (error) { if (error && error.ok === false) return error; throw error; }
  }
  if (!result.ok) return result;
  const owners = options.messageOwners ?? new Map();
  for (const record of result.messages) {
    const owner = owners.get(record.id);
    if (owner !== undefined && owner !== result.conversation.id) return damaged("a message id belongs to another conversation");
  }
  // Measure the wire object without allocating a second whole chat. "false" is one byte longer than "true".
  const frame = delivery({ conversation: result.conversation, messages: [] }, options.replace === true);
  const bytes = result.messages.reduce((sum, record, index) => sum + utf8(JSON.stringify(record)) + (index ? 1 : 0), utf8(JSON.stringify(frame)));
  if (bytes > limits.chatBytes) return { ok: false, reason: "reason.tooLarge" };
  return { ...result, bytes, readOnlyLeaves: measure(result.conversation, result.messages, limits) };
}

function foreignRecords(chat, settings, limits) {
  const { ROOT, nodes, withIds } = buildTree(chat);
  const chatKey = chat.sourceId !== null ? chat.sourceId : sha256(canonicalJson({ title: chat.title, messages: chat.messages }));
  const convId = stableId(settings.app, "chat", chatKey, settings.copy ? settings.jobId : null);
  const messageId = node => withIds
    ? stableId(settings.app, "message", chatKey, node.key, settings.copy ? settings.jobId : null)
    : stableId(convId, "position", node.position);
  // The source's current branch, as a list of keys from the leaf upwards.
  let leaf = withIds ? chat.currentLeaf : null;
  if (leaf === null) {
    let best = null;
    for (const node of nodes.values()) {
      if (node.key === ROOT || node.children.length) continue;
      if (!best || (node.message.time ?? -1) >= (best.message.time ?? -1)) best = node;
    }
    leaf = best?.key ?? null;
  }
  const currentPath = [];
  for (let key = leaf; key && key !== ROOT; key = nodes.get(key).parentKey) currentPath.push(key);

  // Rule 3: drop hidden and empty messages, children moving up.
  const order = [];
  const walk = [ROOT];
  while (walk.length) { const key = walk.pop(); order.push(key); for (const child of nodes.get(key).children.toReversed()) walk.push(child); }
  for (const key of order.reverse()) {
    const node = nodes.get(key);
    if (key === ROOT || kept(node.message)) continue;
    const parent = nodes.get(node.parentKey);
    const at = parent.children.indexOf(key);
    parent.children = parent.children.slice(0, at).concat(node.children, parent.children.slice(at + 1));
    for (const child of node.children) nodes.get(child).parentKey = node.parentKey;
    nodes.delete(key);
  }
  if (nodes.get(ROOT).children.length === 0) throw { ok: false, reason: "reason.empty" };
  let current = currentPath.find(key => nodes.has(key)) ?? null;

  // Working copies of the kept messages.
  for (const node of nodes.values()) if (node.key !== ROOT) node.data = { ...node.message, attachments: [...node.message.attachments], toolCalls: [...node.message.toolCalls] };

  // Rule 4: same role as the parent: join an only child, otherwise place a
  // placeholder of the other role between them on that branch only.
  const placeholders = [];
  const placeholder = (parentKey, childKey, role) => {
    const key = `\u0000ph${placeholders.length}`;
    const node = { key, parentKey, role, children: childKey ? [childKey] : [], placeholder: true,
      data: { role, text: role === "assistant" ? strings.noReply : strings.noReplyAfter, reasoning: "", model: "", time: null, attachments: [], toolText: "", toolCalls: [] } };
    nodes.set(key, node);
    placeholders.push(node);
    const parent = nodes.get(parentKey);
    if (childKey) { parent.children[parent.children.indexOf(childKey)] = key; nodes.get(childKey).parentKey = key; }
    else parent.children.push(key);
    return key;
  };
  const queue = [...nodes.get(ROOT).children];
  for (const key of queue) {
    const node = nodes.get(key);
    if (!node) continue;
    const parent = nodes.get(node.parentKey);
    if (parent.key === ROOT && node.role === "assistant") placeholder(ROOT, key, "user");
    else if (parent.key !== ROOT && !parent.placeholder && parent.role === node.role) {
      if (parent.children.length === 1) {
        const a = parent.data, b = node.data;
        const earlierModel = a.model && b.model && a.model !== b.model ? a.model : "";
        if (b.miraHandover) a.miraHandover = b.miraHandover;
        a.text = joinText(a.text, b.text);
        a.reasoning = joinText(a.reasoning, b.reasoning);
        a.toolText = joinText(a.toolText, b.toolText);
        for (const attachment of b.attachments) a.attachments.push(attachment);
        for (const call of b.toolCalls) a.toolCalls.push(call);
        a.time = a.time === null ? b.time : b.time === null ? a.time : Math.min(a.time, b.time);
        if (earlierModel) a.modelNote = joinText(a.modelNote, strings.modelNote.replace("<model>", () => earlierModel));
        a.model = b.model || a.model;
        parent.children = node.children;
        for (const child of node.children) nodes.get(child).parentKey = parent.key;
        nodes.delete(key);
        if (current === key) current = parent.key;
        for (const child of node.children) queue.push(child);
        continue;
      }
      placeholder(parent.key, key, node.role === "user" ? "assistant" : "user");
    }
    for (const child of node.children) queue.push(child);
  }
  // Rule 5: a branch ending with a user message gets the placeholder reply.
  for (const node of [...nodes.values()]) {
    if (node.key === ROOT || node.children.length || node.role !== "user") continue;
    const key = placeholder(node.key, null, "assistant");
    if (current === node.key) current = key;
  }
  // Rule 8: followed down to any placeholder below it.
  if (current) while (nodes.get(current).children.length === 1 && nodes.get(nodes.get(current).children[0]).placeholder) current = nodes.get(current).children[0];

  // Rule 9: identities, then rules 6 and 7 while building the records.
  const ids = new Map();
  const assign = key => {
    if (ids.has(key)) return ids.get(key);
    const node = nodes.get(key);
    let value;
    if (key === ROOT) value = stableId(convId, "root");
    else if (!node.placeholder) value = messageId(node);
    ids.set(key, value);
    return value;
  };
  const visit = [ROOT];
  const ordered = [];
  for (const key of visit) {
    ordered.push(key);
    for (const child of nodes.get(key).children) visit.push(child);
  }
  for (const key of ordered) assign(key);
  for (const node of placeholders) {
    if (!nodes.has(node.key)) continue;
    const child = node.children[0] ?? null;
    ids.set(node.key, stableId(convId, "placeholder", ids.get(node.parentKey), child ? ids.get(child) : "", node.role));
  }
  const created = chat.createdAt ?? chat.messages.find(message => message.time !== null)?.time ?? 0;
  const systemId = chat.systemPrompt.trim() ? stableId(convId, "system") : null;
  const records = [];
  const linkedOutputs = [];
  const producedFiles = [], droppedImages = [], missingFiles = [];
  const timeOf = new Map([[ROOT, created]]);
  for (const key of ordered) {
    const node = nodes.get(key);
    if (key === ROOT) continue;
    const data = node.data;
    const parentTime = timeOf.get(node.parentKey) ?? created;
    const timestamp = data.time ?? parentTime;
    timeOf.set(key, timestamp);
    const id = ids.get(key);
    const lines = [];
    const extra = [];
    for (const item of data.attachments) {
      if (item.kind === "image") {
        const match = /^data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/]*={0,2})$/.exec(item.dataUrl);
        const bytes = match ? Buffer.from(match[1], "base64") : null;
        const canonical = bytes && match[1] && bytes.toString("base64") === match[1];
        if (!canonical || bytes.length > limits.imageBytes) { droppedImages.push({ messageId: id, name: item.name, reason: canonical ? "reason.tooLarge" : "reason.damaged" }); continue; }
        if (node.role === "user") extra.push({ type: "IMAGE", name: item.name, base64Url: item.dataUrl });
        else { producedFiles.push({ messageId: id, name: item.name, dataUrl: item.dataUrl }); lines.push(strings.fileNamed.replace("<name>", () => item.name)); }
      } else if (item.kind === "text" || item.kind === "pdf") {
        if (node.role === "user") extra.push({ type: "TEXT", name: item.name, content: item.content });
        else { producedFiles.push({ messageId: id, name: item.name, content: item.content }); lines.push(strings.fileNamed.replace("<name>", () => item.name)); }
      } else if (item.kind === "audio") {
        if (node.role === "user") extra.push({ type: "AUDIO", name: item.name, base64Data: item.data, mimeType: item.mimeType });
        else {
          producedFiles.push({messageId:id, name:item.name, dataUrl:"data:"+item.mimeType+";base64,"+item.data});
          lines.push(strings.fileNamed.replace("<name>", () => item.name));
        }
      } else if (item.kind === "file" && item.missing) { missingFiles.push({ messageId: id, name: item.name }); lines.push(strings.fileMissing.replace("<name>", () => item.name)); }
      else {
        if (item.outputHash && node.role==="assistant") linkedOutputs.push([id,item.name,"file",item.outputHash]);
        if (item.bytes && node.role === "assistant") producedFiles.push({messageId:id,name:item.name,bytes:item.bytes});
        lines.push(strings.fileNamed.replace("<name>", () => item.name));
      }
    }
    const tools = data.toolCalls.map(call => joinText(strings.toolBlock.replace("<name>", call.name), call.text).replace("\n\n", "\n"));
    const toolText = data.toolText.trim() && !data.toolCalls.length
      ? strings.toolBlock.replace("<name>", "tool") + "\n" + data.toolText : data.toolText;
    const content = [data.text, data.modelNote, ...tools, toolText, lines.join("\n")].filter(part => part && part.trim()).join("\n\n");
    const parentId = node.parentKey === ROOT ? (systemId ?? ids.get(ROOT)) : ids.get(node.parentKey);
    const record = { id, convId, type: "text", role: node.role, content, parent: parentId, children: node.children.map(child => ids.get(child)), timestamp, toolCalls: "" };
    if (data.miraHandover) record.miraHandover = data.miraHandover;
    if (data.model) record.model = data.model;
    if (data.reasoning.trim()) record.reasoningContent = data.reasoning;
    if (extra.length) record.extra = extra;
    records.push(record);
  }
  const topLevel = nodes.get(ROOT).children.map(child => ids.get(child));
  const root = { id: ids.get(ROOT), convId, type: "root", role: "system", content: "", parent: null, children: systemId ? [systemId] : topLevel, timestamp: created, toolCalls: "" };
  const head = [root];
  if (systemId) head.push({ id: systemId, convId, type: "system", role: "system", content: chat.systemPrompt, parent: root.id, children: topLevel, timestamp: created, toolCalls: "" });
  const all = [...head, ...records];
  const lastModified = chat.updatedAt ?? records.reduce((last, record) => Math.max(last, record.timestamp), created);
  const firstUser = records.find(record => record.role === "user")?.content.split("\n")[0].trim().slice(0, 100) ?? "";
  const conversation = { id: convId, name: chat.title.trim() || firstUser, currNode: ids.get(current) ?? records.at(-1).id, lastModified,
    miraImport: { app: settings.app, sourceId: chatKey, jobId: settings.jobId } };
  // The transcript names assistant files without carrying their bodies.
  // Keep only their ordered fingerprint in the import receipt for O26.
  if (producedFiles.length || linkedOutputs.length) {
    const outputs = createHash("sha256");
    for (const item of producedFiles) outputs.update(JSON.stringify([item.messageId, item.name,
      item.bytes ? "file" : item.dataUrl ? "image" : "text", sha256(item.bytes ?? item.dataUrl ?? item.content)]));
    // Already placed via source.files: compare their bodies, do not republish.
    for (const row of linkedOutputs) outputs.update(JSON.stringify(row));
    conversation.miraImport.outputs = outputs.digest("hex");
  }
  return { ok: true, conversation, messages: all, producedFiles, droppedImages, missingFiles };
}
