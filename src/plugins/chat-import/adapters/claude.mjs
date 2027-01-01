// The `claude` adapter (Appendix B, A12, A23, O18): Claude's data export, its
// separate memory download, the export's manifest (claude-export.mjs, D18) and
// the project map (claude-map.mjs). Everything is recognised from its content.
// A chat names no project in Claude's export; its project comes from the map,
// matched only by ids. Recorded text writes on the current branch use O13;
// finding missing attachments belongs to O14.
import { portableSummary } from "../../../lib/portable-summary.mjs";
import { createHash } from "node:crypto";
import { isChat, isProject, isMemories, isAccount, isManifest, sameManifest } from "./claude-export.mjs";
import { rebuild } from "../rebuild.mjs";
import { JOB_LIMITS, inputResult } from "../job.mjs";
import { buildTree } from "../records.mjs";
import { matchMap, parseMap } from "./claude-map.mjs";

export const manifest = Object.freeze({
  id: "claude",
  label: "Claude",
  order: 2,
  routes: ["file", "folder"],
  projects: "guided",
  getExport: { steps: ["claudeRequest.step1", "claudeRequest.step2", "claudeRequest.step3", "claudeRequest.step4", "claudeRequest.step5"], later: true },
  menuLabels: { export: "Export data", download: "Download data" },
  losses: { projectLinks: { panel: "claudeFork" } },
  // Appendix F's panels for this app, and each step's link: the wizard routes from these alone (D18, O18, D19).
  guide: {
    request: "claudeRequest", download: "claudeDownload", fork: "claudeFork", map: "claudeMap",
    mapSteps: ["claudeMap.stepInstall", "claudeMap.stepCopy", "claudeMap.stepSave"], firstStep: "claudeMap.stepChrome", copy: "claudeMap",
    links: { "claudeRequest.step1": { label: "open", target: "claude-export" }, "claudeMap.stepChrome": { label: "download", target: "chrome-download" },
      "claudeMap.stepInstall": { label: "install", target: "extension" }, "claudeMap.stepCopy": { label: "copy", target: "claude-browser" } },
  },
  version: "1",
});

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const ROOT = "00000000-0000-4000-8000-000000000000";
const peek = async (entry) => { try { return await entry.json(); } catch { return null; } };
const peekText = async (entry) => { try { return await entry.text(); } catch { return null; } };
// Account details (`users.json`, `login_history.json`) and the published-artifacts list: Claude's, but not imported.
const isUnused = (value) => (Array.isArray(value) && value.length > 0 && value.every(isAccount))
  || (isMap(value) && Object.keys(value).length === 1 && (Array.isArray(value.login_events) || Array.isArray(value.artifacts)));
// Appendix A12: identify the export by its internal layout and its opening
// metadata, not the outer ZIP name or generic Markdown front matter alone.
function memoryFile({ path, container }, text) {
  if (!text || !/\.md$/iu.test(path) || !/claude-memory/iu.test(path + "/" + (container ?? ""))) return false;
  const header = /^---\r?\n([\s\S]*?)^---\r?$/mu.exec(text);
  return header?.index === 0 && /^name:[ \t]*\S/mu.test(header[1]) && /^description:[ \t]*\S/mu.test(header[1]);
}

// Use the supplied project inventory to distinguish an actual A12 owner
// from a similarly named organizer. A matching name may still be ambiguous;
// only the caller can resolve it to one UUID. Never inspect the ZIP label.
function notePath(entry, byName) {
  const parts = entry.path.split("/");
  const stamped = /^claude-memory-\d{4}(?:[-_. ]|$)/iu;
  const projectAt = i => parts[i] === "projects" && i + 2 < parts.length && byName.has(parts[i + 1]);
  if (entry.container && projectAt(0)) return parts;
  let start = 0;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!/^claude-memory(?:$|[-_. ])/iu.test(parts[i])) continue;
    if (projectAt(i + 1)) return parts.slice(i + 1);
    // Keep account directories below a real export root. A dated
    // download inside a marker-named collection is the stronger root.
    if ((start || entry.container) && /^(projects|areas|people|topics)$/u.test(parts[start])) {
      if (!start || stamped.test(parts[start - 1]) || !stamped.test(parts[i])) continue;
    }
    start = i + 1;
  }
  return parts.slice(start);
}

