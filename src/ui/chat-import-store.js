import {mergeLocalServers, portableSettings} from "./portable-settings.js";
// The browser's side of a chat import (O4, O12, O21, O26): the chats live in the
// interface's own database ("LlamaUi"), so what is already there, what is
// written and what is taken away again are all decided here, whole or not at all.
// The host sends and receives only ids, digests and reports.
import { currentReports, reportKey, restoreReports } from "./report-portability.js";
import { INTERFACE_KEYS, interfacePreferences, settingsExport } from "./chat-import-backup.js";

const DB = "LlamaUi";
const fail = (code) => Object.assign(new Error(code), { code });

// Same canonical form the host uses, so a digest means the same on both sides.
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

export function createChatImportStore({ indexedDB: idb = globalThis.indexedDB, crypto: webcrypto = globalThis.crypto } = {}) {
  const hex = async (text) => [...new Uint8Array(await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const request = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error ?? fail("MIRA_CHAT_IMPORT_STORE")); });
  const open = () => new Promise((resolve, reject) => {
    const r = idb.open(DB);
    r.onerror = () => reject(fail("MIRA_CHAT_IMPORT_STORE"));
    r.onsuccess = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains("conversations") || !db.objectStoreNames.contains("messages")) { db.close(); reject(fail("MIRA_CHAT_IMPORT_STORE")); return; }
      resolve(db);
    };
  });
  // One transaction over both stores; `work` may await only requests made inside it.
  async function transact(mode, work) {
    const db = await open();
    try {
      const tx = db.transaction(["conversations", "messages"], mode);
      const finished = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error ?? fail("MIRA_CHAT_IMPORT_ABORTED")); });
      const stores = { conversations: tx.objectStore("conversations"), messages: tx.objectStore("messages") };
      let result;
      try { result = await work(stores); } catch (error) { try { tx.abort(); } catch { /* already finished */ } await finished.catch(() => {}); throw error; }
      await finished;
      return result;
    } finally { db.close(); }
  }
  const messagesOf = async (stores, id) => stores.messages.indexNames?.contains("convId")
    ? request(stores.messages.index("convId").getAll(id))
    : (await request(stores.messages.getAll())).filter((row) => row.convId === id);

  // The digest the host sends for a message (scan.mjs): the complete stored message, including links.
  const messageDigest = async (row) => (await hex(canonicalJson(row))).slice(0, 16);
  // What an import wrote, as one value: the chat record (without the seal) and every message in full.
  async function sealOf(conversation, rows) {
    const { miraImport, ...rest } = conversation;
    const receipt = miraImport ? { app: miraImport.app, sourceId: miraImport.sourceId, jobId: miraImport.jobId, outputs: miraImport.outputs } : null;
    return hex(canonicalJson({ conversation: { ...rest, miraImport: receipt }, messages: [...rows].sort((a, b) => (a.id < b.id ? -1 : 1)) }));
  }
  const sealed = async (conversation, rows) => ({ ...conversation, miraImport: { ...conversation.miraImport, seal: await sealOf(conversation, rows), count: rows.length, writtenAt: new Date().toISOString() } });

  // Which of the chats a preview lists are already here, and how (O20, O26).
  async function compare(rows) {
    const out = {};
    for (const row of rows) {
      const snap = await read(row.conversationId, row.messages);
      if (snap.collision) { out[row.sourceId] = { state: "collision" }; continue; }
      const conversation = snap.conversation;
      if (!conversation) continue;
      const mine = new Map(snap.rows.map(message => [message.id, message]));
      const incoming = new Map(row.messages);
      const added = [...incoming.keys()].some(id => !mine.has(id));
      const extra = [...mine.keys()].some(id => !incoming.has(id));
      let changed = false;
      for (const [id, digest] of incoming) {
        const message = mine.get(id);
        if (!message) continue;
        // A local continuation also adds a child link to the previous leaf.
        // Exclude only links to locally added rows when comparing the shared prefix.
        const shared = extra && Array.isArray(message.children)
          ? { ...message, children: message.children.filter(child => incoming.has(child) || !mine.has(child)) } : message;
        if (await messageDigest(shared) !== digest) { changed = true; break; }
      }
      const yours = conversation.lastModified ?? null;
      // A completed browser write is not a fresh replacement proposal if
      // optional attachments have disappeared since the interruption.
      const resumed = row.receiptJob && conversation.miraImport?.sourceId === row.sourceId && !await unchanged(snap,row.receiptJob);
      if (resumed || (!added && !extra && !changed && (row.currNode === undefined || row.currNode === conversation.currNode) && row.outputs === conversation.miraImport?.outputs)) out[row.sourceId] = { state: conversation.miraImport?.sourceId === row.sourceId ? "unassigned" : "same", yours };
      else out[row.sourceId] = { state: "differs", kind: added && extra ? "both" : extra && !changed ? "continued" : "newer", yours };
      out[row.sourceId].version = await hex(print(snap));
    }
    return out;
  }

  // One chat, whole or not at all. Overwrite keeps the chat's id, name and every other field MIRA's copy holds.
  async function messagesFit(stores, id, messages) {
    if (!Array.isArray(messages) || new Set(messages.map(row => row.id)).size !== messages.length) return false;
    if (messages.some(message => message.convId !== id || message.id == null)) return false;
    for (let start = 0; start < messages.length; start += 128) {
      const batch = messages.slice(start, start + 128);
      const existing = await Promise.all(batch.map(message => request(stores.messages.get(message.id))));
      if (existing.some(row => row && row.convId !== id)) return false;
    }
    return true;
  }
  async function write({ conversation, messages, replace = false, expected }) {
    if (!conversation?.id || !Array.isArray(messages) || !messages.length) throw fail("MIRA_CHAT_IMPORT_INPUT");
    const before = await read(conversation.id);
    if (expected !== undefined && expected !== await hex(print(before))) throw fail("MIRA_CHAT_IMPORT_CHANGED");
    const final = before.conversation && replace ? { ...before.conversation, currNode: conversation.currNode, lastModified: conversation.lastModified, miraImport: conversation.miraImport } : conversation;
    if (replace && !before.conversation) throw fail("MIRA_CHAT_IMPORT_CHANGED");
    const record = await sealed(final, messages);
    return transact("readwrite", async (stores) => {
      const now = (await request(stores.conversations.get(conversation.id))) ?? null;
      const rows = await messagesOf(stores, conversation.id);
      if (print({ conversation: now, rows }) !== print(before)) throw fail("MIRA_CHAT_IMPORT_CHANGED");
      if (now && !replace) return { state: "skipped" };
      if (!await messagesFit(stores, conversation.id, messages)) throw fail("MIRA_CHAT_IMPORT_ID_COLLISION");
      if (now) for (const old of rows) await request(stores.messages.delete(old.id));
      for (const message of messages) await request(stores.messages.put(message));
      await request(stores.conversations.put(record));
      return { state: now ? "replaced" : "written" };
    });
  }

  // The MIRA copy of each chat, in the interface's own export form, to save before an Overwrite.
  const readExports = (ids) => transact("readonly", async (stores) => {
    const out = [];
    for (const id of ids) {
      const conv = await request(stores.conversations.get(id));
      if (conv) out.push({ conversationId: id, export: { conv, messages: await messagesOf(stores, id) } });
    }
    return out;
  });

  async function exportChats(ids, versions) {
    const saved = await readExports(ids);
    if (versions) {
      if (saved.length !== ids.length) throw fail("MIRA_CHAT_IMPORT_CHANGED");
      for (const { conversationId, export: item } of saved) {
        if (versions.get(conversationId) !== await hex(print({ conversation: item.conv, rows: item.messages }))) throw fail("MIRA_CHAT_IMPORT_CHANGED");
      }
    }
    return saved;
  }

  // What is stored for one chat, read in a transaction of its own: a digest cannot be awaited inside one.
  const read = (id, incoming) => transact("readonly", async (stores) => {
    // Check before host placement. write repeats the ownership check in its own transaction.
    if (incoming && !await messagesFit(stores, id, incoming.map(([key]) => ({id:key,convId:id})))) return {collision:true};
    return { conversation: (await request(stores.conversations.get(id))) ?? null, rows: await messagesOf(stores, id) };
  });
  const print = (snap) => canonicalJson({ conversation: snap.conversation, rows: [...snap.rows].sort((a, b) => (a.id < b.id ? -1 : 1)) });
  // Why a chat the import wrote can no longer be proved to be as the import left it.
  async function unchanged(snap, jobId) {
    const receipt = snap.conversation?.miraImport;
    if (!receipt || receipt.jobId !== jobId || !receipt.seal) return "undo.cantCheck";
    if ((await sealOf(snap.conversation, snap.rows)) === receipt.seal) return null;
    return snap.rows.length !== receipt.count ? "undo.continued" : "undo.changed";
  }
  // Applies `change` only if the chat is still exactly as it was read and checked.
  const ifStill = (id, snap, change) => transact("readwrite", async (stores) => {
    const now = { conversation: (await request(stores.conversations.get(id))) ?? null, rows: await messagesOf(stores, id) };
    if (print(now) !== print(snap)) return { reason: "undo.changed" };
    return await change(stores, now.rows) ?? { done: true };
  });

  // Undo (O21): removes the chats carrying this import's id that are exactly as written, and says why it kept the others.
  async function removeUnchanged({ jobId, conversationIds }) {
    const removed = [], kept = [];
    for (const id of conversationIds) {
      const snap = await read(id);
      if (!snap.conversation) { removed.push(id); continue; }
      const reason = await unchanged(snap, jobId) ?? (await ifStill(id, snap, async (stores, rows) => {
        for (const row of rows) await request(stores.messages.delete(row.id));
        await request(stores.conversations.delete(id));
      })).reason;
      if (reason) kept.push({ conversationId: id, reason }); else removed.push(id);
    }
    return { removed, kept };
  }

  // Puts back the saved version of each chat an import replaced, unless it has changed since (O21, O26).
  async function restore({ jobId, saved }) {
    const restored = [], keptReplaced = [];
    for (const { conversationId, export: version } of saved) {
      const snap = await read(conversationId);
      // An interrupted acknowledgement may leave the exact saved record
      // already in place. Reconcile it without a second write.
      if (version?.conv?.id === conversationId && Array.isArray(version.messages) &&
          print(snap) === print({ conversation: version.conv, rows: version.messages })) {
        restored.push(conversationId);
        continue;
      }
      const reason = snap.conversation ? await unchanged(snap, jobId) : "undo.changed";
      const failed = reason ?? (await ifStill(conversationId, snap, async (stores, rows) => {
        if (version?.conv?.id !== conversationId || !await messagesFit(stores, conversationId, version.messages)) return { reason: "undo.changed" };
        for (const row of rows) await request(stores.messages.delete(row.id));
        for (const message of version.messages) await request(stores.messages.put(message));
        await request(stores.conversations.put(version.conv));
      })).reason;
      if (failed) keptReplaced.push({ conversationId, reason: failed }); else restored.push(conversationId);
    }
    return { restored, keptReplaced };
  }

  // Every chat's id, name, last change and size, for the backup's tick list (O3).
  const listChats = async () => {
    const ids = await transact("readonly", (stores) => request(stores.conversations.getAllKeys()));
    const items = [];
    for (const id of ids) {
      const snap = await read(id);
      if (!snap.conversation) throw fail("MIRA_CHAT_IMPORT_CHANGED");
      // The vendor stores a session header as soon as a new tab opens.
      // A backup chat requires at least one message; never archive an empty tab.
      if (!snap.rows.length) continue;
      const encoded = print(snap);
      items.push({ id: String(id), name: snap.conversation.name ?? "", at: snap.conversation.lastModified ?? 0,
        bytes: new TextEncoder().encode(encoded).length });
    }
    return items;
  };
  // One consistent read of both stores. Immutable blobs let the browser
  // back large snapshots with disk; only one session is decoded per upload.
  const captureSessions = (ids, limit, signal) => transact("readonly", async stores => {
    const sessions = [];
    let total = 0;
    for (const id of ids) {
      signal.throwIfAborted();
      const conv = await request(stores.conversations.get(id));
      if (!conv) throw fail("MIRA_BACKUP_INPUT");
      const rows = await messagesOf(stores, id);
      const body = new Blob([JSON.stringify({ type:"session", harness:"llama.app", ...conv }) + "\n",
        ...rows.map(message => JSON.stringify({ type:"message", message }) + "\n")]);
      total += body.size;
      if (total > limit || body.size > 256 * 1024 ** 2) throw Object.assign(fail("MIRA_BACKUP_TOO_LARGE"), { text:"backup.tooLarge" });
      sessions.push({ id, body });
    }
    return sessions;
  });
  async function compareWindow(preview) {
    for (const row of preview.backup?.rows ?? []) {
      if (row.part !== "browser") continue;
      if (row.keys?.some(key => !INTERFACE_KEYS.includes(key))) {
        row.state = "notHere";
        continue;
      }
      row.before = currentWindow(row);
      row.state = row.pendingWindow ? "pending" : await hex(row.before ?? "null") === row.digest ? "same" : "different";
    }
    return preview;
  }
  async function verifyReceipt(id, sourceId, jobId) {
    const snap = await read(id);
    const { miraImport, miraSeam } = snap.conversation ?? {};
    if (!miraImport || miraImport.sourceId !== sourceId || await unchanged(snap, jobId)) return false;
    return { id, miraImport: { app: miraImport.app }, miraSeam };
  }
  return Object.freeze({ verifyReceipt, compareWindow, compare, write, exportChats, removeUnchanged, restore, listChats, captureSessions });
}

