// O14. Only native selection admits a root. The browser receives display
// metadata and opaque choices, never supplies a path for the host to open.
import { constants } from "node:fs";
import { open, opendir, lstat, realpath } from "node:fs/promises";
import { join, dirname, extname, isAbsolute, resolve } from "node:path";
import { createHash } from "node:crypto";
import { ATTACHMENT_FORMATS } from "../../lib/attachment-formats.mjs";
import { describeChat } from "./scan.mjs";
import { LIMITS } from "./records.mjs";

const invalid = () => { throw Object.assign(new Error("MIRA_CHAT_IMPORT_INPUT"),{code:"MIRA_CHAT_IMPORT_INPUT"}); };
const fold = name => name.split(/[\\/]/).at(-1).toLowerCase();
const matches = (item, size) => item.size === undefined || item.size === size;
const descriptor = handle => "/proc/self/fd/" + handle.fd;
const identity = stat => [stat.dev,stat.ino].join(":");
const version = stat => [identity(stat),stat.size,stat.mtimeNs,stat.ctimeNs].join(":");
const dirFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const info = path => lstat(path,{bigint:true});

export function searchFor(held, context) {
  if (!held || held.backup || held.app === "mira") return null;
  const wanted = new Map();
  for (const row of held.chats) if (row.ok) for (const message of row.chat.messages ?? []) {
    for (const item of message.attachments) if (item.kind === "file" && item.missing && !item.unnamed) {
      const key = fold(item.name);
      if (!wanted.has(key)) wanted.set(key,[]);
      wanted.get(key).push(item);
    }
  }
  if (!wanted.size) return null;
  return {wanted, roots:new Map(), options:new Map(), chooseDirectory:context.chooseDirectory, extractAttachment:context.extractAttachment};
}

// Linux and WSL: open each component relative to a pinned directory. A
// concurrent rename or link substitution must not redirect the next open.
async function directory(path, root) {
  let handle = await open("/",dirFlags);
  try {
    for (const part of path.split("/").filter(Boolean)) {
      if (part.startsWith(".")) invalid();
      const next = await open(join(descriptor(handle),part),dirFlags);
      await handle.close();
      handle = next;
      if (root && await realpath(descriptor(handle)) === root.path &&
          identity(await handle.stat({bigint:true})) !== root.identity) invalid();
    }
    if (await realpath(descriptor(handle)) !== path) invalid();
    return handle;
  } catch (error) { await handle.close(); throw error; }
}

async function rootOf(path) {
  if (!isAbsolute(path)) invalid();
  path = resolve(path);
  const handle = await directory(path);
  try { return {path,identity:identity(await handle.stat({bigint:true}))}; }
  finally { await handle.close(); }
}

export async function choose(search, reset, signal) {
  if (!search || !search.chooseDirectory) invalid();
  const selected = await search.chooseDirectory({signal});
  signal.throwIfAborted();
  if (!selected || selected.cancelled) return {cancelled:true};
  const root = await rootOf(selected.path).catch(()=>null);
  signal.throwIfAborted();
  if (!root) return {gone:selected.path};
  if (reset) { search.roots.clear(); search.options.clear(); }
  search.roots.set(root.path,root);
  return {cancelled:false};
}

async function walk(root, wanted, options, signal) {
  const stack = [root.path];
  while (stack.length) {
    signal.throwIfAborted();
    const path = stack.pop();
    const dir = await directory(path,root).catch(()=>null);
    if (!dir) { if (path === root.path) return false; continue; }
    try {
      const folder = descriptor(dir);
      for await (const entry of await opendir(folder)) {
        signal.throwIfAborted();
        const name = entry.name;
        if (name.startsWith(".") || entry.isSymbolicLink()) continue;
        const key = fold(name);
        if (!entry.isDirectory() && !wanted.has(key)) continue;
        const stat = await info(join(folder,name)).catch(()=>null);
        if (!stat) continue;
        const file = join(path,name);
        if (stat.isDirectory()) { stack.push(file); continue; }
        const size = Number(stat.size);
        if (!stat.isFile() || !wanted.get(key)?.some(item=>matches(item,size))) continue;
        const stamp = version(stat);
        const id = createHash("sha256").update(JSON.stringify([file,stamp])).digest("hex");
        options.set(id,{id,root,file,name,key,size,stamp});
      }
    } finally { await dir.close(); }
  }
  return true;
}

export async function find(held,{job,signal},ids) {
  const search = held?.search;
  if (!search?.roots.size) invalid();
  // A checked candidate changes the effective incoming version. Compare
  // the very same conversion as commit, never a client-supplied body.
  search.compared = null;
  if (ids) {
    const confirmed = confirmedFiles(search,ids,job,signal);
    if (!confirmed) invalid();
    const chats = [];
    for (const row of held.chats) if (row.ok) {
      signal.throwIfAborted();
      const effective = await confirmed.attach(row);
      if (effective === row) continue;
      const made = describeChat(effective.chat,{app:held.app,jobId:job.id});
      if (made.ok) chats.push({sourceId:row.key,receiptJob:row.receiptJob,conversationId:row.conversationId,currNode:made.currNode,messages:made.messages,outputs:made.outputs});
    }
    signal.throwIfAborted();
    search.compared = confirmed.versions;
    return {chats};
  }
  const options = new Map(), gone = [];
  for (const root of search.roots.values()) {
    if (!await walk(root,search.wanted,options,signal)) gone.push(root.path);
  }
  signal.throwIfAborted();
  search.options = options;
  return {gone,roots:[...search.roots.keys()],candidates:[...options.values()].map(({id,file,name,key,root})=>
    ({id,name,folder:dirname(file),key,root:root.path}))};
}