async function classify(entry) {
  if (entry.kind === "json-element" || entry.kind === "json") {
    const value = await peek(entry);
    if (entry.kind === "json-element") return isChat(value) ? "chat" : isAccount(value) ? "unused" : null;
    if (isProject(value)) return "project";
    if (isMemories(value)) return "memories";
    if (isManifest(value)) return "manifest";
    if (isUnused(value)) return "unused";
    return null;
  }
  if (entry.kind === "file") {
    const text = await peekText(entry);
    if (parseMap(text)) return "map";
    if (memoryFile(entry, text)) return "memoryFile";
  }
  return null;
}

export async function acceptsMap(entries) {
  return entries.length === 1 && !entries[0].container && await classify(entries[0]) === "map";
}

export async function recognise(entries) {
  const mine = [];
  for (const entry of entries) if (await classify(entry)) mine.push(entry);
  return mine;
}

// Appendix B's mapping of one message; null when nothing in it is kept.
function messageOf(raw) {
  const blocks = Array.isArray(raw.content) ? raw.content : [];
  const texts = blocks.filter((block) => block?.type === "text" && typeof block.text === "string" && block.text.trim()).map((block) => block.text);
  const text = texts.length ? texts.join("\n\n") : typeof raw.text === "string" ? raw.text : "";
  const reasoning = blocks.filter((block) => block?.type === "thinking" && typeof block.thinking === "string").map((block) => block.thinking).join("\n\n");
  const toolCalls = blocks.filter((block) => block?.type === "tool_use").map((block) => ({ name: String(block.name ?? "tool"), text: String(block.message || block.name || "") }));
  const results = blocks.filter((block) => block?.type === "tool_result")
    .flatMap((block) => (typeof block.content === "string" ? [block.content] : Array.isArray(block.content) ? block.content : []))
    .map((item) => (typeof item === "string" ? item : !isMap(item) ? "" : item.title || item.url ? [item.title, item.url].filter(Boolean).join(" ")
      : item.type === "text" && typeof item.text === "string" ? item.text : ""))
    .filter((item) => item.trim());
  const missing = name => ({kind:"file", name:String(name || "file"), missing:true, unnamed:!name});
  const named = item => ({ ...missing(item.file_name),
    ...(Number.isSafeInteger(item.file_size) && item.file_size>=0 ? {size:item.file_size} : {}) });
  const attachments = [
    ...blocks.filter((block) => block?.type === "document").map((block) => ({...missing(block.title),name:String(block.title || "document")})),
    ...(Array.isArray(raw.attachments) ? raw.attachments : []).filter(isMap).map((item) => (typeof item.extracted_content === "string"
      ? { kind: "text", name: String(item.file_name || "file"), content: item.extracted_content } : named(item))),
    ...(Array.isArray(raw.files) ? raw.files : []).filter(isMap).map((item) => (named(item))),
  ];
  if (!text.trim() && !reasoning.trim() && !toolCalls.length && !results.length && !attachments.length) return null;
  return { sourceId: raw.uuid, role: raw.sender === "human" ? "user" : "assistant", text, reasoning, toolCalls, toolText: results.join("\n"), attachments, time: raw.created_at ?? null };
}

