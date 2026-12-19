const ENTRY_LIMIT = 3000, TOTAL_LIMIT = 8000, NOTICE_LIMIT = 1000;
const ITEM_LIMIT = 32, SOURCE_BYTES = 262144, READ_BYTES = 9000;
const TEXT_FORMATS = new Set(["application/json", "application/x-ndjson", "application/xml", "application/yaml", "application/toml"]);
const OWNER_RANK = { portfolio: 0, group: 1, project: 2 };
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const origin = row => `${row.ownerType} ${row.ownerName}${row.id === undefined ? "" : ` › ${row.name}`}`;
const blank = text => text.trim() === "";
const cut = (text, room) => {
  if (text.length <= room) return text;
  const end = room > 0 && (text.charCodeAt(room - 1) & 0xFC00) === 0xD800 ? room - 1 : room;
  return text.slice(0, end);
};
const readable = row => Number.isSafeInteger(row.bytes) && row.bytes >= 0 && row.bytes <= SOURCE_BYTES &&
  typeof row.format === "string" && (row.format.startsWith("text/") || TEXT_FORMATS.has(row.format));

function ordered(standing) {
  const byOwner = (a, b) => OWNER_RANK[a.ownerType] - OWNER_RANK[b.ownerType] || compare(a.ownerName, b.ownerName) || compare(a.name ?? "", b.name ?? "");
  const newest = (a, b) => compare(b.createdAt, a.createdAt) || compare(a.name, b.name) || byOwner(a, b);
  const scopes = standing.filter(row => row.kind === "scope-description").sort(byOwner);
  const project = standing.filter(row => row.kind === "project-description").sort(byOwner);
  const items = kind => standing.filter(row => row.kind === kind);
  return [...scopes, ...project, ...items("instruction").sort(byOwner),
    ...items("decision").sort(newest), ...items("assumption").sort(newest)];
}

async function readItem(row, acquire, signal) {
  signal?.throwIfAborted();
  let lease;
  try { lease = await acquire({ id: row.id, revision: row.revision, contentHash: row.contentHash }, signal); }
  catch { signal?.throwIfAborted(); return null; }
  let result = null;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const bounded = row.bytes > READ_BYTES;
    let consumed = 0, text = "";
    for await (const chunk of await lease.openRead()) {
      signal?.throwIfAborted();
      const part = chunk.subarray(0, READ_BYTES - consumed);
      text += decoder.decode(part, { stream: true });
      consumed += part.byteLength;
      if (consumed >= READ_BYTES) break;
    }
    if (!bounded) text += decoder.decode();
    lease.assertCurrent();
    result = { text, bounded };
  } catch { signal?.throwIfAborted(); }
  finally { try { await lease.release(); } catch { /* the store keeps its own close debt */ } }
  signal?.throwIfAborted();
  return result;
}

function notice(names) {
  const head = "Also saved for this project and not shown in full: ", tail = ". Read them with search_project_sources.";
  const quoted = names.map(name => JSON.stringify(name));
  for (let count = quoted.length; count > 0; count -= 1) {
    const text = head + quoted.slice(0, count).join(", ") + (count < quoted.length ? ` and ${quoted.length - count} more` : "") + tail;
    if (text.length <= NOTICE_LIMIT) return text;
  }
  return `${head}${quoted.length} items${tail}`;
}

export async function readStanding({ standing, acquire, signal } = {}) {
  const entries = [], named = [], marked = new Set();
  const mark = (name, entry) => { if (!entry || !marked.has(entry)) { named.push(name); if (entry) marked.add(entry); } };
  let room = TOTAL_LIMIT, acquired = 0;
  for (const row of ordered(standing)) {
    const name = origin(row);
    if (room <= 0) { mark(name); continue; }
    let text, partial = false;
    if (row.id === undefined) text = row.text;
    else if (!readable(row) || acquired >= ITEM_LIMIT) { mark(name); continue; }
    else {
      acquired += 1;
      const read = await readItem(row, acquire, signal);
      if (!read) { mark(name); continue; }
      ({ text } = read); partial = read.bounded;
    }
    if (blank(text)) {
      if (partial) mark(name);
      continue;
    }
    const kept = cut(text, Math.min(ENTRY_LIMIT, room));
    if (blank(kept)) { mark(name); continue; }
    const entry = { kind: row.kind, origin: name, text: kept };
    entries.push(entry); room -= kept.length;
    if (partial || kept.length < text.length) mark(name, entry);
  }
  const noticeText = () => (named.length ? notice(named) : "");
  const total = () => entries.reduce((sum, entry) => sum + entry.text.length, 0) + noticeText().length;
  while (total() > TOTAL_LIMIT && entries.length) {
    const last = entries.at(-1), kept = cut(last.text, Math.max(0, last.text.length - (total() - TOTAL_LIMIT)));
    mark(last.origin, last);
    if (blank(kept)) entries.pop(); else last.text = kept;
  }
  signal?.throwIfAborted();
  const list = entries.map(entry => Object.freeze({ ...entry }));
  if (named.length) list.push(Object.freeze({ kind: "not-shown", origin: "project", text: noticeText() }));
  return Object.freeze(list);
}
