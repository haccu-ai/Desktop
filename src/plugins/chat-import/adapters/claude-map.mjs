// A Claude project map (O18, A15, Appendix D): the file Claude's browser
// extension writes, listing each project with the chats inside it. It is
// recognised from its content, never its name. Projects and chats are known
// only by the ids in their links; titles are kept as data and never matched.

const PROJECT = /^PROJECT:\s*(.*)$/u;
const LINK = /^LINK:\s*https:\/\/claude\.ai\/project\/([0-9a-f-]{36})\/?\s*$/iu;
const CHATS = /^CHATS:\s*(\d+)\s*$/u;
const CHAT = /^https:\/\/claude\.ai\/chat\/([0-9a-f-]{36})\/?\s*(?:\|\s*(.*))?$/iu;
const TOTAL = /^TOTAL:\s*(\d+)\s+projects?,\s*(\d+)\s+chats?\.?\s*$/iu;
const INCOMPLETE = /^INCOMPLETE:\s*(.*)$/u;

// `{ projects: [{ id, name, chatIds, titles, declared, incomplete }], total }`, or null when the text is not a map.
// Every line that is not blank must be one of the layout's lines, and every project must carry its link.
export function parseMap(text) {
  if (typeof text !== "string") return null;
  const projects = [];
  let total = null, current = null;
  for (const raw of text.replace(/^﻿/u, "").split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line) continue;
    let match;
    if ((match = PROJECT.exec(line))) { current = { id: null, name: match[1].trim(), chatIds: [], titles: {}, declared: null, incomplete: null }; projects.push(current); }
    else if (!current || total) return null;
    else if ((match = LINK.exec(line))) { if (current.id) return null; current.id = match[1].toLowerCase(); }
    else if ((match = CHATS.exec(line))) current.declared = Number(match[1]);
    else if ((match = INCOMPLETE.exec(line))) current.incomplete = match[1].trim() || "incomplete";
    else if ((match = CHAT.exec(line))) { const id = match[1].toLowerCase(); current.chatIds.push(id); current.titles[id] = (match[2] ?? "").trim(); }
    else if ((match = TOTAL.exec(line))) total = { projects: Number(match[1]), chats: Number(match[2]) };
    else return null;
  }
  if (!projects.length || projects.some((project) => !project.id)) return null;
  return { projects, total };
}

// Which project each chat of the export goes into, and what the map could not settle (O18).
// `chatIds` and `projectIds` are the export's own; the result's `filing` maps a chat to its project.
export function matchMap(map, { chatIds, projectIds }) {
  const filing = new Map(), notFiled = [], reported = [];
  const seen = new Map();
  for (const project of map.projects) for (const id of new Set(project.chatIds)) seen.set(id, [...(seen.get(id) ?? []), project]);
  for (const project of map.projects) {
    if (!projectIds.has(project.id)) { reported.push({ kind: "project", id: project.id, name: project.name, reason: "reason.notInExport" }); continue; }
    const listed = new Set(project.chatIds);
    if (project.incomplete !== null || (project.declared !== null && project.declared !== listed.size))
      reported.push({ kind: "project", id: project.id, name: project.name, reason: "reason.listIncomplete" });
    for (const id of listed) {
      if (!chatIds.has(id)) { notFiled.push({ id, title: project.titles[id], reason: "reason.notInExport" }); continue; }
      if (seen.get(id).length > 1) continue;
      filing.set(id, project.id);
    }
  }
  for (const [id, projects] of seen) if (projects.length > 1 && chatIds.has(id)) notFiled.push({ id, title: projects[0].titles[id], reason: "reason.twoProjects" });
  const chats = new Set(map.projects.flatMap((project) => project.chatIds)).size;
  if (map.total && (map.total.projects !== map.projects.length || map.total.chats !== chats)) reported.push({ kind: "list", id: null, name: "", reason: "reason.listIncomplete" });
  return { filing, notFiled, reported, counts: { projects: map.projects.length, chats } };
}