// One chat: empty messages dropped and their children moved to the dropped message's parent; the current
// branch is the most recent leaf.
function chatOf(raw, projectRef, budget) {
  const parentOf = (message) => (typeof message.parent_message_uuid === "string" && message.parent_message_uuid !== ROOT ? message.parent_message_uuid : null);
  // Validate even the nodes whose content will be discarded. The scanner
  // reports a malformed chat individually and continues with its neighbours.
  const invalid = { sourceId: raw.uuid, title: raw.name, messages: null };
  if (raw.chat_messages.some(row => !isMap(row) || typeof row.uuid !== "string" || !row.uuid ||
    (row.parent_message_uuid != null && typeof row.parent_message_uuid !== "string"))) return invalid;
  let tree;
  try {
    tree = buildTree({ currentLeaf: null, messages: raw.chat_messages.map(row => ({ sourceId: row.uuid, parentSourceId: parentOf(row) })) });
  } catch (error) {
    if (error?.reason === "reason.damaged") return invalid;
    throw error;
  }
  const dropped = new Map(), kept = [];
  for (const message of raw.chat_messages) {
    const mapped = messageOf(message);
    if (mapped) kept.push({ ...mapped, parent: parentOf(message) }); else dropped.set(message.uuid, parentOf(message));
  }
  const known = new Map(kept.map(message => [message.sourceId,message]));
  const resolve = (id) => { const seen = new Set(); while (id && !known.has(id) && dropped.has(id) && !seen.has(id)) { seen.add(id); id = dropped.get(id); } return id; };
  const messages = kept.map(({ parent, ...message }) => ({ ...message, parentSourceId: resolve(parent) }));
  // Choose once on the validated raw tree, before hiding result-only
  // messages. The transcript and replay must follow the same path.
  let end, latest = -Infinity;
  for (const node of tree.nodes.values()) {
    if (node.key === tree.ROOT || node.children.length) continue;
    const time = Date.parse(raw.chat_messages[node.position].created_at ?? "") || 0;
    if (time >= latest) { latest = time; end = node; }
  }
  const leaf = end && known.get(resolve(end.key));
  // Claude chat exports can carry a conversation-wide summary but no
  // summary branch ID. Only an unbranched transcript has a unique scope.
  if (leaf && portableSummary(raw.summary) && [...tree.nodes.values()].every(node=>node.children.length <= 1)) {
    messages.find(message=>message.sourceId===leaf.sourceId).miraHandover = raw.summary;
  }
  if (leaf) {
    const branch = [];
    for (let node = end; node.key !== tree.ROOT; node = tree.nodes.get(node.parentKey)) {
      branch.push(raw.chat_messages[node.position]);
    }
    const files = rebuild(branch.reverse(), {remaining:Math.min(budget.remaining,JOB_LIMITS.jsonBytes), refused:budget.refused});
    for (const file of files) {
      budget.remaining -= file.bytes;
      const attachments = known.get(file.messageId).attachments;
      const missing = attachments.findIndex(item => item.missing && item.name === file.name);
      if (missing >= 0) attachments.splice(missing,1);
      attachments.push({kind:"text",name:file.name,content:file.content});
    }
  }
  return { sourceId: raw.uuid, title: typeof raw.name === "string" ? raw.name : "", createdAt: raw.created_at ?? null, updatedAt: raw.updated_at ?? null,
    projectRef, currentLeaf: leaf?.sourceId ?? null, messages };
}

const fileName = (path) => String(path).split("/").filter(Boolean).at(-1) || "memory.md";

