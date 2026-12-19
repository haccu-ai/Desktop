// The `mira` adapter: the chats the interface's own Export conversations row writes (A2), whatever the
// package: a JSONL session (first line `type: "session"`), a zip of them, JSON `{ conv, messages }`, or an
// array of those. The records are kept as they are (ids kept; A1), so each chat carries them in `native`,
// and the common fields beside them only describe the chat. Reused first: the reader's entries, the model's
// checks and records.mjs's native path (nothing is parsed twice or re-derived here).
// A MIRA backup (O28) and the interface's own settings file (D16) are read by mira-backup.mjs.
import ui from "../../../../config/ui-text.json" with { type: "json" };
import { inputResult } from "../job.mjs";
import { archiveKey, backupsIn, isSettingsFile, openBackup } from "./mira-backup.mjs";

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const keyOf = (entry) => `${archiveKey(entry) ?? ""}\u0000${entry.path}`;
const ROLES = new Set(["user", "assistant", "system"]);
const peek = async (entry) => { try { return await entry.json(); } catch { return null; } };
const isPair = (value) => isMap(value) && isMap(value.conv) && typeof value.conv.id === "string" && Array.isArray(value.messages);
const finite = (value) => (Number.isFinite(value) && value >= 0 ? value : null);

export const manifest = Object.freeze({
  id: "mira",
  label: "Exported",
  order: 1,
  routes: ["file"],
  projects: "none",
  getExport: { steps: [], later: false },
  menuLabels: {},
  losses: {},
  version: "1",
});

// A session's first line starts it (the stock importer's own test); a file of lines belongs to this adapter
// when that line says so, and every line of that file goes with it.
export async function recognise(entries) {
  // A backup's archive is the adapter's whole, whatever else it holds.
  const backups = await backupsIn(entries);
  const sessions = new Set();
  for (const entry of entries) {
    if (backups.has(archiveKey(entry))) continue;
    if (entry.kind !== "jsonl-line" || entry.index !== 0) continue;
    const first = await peek(entry);
    if (isMap(first) && first.type === "session" && typeof first.id === "string") sessions.add(keyOf(entry));
  }
  const mine = [];
  for (const entry of entries) {
    if (backups.has(archiveKey(entry))) mine.push(entry);
    else if (entry.kind === "jsonl-line") { if (sessions.has(keyOf(entry))) mine.push(entry); }
    else if (entry.kind === "json" || entry.kind === "json-element") { const value = await peek(entry); if (isPair(value) || (entry.kind === "json" && isSettingsFile(value))) mine.push(entry); }
  }
  return mine;
}

// What the chat is, in the common model's words; the records themselves stay in `native`.
function chatOf(conv, messages) {
  const described = messages.filter((message) => isMap(message) && typeof message.id === "string" && ROLES.has(message.role))
    .map((message) => ({ sourceId: message.id, parentSourceId: typeof message.parent === "string" ? message.parent : null, role: message.role,
      text: typeof message.content === "string" ? message.content : "", reasoning: typeof message.reasoningContent === "string" ? message.reasoningContent : "",
      model: typeof message.model === "string" ? message.model : "", time: finite(message.timestamp) }));
  return { sourceId: conv.id, title: typeof conv.name === "string" ? conv.name : "", updatedAt: finite(conv.lastModified),
    currentLeaf: typeof conv.currNode === "string" ? conv.currNode : null, messages: described, native: { conv, messages } };
}

export async function read(entries, report, { backupOnly = false } = {}) {
  // One backup at a time; its chats are the interface's own sessions under browser/chats/, filed as its catalog says.
  const backups = await backupsIn(entries), categories = new Map(), excluded = new Set();
  let backup = null, settingsFile = null, records;
  for (const [inputKey, { container, manifest }] of backups) {
    if (backup) {
      excluded.add(inputKey);
      report.notImported.push(inputResult(inputKey, { path: container, reason: "reason.unsupported" }));
      continue;
    }
    const opened = await openBackup(entries, container, manifest, inputKey);
    if (opened.damaged) {
      for (const name of opened.damaged) report.notImported.push(inputResult(inputKey, { path: name, container, reason: "reason.damaged" }));
    } else ({ records, ...backup } = opened);
  }
  const rest = [];
  for (const entry of entries) {
    if (backups.has(archiveKey(entry))) {
      if (backup && archiveKey(entry) === backup.inputKey && entry.kind === "jsonl-line" && entry.path.startsWith("browser/chats/")) rest.push(entry);
      continue;
    }
    if (entry.kind === "json") {
      const value = await peek(entry);
      if (isSettingsFile(value)) {
        if (backup || settingsFile) {
          excluded.add(entry.inputIndex ?? entry.container ?? entry.path);
          report.notImported.push(inputResult(entry.inputIndex, { path: entry.path, container: entry.container, reason: "reason.unsupported" }));
        }
        else { settingsFile = value; categories.set(entry, "backup.chatInterface"); }
        continue;
      }
    }
    if (backupOnly) {
      const path = entry.container ?? entry.path;
      if (!excluded.has(entry.inputIndex ?? path)) report.notImported.push(inputResult(entry.inputIndex, { path, reason: "reason.unsupported" }));
      excluded.add(entry.inputIndex ?? path);
    } else rest.push(entry);
  }
  entries = rest;
  const chats = [];
  const open = new Map();
  const damaged = new Set();
  const refuse = (entry) => {
    if (damaged.has(keyOf(entry))) return;
    damaged.add(keyOf(entry));
    report.notImported.push(inputResult(entry.inputIndex, { path: entry.path, container: entry.container ?? null, reason: "reason.damaged" }));
  };
  for (const entry of entries) {
    if (entry.kind !== "jsonl-line") { const pair = await entry.json(); chats.push(chatOf(pair.conv, pair.messages)); continue; }
    const record = records?.get(entry) ?? await entry.json();
    if (isMap(record) && record.type === "session") {
      // The session line is the conversation without its discriminator and harness marker.
      const { type, harness, ...conv } = record;
      const messages = [];
      open.set(keyOf(entry), { conv, messages });
      chats.push({ conv, messages, lines: true, key: keyOf(entry) });
    } else if (isMap(record) && record.type === "message") {
      const session = open.get(keyOf(entry));
      if (!session || !isMap(record.message)) { refuse(entry); continue; }
      const message = record.message;
      // The export parses `toolCalls` to a list; the database keeps it as text.
      if (message.toolCalls !== undefined && typeof message.toolCalls !== "string") message.toolCalls = JSON.stringify(message.toolCalls);
      session.messages.push(message);
    } else refuse(entry);
  }
  const filed = (chat) => (backup ? { ...chat, projectRef: (backup.filing[chat.sourceId] ?? []).find((id) => typeof id === "string" && id !== "general") ?? null } : chat);
  return { appName: backup ? ui.chatImport.file.backup : manifest.label, source: { app: "mira", chats: chats.filter(chat => !chat.lines || !damaged.has(chat.key)).map((chat) => filed(chat.lines ? chatOf(chat.conv, chat.messages) : chat)) }, losses: [], backup, settingsFile, categories, excluded, none: !backup && !settingsFile && !chats.some(chat => !chat.lines || !damaged.has(chat.key)) };
}
