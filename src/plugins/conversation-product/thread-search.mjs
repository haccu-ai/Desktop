// Pi owns the messages and matching. The browser supplies only its live thread
// headers, so deleted chats and abandoned branches cannot become search hits.
import { projectBrowserBranch, readTurnProjections } from "./turn-projection.mjs";
import { unpublishedAttempt } from "./provider-failure.mjs";
import { readCorrelation } from "./correlation.mjs";
import { browserMessageCorrelationDigests } from "./browser-message.mjs";

function publicBranch(manager, leaf) {
  const spans = readTurnProjections(manager);
  const ends = spans.filter(span => span.data?.rows.some(row => row.id === leaf)).map(span => span.entryId);
  const old = readCorrelation(manager).filter(row => row.data.browserAnchorId === leaf);
  for (const end of [...ends, ...old.map(row => row.entryId)].reverse()) {
    try { return projectBrowserBranch(manager, end, { throughBrowserAnchorId: leaf }); }
    catch (error) { if (error.code !== "MIRA_HISTORY_REALIZATION_INCOMPLETE") throw error; }
  }
  return [];
}

function publicText(manager, row) {
  if (!["user", "assistant"].includes(row.kind) || !row.semanticAnchorId) return "";
  const msg = manager.getEntry(row.semanticAnchorId)?.message;
  if (msg?.role !== row.kind || row.kind === "assistant" && unpublishedAttempt(msg)) return "";
  const text = typeof msg.content === "string" ? msg.content :
    msg.content.filter(part => part.type === "text").map(part => part.text).join("");
  // A prepared user message can include material extracted from attachments.
  if (row.kind === "user" && browserMessageCorrelationDigests({role:"user", content:text}).requestMessageSha256 !== row.requestMessageSha256) return "";
  return text;
}

// Pi supplies session recency. Only projected public rows from the current
// browser branch can contribute content, even when several personas share it.
export async function searchThreadSessions(entries, visibility, args, headers, signal, listSessions) {
  const { fuzzyFilter } = await import("@earendil-works/pi-tui");
  if (!Array.isArray(headers)) throw new Error("Missing thread headers");
  const query = (args.query ?? "").trim();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const limit = Math.min(args.limit ?? 8, 20);
  signal?.throwIfAborted();
  visibility.assertCurrent();
  const headersById = new Map();
  for (const [id, title, leaf] of headers) {
    if ([id, title, leaf].every(value => typeof value === "string")) headersById.set(id, {title, leaf});
  }
  const sessions = new Map();
  for (const [key, {manager}] of entries) {
    const [id] = JSON.parse(key);
    if ((!args.threadId || args.threadId === id) && headersById.has(id) && visibility.canSearchThread(id))
      sessions.set(manager.getSessionId(), {id, manager});
  }
  if (!sessions.size) return [];
  const ordered = args.threadId ? [...sessions.keys()].map(id => ({id})) : await listSessions(signal);
  signal?.throwIfAborted();
  visibility.assertCurrent();
  const threads = new Map();
  for (const info of ordered) {
    const session = sessions.get(info.id);
    if (!session || !visibility.canSearchThread(session.id)) continue;
    const {id, manager} = session;
    const {title, leaf} = headersById.get(id);
    const thread = threads.get(id) ?? {id, title, messages:new Map()};
    for (const row of publicBranch(manager, leaf)) {
      const text = publicText(manager, row);
      if (!text) continue;
      if (!thread.title && row.kind === "user") thread.title = text.trim().slice(0, 80);
      const timestamp = manager.getEntry(row.semanticAnchorId).message.timestamp ?? 0;
      const key = JSON.stringify([row.id, text]);
      if (!thread.messages.has(key)) thread.messages.set(key, {text, timestamp, role:row.kind});
    }
    if (thread.messages.size) threads.set(id, thread);
  }
  const candidates = [...threads.values()];
  const titleHits = new Set(query ? fuzzyFilter(candidates, query, item => item.title) : []);
  const results = [];
  for (const [index, thread] of candidates.entries()) {
    const messages = [...thread.messages.values()].sort((a,b) => a.timestamp - b.timestamp);
    const relevant = messages.filter(({text}) => terms.some(term => text.toLowerCase().includes(term)));
    const matched = terms.length > 0 && (titleHits.has(thread) ||
      terms.every(term => relevant.some(({text}) => text.toLowerCase().includes(term))));
    // A keyword miss must not inject unrelated recent messages into a turn.
    // Query-less recency and explicit thread reads still use Pi's public branch.
    if (query && !matched) continue;
    const reason = args.threadId ? "requested thread" : matched ? "keyword match" : "recent thread";
    const selected = matched && !args.threadId && relevant.length ? relevant : messages;
    const expanded = Boolean(args.threadId) || (!matched && index === 0);
    const count = expanded ? 12 : 3;
    const excerpt = selected.slice(-count).map(({role, text}) => {
      const hit = matched && !args.threadId ? terms.find(term => text.toLowerCase().includes(term)) : null;
      const start = hit ? Math.max(0, text.toLowerCase().indexOf(hit) - 100) : 0;
      return role + ": " + text.slice(start, start + (expanded ? 1200 : 460));
    }).join("\n");
    results.push({threadId:thread.id, title:thread.title || "Chat", reason, excerpt});
  }
  return results.slice(0, limit);
}