export async function read(entries, report, { skipMap = false } = {}) {
  const found = { chat: [], project: [], memories: [], memoryFile: [], map: [], manifest: [], unused: [] };
  for (const entry of entries) { const kind = await classify(entry); if (kind) found[kind].push(entry); }
  const manifest = found.manifest.length ? await found.manifest[0].json() : null;
  for (const entry of found.manifest.slice(1)) {
    if (!sameManifest(manifest, await entry.json())) throw Object.assign(new Error("MIRA_CHAT_IMPORT_INPUT"), { code:"MIRA_CHAT_IMPORT_INPUT" });
  }
  for (const entry of found.unused) report.notImported.push(inputResult(entry.inputIndex, { path: entry.path, container: entry.container ?? null, reason: "reason.unsupported" }));
  const categories = new Map();
  const labels = { chat: "file.chats", project: "file.projects", memories: "file.memory", memoryFile: "file.memory",
    manifest: "file.manifest", map: "claudeMap.added", unused: "file.account" };
  for (const [kind, entries] of Object.entries(found)) for (const entry of entries) categories.set(entry, labels[kind]);
  const raws = [];
  for (const entry of found.chat) raws.push(await entry.json());
  const projects = [];
  for (const entry of found.project) projects.push(await entry.json());
  const accounts = new Set();
  const checkAccount = (id) => {
    if (typeof id === "string" && id) accounts.add(id.toLowerCase());
    if (accounts.size > 1) throw Object.assign(new Error("MIRA_CHAT_IMPORT_INPUT"), { code: "MIRA_CHAT_IMPORT_INPUT" });
  };
  for (const chat of raws) checkAccount(chat.account?.uuid);
  for (const file of found.unused) {
    const value = await file.json();
    if (Array.isArray(value?.artifacts)) categories.set(file, "file.artifacts");
    for (const user of Array.isArray(value) ? value : [value]) if (user?.email_address) checkAccount(user.uuid);
  }
  const byId = new Map(projects.map((project) => [project.uuid.toLowerCase(), project]));

  // A structured note owns its path, not every note in a separate download.
  const structuredPaths = new Set();
  // The same file may arrive in different jobs, as JSON or Markdown.
  const noteId = (path, content) => "memory-file:" + createHash("sha256").update(path).update("\0").update(content).digest("hex");
  const unfiled = [], ofProject = new Map(), ambiguousMemory = [];
  const byName = new Map();
  for (const project of projects) {
    if (!byName.has(project.name)) byName.set(project.name, new Set());
    byName.get(project.name).add(project.uuid.toLowerCase());
  }
  const put = (projectId, file) => (projectId ? ofProject.set(projectId, [...(ofProject.get(projectId) ?? []), file]) : unfiled.push(file));
  for (const entry of found.memories) {
    const value = await entry.json();
    checkAccount(value.account_uuid);
    if (typeof value.conversations_memory === "string" && value.conversations_memory.trim()) put(null, { sourceId: "memory:conversations", name: "conversations-memory.md", content: value.conversations_memory });
    for (const [projectId, content] of Object.entries(isMap(value.project_memories) ? value.project_memories : {}))
      if (typeof content === "string" && content.trim()) put(projectId.toLowerCase(), { sourceId: `project-memory:${projectId}`, name: "project-memory.md", content });
    for (const file of value.memory_files.filter((row) => isMap(row) && typeof row.path === "string" && typeof row.content === "string")) {
      const inProject = /^\/projects\/([0-9a-f-]{36})\//iu.exec(file.path);
      const path = inProject ? "/projects/" + inProject[1].toLowerCase() + file.path.slice(inProject[0].length - 1) : file.path;
      structuredPaths.add(path);
      put(inProject ? inProject[1].toLowerCase() : null, { sourceId: noteId(path, file.content), name: fileName(file.path), content: file.content });
    }
  }
  const recoveryInputs = [];
  for (const entry of found.memoryFile) {
    const inner = notePath(entry, byName), relative = inner.join("/");
    const named = inner[0] === "projects" && inner.length > 2;
    const matches = named ? byName.get(inner[1]) : null;
    const projectId = matches?.size === 1 ? matches.values().next().value : null;
    // Never treat an unresolved project name as a verified UUID.
    const path = projectId ? "/projects/" + projectId + "/" + inner.slice(2).join("/") : named ? relative : "/" + relative;
    if (structuredPaths.has(path)) continue;
    const content = await entry.text(), sourceId = noteId(path, content);
    recoveryInputs.push(JSON.stringify([relative, entry.inputHash]));
    const file = { sourceId, name: named && !matches ? inner[1] : fileName(entry.path), content };
    if (matches?.size > 1) ambiguousMemory.push({ sourceId: file.sourceId, name: entry.path });
    put(projectId, file);
  }

  for (const [projectRef, notes] of ofProject) {
    if (!byId.has(projectRef)) for (const file of notes) unfiled.push({ ...file, projectRef });
  }

  // The map, if one is among the files, files each listed chat in its project (O18).
  const chatIds = new Set(raws.map((raw) => raw.uuid.toLowerCase()));
  const listed = !skipMap && found.map.length ? parseMap(await found.map[0].text()) : null;
  if (listed) for (const entry of found.map.slice(1)) {
    if (JSON.stringify(parseMap(await entry.text())) !== JSON.stringify(listed))
      throw Object.assign(new Error("MIRA_CHAT_IMPORT_INPUT"), { code:"MIRA_CHAT_IMPORT_INPUT" });
  }
  const matched = listed ? matchMap(listed, { chatIds, projectIds: new Set(byId.keys()) }) : null;
  const budget = {remaining:JOB_LIMITS.importBytes, refused:report.notImported};
  const chats = raws.map((raw) => chatOf(raw, matched?.filing.get(raw.uuid.toLowerCase()) ?? null, budget));
  const needsMap = !listed && projects.some((project) => !project.is_starter_project);
  return {
    source: {
      app: "claude",
      chats,
      projects: projects.map((project) => ({ sourceId: project.uuid.toLowerCase(), name: project.name, description: project.description ?? "", instructions: project.prompt_template ?? "",
        starter: project.is_starter_project === true, memory: ofProject.get(project.uuid.toLowerCase()) ?? [],
        documents: (Array.isArray(project.docs) ? project.docs : []).filter((doc) => isMap(doc) && typeof doc.filename === "string")
          .map((doc) => ({ sourceId: doc.uuid ?? null, name: doc.filename, content: typeof doc.content === "string" ? doc.content : "" })) })),
      files: [],
      memory: unfiled,
    },
    // Unlike the outer export name, each Markdown path defines a source and its owner.
    ambiguousMemory,
    recoveryInputs: recoveryInputs.sort(),
    mapSkipped: skipMap && found.map.length > 0, categories, inputHashes: Object.entries(found).filter(([kind]) => !["map", "manifest"].includes(kind))
      .flatMap(([, items]) => items.map((item) => item.inputHash)).filter(Boolean),
    losses: needsMap ? ["projectLinks"] : [],
    needsMap,
    map: matched ? { counts: matched.counts, notFiled: matched.notFiled, reported: matched.reported } : null,
    manifest,
  };
}