async function verified(candidate,signal) {
  const {file,root,stamp,name,size} = candidate;
  const dir = await directory(dirname(file),root);
  try {
    const path = join(descriptor(dir),name);
    const current = async () => {
      const stat = await info(path);
      return stat.isFile() && version(stat)===stamp && await realpath(path)===file;
    };
    if (!await current()) return null;
    signal.throwIfAborted();
    const handle = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const same = async () => version(await handle.stat({bigint:true}))===stamp && await realpath(descriptor(handle))===file;
      if (!await same()) return null;
      const body = Buffer.alloc(size);
      let offset = 0;
      while (offset<size) {
        signal.throwIfAborted();
        const {bytesRead} = await handle.read(body,offset,Math.min(size-offset,1024*1024),offset);
        if (!bytesRead) return null;
        offset += bytesRead;
      }
      return await same() && await current() ? body : null;
    } finally { await handle.close(); }
  } finally { await dir.close(); }
}

export function confirmedFiles(search, ids, job, signal) {
  if (!ids?.length) return null;
  const selected = new Map(), failures = [], loaded = new Map();
  for (const id of ids) {
    const choice = search?.options.get(id);
    if (!choice || selected.has(choice.key)) invalid();
    selected.set(choice.key,choice);
  }
  let room = job.limits.importBytes - job.files.reduce((n,f)=>n+f.size,0);
  async function load(choice) {
    const {size,name,root} = choice;
    const refuse = reason => { failures.push({path:name,reason}); return null; };
    const format = ATTACHMENT_FORMATS.get(extname(name).toLowerCase());
    if (!format) return refuse("reason.unsupported");
    const image = format.startsWith("image/");
    if (size>room || size>(image ? LIMITS.imageBytes : job.limits.elementBytes)) return refuse("reason.tooLarge");
    const body = await verified(choice,signal).catch(()=>null);
    signal.throwIfAborted();
    if (!body) {
      const now = await rootOf(root.path).catch(()=>null);
      if (now?.identity !== root.identity) {
        if (!failures.some(f=>f.folder===root.path)) failures.push({folder:root.path,reason:"find.gone"});
        return null;
      }
      return refuse("find.changed");
    }
    room -= size;
    if (!size) return refuse("reason.empty");
    if (image) return {kind:"image",dataUrl:"data:"+format+";base64,"+body.toString("base64")};
    if (format.startsWith("audio/")) return {kind:"audio",data:body.toString("base64"),mimeType:format};
    return {kind:"file",bytes:body};
  }
  async function resolveAttachment(choice,role) {
    if (!loaded.has(choice)) loaded.set(choice,{original:await load(choice)});
    const cache = loaded.get(choice);
    if (Object.hasOwn(cache,role)) return cache[role];
    let value = cache.original;
    // The same match can be an assistant output and a user attachment.
    // Extract only the latter; never discard the original on extraction failure.
    if (value?.bytes && role === "user") {
      const name = choice.name;
      try {
        const {text} = await search.extractAttachment({name,body:value.bytes},signal);
        value = text?.trim() ? {kind:"text",content:text} : null;
        if (!value) failures.push({path:name,reason:"reason.empty"});
      } catch {
        signal.throwIfAborted();
        failures.push({path:name,reason:"reason.cantRead"});
        value = null;
      }
    }
    const digest = value && createHash("sha256").update(choice.id).update(value.bytes ?? JSON.stringify(value)).digest("hex");
    return cache[role] = {value,digest};
  }
  const chats = new Map(), versions = new Map(), failed = new Set();
  // Only the selected additions can vary within this frozen export.
  function agrees(key) {
    return !failed.has(key) && (!versions.has(key) || versions.get(key) === search.compared?.get(key));
  }
  async function attach(row) {
    const messages = [];
    const additions = [];
    for (const message of row.chat.messages) {
      const attachments = [];
      for (const item of message.attachments) {
        const choice = item.missing && !item.unnamed && selected.get(fold(item.name));
        if (!choice || !matches(item,choice.size)) { attachments.push(item); continue; }
        const {value,digest} = await resolveAttachment(choice,message.role);
        if (!value) { failed.add(row.key); attachments.push(item); continue; }
        additions.push(digest);
        attachments.push({...value,name:item.name});
      }
      messages.push({...message,attachments});
    }
    if (!additions.length) return row;
    versions.set(row.key,additions.join(":"));
    const chat = {...row.chat,messages};
    chats.set(row.key,chat);
    return {...row,chat};
  }
  return {attach,chats,failures,versions,agrees};
}
