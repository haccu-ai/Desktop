// The `mira` adapter's backups (O28) and the interface's own settings file
// (A21, D16, M1). A backup is an archive with a `mira-backup.json` at its root,
// format `mira-backup`, version 1; every file the manifest lists is checked
// against the archive member the reader kept for it, by size and SHA-256, and
// any difference refuses the whole backup. The checked files are what the
// owners' parts read from; nothing else in the archive is.

export const MANIFEST = "mira-backup.json";
const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const peek = async (entry) => { try { return await entry.json(); } catch { return null; } };
const NAME = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[^\u0000]{1,512}$/u;

// A label is not an identity: different uploads may share even the same hash.
export const archiveKey = entry => entry.inputIndex ?? entry.container;
export async function backupsIn(entries) {
  const found = new Map();
  for (const entry of entries) {
    if (entry.kind !== "json" || entry.path !== MANIFEST || typeof entry.container !== "string") continue;
    const manifest = await peek(entry);
    if (isMap(manifest) && manifest.format === "mira-backup" && manifest.version === 1 && Array.isArray(manifest.files)) found.set(archiveKey(entry), { container: entry.container, manifest });
  }
  return found;
}

// A settings file the interface's own Export settings wrote: `{ config, timestamp, userOverrides, version: 1 }`.
export const isSettingsFile = (value) => isMap(value) && value.version === 1 && isMap(value.config) && (value.userOverrides === undefined || Array.isArray(value.userOverrides));

// One exported conversation per member, never a second header in the messages.
export const isSessionRecord = (row, index) => index === 0
  ? row?.type === "session" && typeof row.id === "string" && row.id.length > 0
  : row?.type === "message" && isMap(row.message);

// The checked files of one backup, or the files that do not match its manifest.
export async function openBackup(entries, container, manifest, inputKey = container) {
  const members = new Map();
  for (const entry of entries) if (archiveKey(entry) === inputKey && entry.member) members.set(entry.member.path, entry.member);
  const listed = new Map();
  const damaged = [];
  for (const file of manifest.files) {
    const name = isMap(file) && typeof file.name === "string" && NAME.test(file.name) ? file.name : null;
    const member = name ? members.get(name) : null;
    if (!name || listed.has(name) || !member || member.size !== file.bytes || member.sha256 !== file.sha256) { damaged.push(name ?? String(file?.name ?? "")); continue; }
    listed.set(name, member);
  }
  for (const name of members.keys()) if (name !== MANIFEST && !listed.has(name) && !damaged.includes(name)) damaged.push(name);
  if (damaged.length) return { damaged };
  const source = Object.freeze({
    names: () => [...listed.keys()],
    has: (name) => listed.has(name),
    buffer: async (name) => { const member = listed.get(name); if (!member) throw Object.assign(new Error("MIRA_BACKUP_DAMAGED"), { code: "MIRA_BACKUP_DAMAGED" }); return member.buffer(); },
    path: (name) => listed.get(name)?.staged ?? null,
  });
  const json = async (name) => { if (!source.has(name)) return null; try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await source.buffer(name))); } catch { return null; } };
  const reports = await json("browser/reports.json");
  if (source.has("browser/reports.json") && !isMap(reports)) damaged.push("browser/reports.json");
  const settings = await json("browser/chat-settings.json");
  const preferences = await json("browser/interface.json");
  const items = Array.isArray(manifest.items) ? manifest.items : [];
  const selected = (id) => items.some(item => item?.kind === "chatSettings" && item.id === id);
  if ((source.has("browser/chat-settings.json") || selected("chatInterface")) && !isSettingsFile(settings)) damaged.push("browser/chat-settings.json");
  if ((source.has("browser/interface.json") || selected("interface")) && !isMap(preferences)) damaged.push("browser/interface.json");
  const ids = new Set(), records = new Map();
  for (const entry of entries) {
    if (archiveKey(entry) !== inputKey || !entry.path.startsWith("browser/chats/")) continue;
    if (entry.kind !== "jsonl-line") { damaged.push(entry.path); continue; }
    const row = await peek(entry);
    if (!isSessionRecord(row, entry.index) || (entry.index === 0 && ids.has(row.id))) {
      damaged.push(entry.path);
      continue;
    }
    if (entry.index === 0) ids.add(row.id);
    records.set(entry, row);
  }
  if (Array.isArray(manifest.items)) {
    for (const item of items) if (item?.kind === "chats" && !ids.delete(item.id)) damaged.push(String(item.id));
    if (ids.size) damaged.push("browser/chats/");
  }
  if (damaged.length) return { damaged };
  const catalog = await json("parts/projects-rag/catalog.json");
  return { records, inputKey, container, source, manifest, settings, preferences, reports,
    filing: isMap(catalog?.chats) ? catalog.chats : {} };
}
