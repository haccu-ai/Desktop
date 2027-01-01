// Coding transcripts are historical conversation data, never runnable sessions.
// Only visible turns and explicitly identified plaintext summaries cross. No tools, permissions, workspace
// paths, environment, reasoning, attachments or saved agent instructions.
import { portableSummary } from "../../../lib/portable-summary.mjs";
import { attachClaudeSummaries } from "../coding-compaction.mjs";
import { createHash } from "node:crypto";
import { checkChat, validSourceId } from "../model.mjs";
import { inputResult } from "../job.mjs";

const key = e => JSON.stringify([e.inputIndex, e.container, e.path]);
const groups = entries => Map.groupBy(entries.filter(e => e.kind === "jsonl-line"), key);
const readRow = async e => { try { return await e.json(); } catch (error) {
  if (!(error instanceof SyntaxError)) throw error;
  return null;
} };
const visible = role => role === "user" || role === "assistant";

function content(value, types) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.filter(part => types.includes(part?.type) && typeof part.text === "string")
    .map(part => part.text).join("\n");
}

function session(app, row) {
  if (app === "codex") return row?.type === "session_meta" && row.payload?.id;
  if (!visible(row?.type) || row.message?.role !== row.type || !validSourceId(row.uuid)) return;
  return row.sessionId;
}

function visibleText(message,codex) {
  const role = message.role;
  let text = content(message.content, codex ? ["input_text","output_text"] : ["text"]);
  if (codex && role === "user") {
    // Codex supplies these envelopes as synthetic user turns.
    text = text.replace(/<(environment_context|permissions instructions|user_instructions|turn_aborted|ide_context)\b[^>]*>[\s\S]*?<\/\1>/gu, "");
    if (/^\s*(?:#\s*AGENTS\.md instructions(?: for |\s*<INSTRUCTIONS>)|<(environment_context|permissions instructions|user_instructions|turn_aborted|ide_context)\b)/u.test(text)) return "";
  }
  return text;
}

// Metadata for the local picker only. Never treat a partial record as a turn.
export function codingHeader(app, prefix) {
  const codex = app === "codex";
  let found, project = "";
  for (const line of prefix.split("\n")) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!codex && (row?.agentId || row?.isSidechain)) continue;
    if (validSourceId(session(app,row))) {
      if (codex && (row.payload.agent_nickname || row.payload.source?.subagent)) return;
      found = session(app,row);
      const cwd = codex ? row.payload.cwd : row.cwd;
      if (typeof cwd === "string") project = cwd.split(/[\\/]/).at(-1).slice(0,100);
    }
    if (!found || row?.isMeta || row?.isCompactSummary) continue;
    if (codex && (row?.type !== "response_item" || row.payload?.type !== "message")) continue;
    const msg = codex ? row.payload : row?.message;
    if (msg?.role !== "user" || (!codex && row.type !== "user")) continue;
    const title = visibleText(msg,codex).trim().split("\n",1)[0].slice(0,120);
    if (title) return {sourceId:found,title,project};
  }
  if (found) return {sourceId:found,project};
}

// Claude records an explicit graph. A compaction starts a new physical
// chain; only its boundary may reconnect it to a logical predecessor.
// Resolve invisible links after reading (attachments may arrive late).
function connectClaude(messages, links, sessionId) {
  const visibleIds = new Set(messages.map(m => m.sourceId));
  const earlier = new Set(), resolved = new Map();
  for (const message of messages) {
    const start = links.get(message.sourceId);
    const scoped = link => link?.sessionId === sessionId && link.agent === start.agent && link.sidechain === start.sidechain;
    let id = scoped(start) ? start.parent : null;
    const trail = new Set();
    while (id && !visibleIds.has(id)) {
      const link = links.get(id);
      if (!scoped(link) || trail.has(id)) { id = null; break; }
      if (resolved.has(id)) { id = resolved.get(id); break; }
      trail.add(id);
      id = link.parent;
    }
    for (const key of trail) resolved.set(key, id);
    // A forward visible edge is not proof of a predecessor. In particular
    // never create a cycle by connecting a boundary to its own descendant.
    message.parentSourceId = earlier.has(id) && scoped(links.get(id)) ? id : null;
    if (scoped(start)) earlier.add(message.sourceId);
  }
}

