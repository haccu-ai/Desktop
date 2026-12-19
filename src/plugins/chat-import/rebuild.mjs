// O13, A12. The caller supplies only the current Claude branch, root first.
// Paths are opaque keys, never interpreted relative to the host.
import { ATTACHMENT_FORMATS } from "../../lib/attachment-formats.mjs";
import { JOB_LIMITS } from "./job.mjs";

const text = value => typeof value === "string";
const idOf = value => text(value) && value ? value : null;

function operation(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const path = input.path ?? input.file_path;
  if (!text(path) || !path.trim() || path.includes("\0") || (input.path != null && input.file_path != null)) return null;
  const name = path.split(/[\\/]/u).at(-1);
  if (!name?.trim() || name === "." || name === "..") return null;
  const format = ATTACHMENT_FORMATS.get(name.slice(name.lastIndexOf(".")).toLowerCase());
  if (format && /^(?:audio\/|image\/(?!svg)|application\/(?:pdf|vnd\.))/u.test(format)) return null;
  if (text(input.path) && text(input.file_text)) return { path, name, content:input.file_text };
  if (text(input.content) && [undefined,"rewrite","append"].includes(input.mode))
    return { path, name, content:input.content, append:input.mode === "append" };
  const [old, replacement] = text(input.path) ? [input.old_str, input.new_str] : [input.old_string, input.new_string];
  if (text(old) && old.length && text(replacement))
    return { path, name, old, replacement, all:text(input.file_path) && input.replace_all === true };
  return null;
}

// Reserve explicit IDs before fallback. An ID-less call must not borrow
// another call's success. Even unrecognised calls consume their own result.
function pairs(messages) {
  const calls = [], results = [], byId = new Map(), seen = new Set();
  for (const msg of messages) {
    for (const block of Array.isArray(msg.content) ? msg.content : []) {
      if (block?.type === "tool_use" && msg.sender === "assistant") {
        const id = idOf(block.id);
        const call = {msg, block, id, after:results.length};
        calls.push(call);
        if (id) byId.set(id, byId.has(id) ? null : call);
      } else if (block?.type === "tool_result") {
        results.push({msg, block, id:idOf(block.tool_use_id)});
      }
    }
  }
  const queues = new Map();
  for (const [i, item] of results.entries()) {
    const {msg, block, id} = item;
    if (id && byId.has(id)) {
      const call = byId.get(id);
      if (call && call.after <= i) {
        call.result = seen.has(id) ? null : block;
        seen.add(id);
      }
      continue;
    }
    if (!idOf(block.name)) continue;
    if (!queues.has(msg)) queues.set(msg,new Map());
    const names = queues.get(msg);
    if (!names.has(block.name)) names.set(block.name,{identified:[],anonymous:[]});
    names.get(block.name)[id ? "identified" : "anonymous"].push({i,block});
  }
  for (const names of queues.values()) for (const queue of names.values()) {
    queue.identified.reverse();
    queue.anonymous.reverse();
  }
  for (const call of calls) {
    if (call.id && (byId.get(call.id) !== call || seen.has(call.id))) continue;
    const queue = queues.get(call.msg)?.get(call.block.name);
    if (!queue) continue;
    const {identified,anonymous} = queue;
    for (const list of [identified,anonymous]) while (list.at(-1)?.i < call.after) list.pop();
    const list = !call.id && (identified.at(-1)?.i ?? Infinity) < (anonymous.at(-1)?.i ?? Infinity) ? identified : anonymous;
    call.result = list.pop()?.block;
  }
  return calls;
}

// Count growth before allocating (a recorded replace_all can multiply text).
function edit(content, {old,replacement,all}, available) {
  let at = content.indexOf(old);
  if (at < 0) return null;
  const delta = Buffer.byteLength(replacement) - Buffer.byteLength(old);
  if (delta > 0) {
    let bytes = Buffer.byteLength(content);
    do {
      bytes += delta;
      if (bytes > available) return false;
      at = all ? content.indexOf(old, at + old.length) : -1;
    } while (at >= 0);
  }
  return all ? content.replaceAll(old, () => replacement) : content.replace(old, () => replacement);
}

export function rebuild(messages, {remaining = JOB_LIMITS.jsonBytes, refused = []} = {}) {
  const files = new Map(), stopped = new Set();
  for (const {msg,block,result} of pairs(messages)) {
    if (!result || result.is_error) continue;
    const op = operation(block.input);
    if (!op || stopped.has(op.path)) continue;
    const {path,name} = op, previous = files.get(path);
    const room = remaining + (previous?.bytes ?? 0);
    const limit = Math.min(room, JOB_LIMITS.elementBytes);
    const content = op.old ? (previous ? edit(previous.content,op,limit) : null)
      : op.append ? (previous?.content ?? "") + op.content : op.content;
    if (content === null) {
      stopped.add(path);
      continue;
    }
    const bytes = content === false ? Infinity : Buffer.byteLength(content);
    if (bytes > limit) {
      refused.push({path:name, reason:"reason.tooLarge"});
      files.delete(path);
      remaining = room;
      stopped.add(path);
      continue;
    }
    remaining = room - bytes;
    files.set(path,{messageId:msg.uuid, name, content, bytes});
  }
  return [...files.values()].filter(file => {
    if (file.content.trim()) return true;
    refused.push({path:file.name, reason:"reason.empty"});
    return false;
  });
}