// The window's own settings from a backup (O28, D16, A21), applied at once. What they were is saved with the
// host first, through `save`, for undo. The current API key and each MCP server's current headers are kept:
// a backup never holds them. Values are written as the interface itself writes them, to `localStorage`.
const storage = () => globalThis.localStorage;
const parsed = (value, fallback) => { try { return JSON.parse(value) ?? fallback; } catch { return fallback; } };
const comparable = (value) => (value ? canonicalJson({ ...value, timestamp: 0 }) : null);
function currentWindow(row) {
  if (row.id === "chatInterface") return comparable(settingsExport());
  const prefs = interfacePreferences();
  return canonicalJson(Object.fromEntries(row.keys.map(key => [key, prefs[key]])));
}
export function verifyWindow(rows) {
  for (const row of rows) if (row.before !== currentWindow(row)) throw fail("MIRA_CHAT_IMPORT_CHANGED");
}
// Stock persists a JSON array; older exports can carry a name-keyed map.
function serverRows(value) {
  if(value==="")return [];
  const rows = typeof value === "string" ? parsed(value, null) : value ?? [];
  if (Array.isArray(rows)) return rows;
  if (rows && typeof rows === "object")
    return Object.entries(rows).map(([key, row]) => ({ ...row, name: row?.name ?? key }));
  throw fail("MIRA_CHAT_IMPORT_CHANGED");
}
// Authenticated connections belong to this machine. Keep omitted connections
// and never attach their headers to a different address or name.
function localSettings(value, includeSecrets = false) {
  const current = parsed(storage().getItem("LlamaUi.config"), {});
  const mine = serverRows(current.mcpServers);
  const next = portableSettings(value.config);
  if (includeSecrets && current.apiKey !== undefined) next.apiKey = current.apiKey;
  const incoming = serverRows(next.mcpServers);
  const servers = mergeLocalServers(incoming, mine, includeSecrets);
  if (servers.length || next.mcpServers !== undefined) next.mcpServers = JSON.stringify(servers);
  return { ...value, config: next };
}
function writeConfig(value) {
  const config = localSettings(value ?? {config:{}}, true).config;
  if (value || Object.keys(config).length) storage().setItem("LlamaUi.config", JSON.stringify(config));
  else storage().removeItem("LlamaUi.config");
}
function writeOverrides(value) {
  if (value) storage().setItem("LlamaUi.userOverrides", JSON.stringify(Array.isArray(value.userOverrides) ? value.userOverrides : []));
  else storage().removeItem("LlamaUi.userOverrides");
}
function writeSettings(value) {
  writeConfig(value);
  writeOverrides(value);
}
function writePreferences(value, keys) {
  for (const key of keys.filter(name => INTERFACE_KEYS.includes(name) || reportKey(name))) {
    if (value && Object.hasOwn(value, key)) storage().setItem(key, value[key]); else storage().removeItem(key);
  }
}
// Each storage key is atomic on its own. After a stop, accept only the saved
// before or after value for each key. Check the whole set before writing any.
function resumeWindow({ before, restored }, settings, preferences, extra) {
  const changed = () => { throw fail("MIRA_CHAT_IMPORT_CHANGED"); };
  const needed = (now, old, next) => {
    if (canonicalJson(now) === canonicalJson(next)) return false;
    if (canonicalJson(now) !== canonicalJson(old)) changed();
    return true;
  };
  let config = false, overrides = false;
  if (restored.settings) {
    if (!settings || comparable(localSettings(settings)) !== comparable(restored.settings)) changed();
    const now = settingsExport();
    config = needed(now?.config, before.settings?.config, restored.settings.config);
    overrides = needed(now?.userOverrides ?? [], before.settings?.userOverrides ?? [], restored.settings.userOverrides);
  }
  const changes = (group,current,values,allowed) => {
    const keys=[];
    for (const [key,value] of Object.entries(restored[group]??{})) {
      if (!allowed(key) || typeof value!=="string" || values?.[key]!==value) changed();
      if (needed(current[key],before[group]?.[key],value)) keys.push(key);
    }
    return keys;
  };
  const keys=changes("preferences",interfacePreferences(),preferences,key=>INTERFACE_KEYS.includes(key));
  const reports=changes("reports",currentReports(Object.keys(restored.reports??{})),extra,reportKey);
  if (config) storage().setItem("LlamaUi.config", JSON.stringify(localSettings(settings, true).config));
  if (overrides) storage().setItem("LlamaUi.userOverrides", JSON.stringify(restored.settings.userOverrides));
  writePreferences(restored.preferences, keys);
  writePreferences(restored.reports, reports);
}