async function transcript(app, entries, signal, titles) {
  const messages = [], links = new Map();
  let handover, sourceId, sidechain, mainLeaf, mixedAgents = false;
  for (const entry of entries) {
    signal?.throwIfAborted();
    const row = await readRow(entry);
    if (!row) return null;
    const identity = session(app, row);
    if (identity) {
      if (!validSourceId(identity) || (sourceId && sourceId !== identity)) return null;
      sourceId = identity;
      if (app === "claudecode" && (row.isSidechain || row.agentId)) {
        const agent = row.agentId ?? sidechain ?? row.uuid;
        if (!validSourceId(agent)) return null;
        if (sidechain && sidechain !== agent) mixedAgents = true;
        sidechain = agent;
      }
    }
    const codex = app === "codex";
    if (codex && row.type === "compacted") {
      handover = portableSummary(row.payload?.message);
      continue;
    }
    // Codex event_msg duplicates response_item text. Only take the latter.
    if (codex && (row.type !== "response_item" || row.payload?.type !== "message")) continue;
    const message = codex ? row.payload : row.message;
    const role = message?.role;
    const id = codex ? String(entry.index) : row.uuid;
    const parent = codex ? messages.at(-1)?.sourceId : null;
    if (!validSourceId(id)) continue;
    if (!codex) {
      if (links.has(id)) return null;
      const boundary = row.type === "system" && row.subtype === "compact_boundary";
      const summary = row.isCompactSummary === true && row.type === "user" && role === "user"
        ? portableSummary(content(message.content,["text"])) : undefined;
      links.set(id, {boundary,summary,sessionId:row.sessionId, agent:row.agentId, sidechain:Boolean(row.isSidechain), parent:row.parentUuid ?? (boundary ? row.logicalParentUuid : null)});
    }
    if (!visible(role) || (!codex && (row.type !== role || row.isMeta || row.isCompactSummary))) continue;
    const text = visibleText(message,codex);
    if (!text.trim()) continue;
    if (!codex && identity && !row.isSidechain && !row.agentId) mainLeaf = id;
    const time = Date.parse(row.timestamp);
    messages.push({ ...(handover ? {miraHandover:handover} : {}), sourceId:id, parentSourceId:parent ?? null, role, text,
      time:time >= 0 ? time : null, model:typeof message.model === "string" ? message.model : "" });
    handover = undefined;
  }
  if (!sourceId || !messages.length) return null;
  if (app === "claudecode") {
    connectClaude(messages, links, sourceId);
    attachClaudeSummaries(messages,links,sourceId);
  } else if (handover) messages.at(-1).miraHandover = handover;
  if (!mainLeaf && mixedAgents) return null;
  if (!mainLeaf && sidechain) sourceId = "subagent:" + createHash("sha256").update(JSON.stringify([sourceId, sidechain])).digest("hex");
  const main = mainLeaf && sidechain ? messages.filter(m => {
    const link = links.get(m.sourceId);
    return !link?.sidechain && !link?.agent;
  }) : messages;
  const first = main.find(m => m.role === "user") ?? main[0];
  return checkChat({ sourceId, messages, currentLeaf:mainLeaf ?? messages.at(-1).sourceId,
    title:titles?.get(sourceId) ?? Array.from(first.text.trim().split("\n",1)[0].slice(0,200)).slice(0,100).join(""),
    createdAt:messages[0].time, updatedAt:messages.at(-1).time });
}

function adapter(id, label, order) {
  return Object.freeze({
    appendOnly:true,
    manifest:Object.freeze({ id, label, order, version:"1", routes:["file","folder"], projects:"none",
      getExport:{steps:[],later:false,transcript:true}, menuLabels:{}, losses:{} }),
    async recognise(entries) {
      const found = [];
      for (const file of groups(entries).values()) {
        for (const e of file) if (validSourceId(session(id, await readRow(e)))) {
          for (const line of file) found.push(line);
          break;
        }
      }
      return found;
    },
    async read(entries, report, { signal, resources } = {}) {
      const chats = new Map(), disputed = new Set();
      for (const file of groups(entries).values()) {
        const chat = await transcript(id, file, signal, resources?.codingTitles);
        const previous = chats.get(chat?.sourceId);
        if (previous && JSON.stringify(previous) === JSON.stringify(chat)) continue;
        if (!chat || previous || disputed.has(chat.sourceId)) {
          if (chat) { disputed.add(chat.sourceId); chats.delete(chat.sourceId); }
          const e = file[0];
          report.notImported.push(inputResult(e.inputIndex, {path:e.path, container:e.container ?? null, reason:"reason.damaged"}));
        } else chats.set(chat.sourceId, chat);
      }
      return { source:{app:id,chats:[...chats.values()]}, losses:[], none:!chats.size };
    }
  });
}
export const codex = adapter("codex", "Codex", 6);
export const claudeCode = adapter("claudecode", "Claude Code", 7);