export async function restoreWindowSettings({ settings = null, preferences = null, reports, resume }, save, rows = [], signal) {
  signal?.throwIfAborted();
  verifyWindow(rows);
  const extra = await restoreReports(reports,resume);
  if (resume) return resumeWindow(resume, settings, preferences, extra);
  if (settings) settings = localSettings(settings);
  if (settings && comparable(settings) === comparable(settingsExport())) settings = null;
  if (preferences) {
    const now = interfacePreferences();
    preferences = Object.fromEntries(Object.entries(preferences).filter(([key, value]) =>
      INTERFACE_KEYS.includes(key) && typeof value === "string" && now[key] !== value));
    if (!Object.keys(preferences).length) preferences = null;
  }
  const keys=Object.keys(extra);
  if (!settings && !preferences && !keys.length) return;
  const before = { settings: settings ? settingsExport() : null, preferences: preferences ? interfacePreferences() : null };
  const restored={settings,preferences};
  if (keys.length) { before.reports=currentReports(keys); restored.reports=extra; }
  await save({ before, restored });
  if (keys.some(key=>localStorage.getItem(key)!==(before.reports[key]??null))) throw fail("MIRA_CHAT_IMPORT_CHANGED");
  signal?.throwIfAborted();
  verifyWindow(rows);
  if (settings && comparable(localSettings(settings)) !== comparable(settings)) throw fail("MIRA_CHAT_IMPORT_CHANGED");
  if (settings) writeSettings(settings);
  if (preferences) writePreferences(preferences, Object.keys(preferences));
  writePreferences(extra,keys);
}
// Undo: each is put back as it was, unless it has changed since the restore; those are kept and named.
export function undoWindowSettings(saved) {
  const kept = [];
  const restore = (id, now, before, after, write) => {
    if (canonicalJson(now) === canonicalJson(before)) return;
    if (canonicalJson(now) === canonicalJson(after)) write();
    else if (id && !kept.includes(id)) kept.push(id);
  };
  if (saved?.restored?.settings) {
    const current = settingsExport(), old = saved.before?.settings, next = saved.restored.settings;
    const overrides = parsed(storage().getItem("LlamaUi.userOverrides"), []);
    // Reload repopulates omitted host defaults. Accept only keys already present
    // before import with exactly their previous values. Never discard a new edit.
    const defaults = Object.entries(old?.config ?? {}).filter(([key]) => Object.hasOwn(current?.config ?? {}, key));
    const expected = { ...Object.fromEntries(defaults), ...next.config };
    restore("chatInterface", current?.config ?? null, old?.config ?? null, expected, () => writeConfig(old));
    restore("chatInterface", overrides, old?.userOverrides ?? [], next.userOverrides ?? [], () => writeOverrides(old));
  }
  if (saved?.restored?.preferences) {
    const now = interfacePreferences(), old = saved.before?.preferences ?? {};
    for (const [key, after] of Object.entries(saved.restored.preferences)) {
      if (INTERFACE_KEYS.includes(key)) restore("interface", now[key], old[key], after, () => writePreferences(old, [key]));
    }
  }
  for (const [key,after] of Object.entries(saved?.restored?.reports??{})) {
    const old=saved.before?.reports??{};
    if (reportKey(key)) restore(null,currentReports([key])[key],old[key],after,()=>writePreferences(old,[key]));
  }
  return kept;
}

export async function recoverImportReceipts(store,made,filing,signal) {
  const resumed = [];
  for (const { id, key, overwrite } of made.recoverable ?? []) {
    signal.throwIfAborted();
    const receipt = await store.verifyReceipt(id, key, made.jobId);
    if (!receipt) throw Object.assign(new Error("MIRA_CHAT_IMPORT_STALE"), { text: "stale.text" });
    if (!overwrite && receipt.miraSeam) filing.push(receipt);
    resumed.push(id);
  }
  return resumed;
}
