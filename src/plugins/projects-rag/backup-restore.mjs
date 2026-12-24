// Restoring projects-rag's part of a MIRA backup (O28): projects, portfolios,
// shared libraries, personas and documents, through the import writer. No id
// in a backup is reused: MIRA makes these ids from names, so the same id names
// a different item on another computer. Every item gets a new id and every
// reference inside the backup follows it. An item whose name is one of the
// owner's is merged (projects, portfolios, libraries), duplicated or skipped,
// as the preview's choices say; a merge adds and never changes.
import { portableBinding } from "./catalog-import.mjs";
import { createHash } from "node:crypto";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const CATALOG = "parts/projects-rag/catalog.json";
const UI_KIND = Object.freeze({ projects: "projects", portfolios: "portfolios", libraries: "sources", personas: "personas" });
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => typeof value === "string" && value.length > 0;
const idsOf = (value) => (Array.isArray(value) ? value.filter((id) => typeof id === "string") : []);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The backup's catalog, checked for the fields the restore uses.
async function readCatalog(source) {
  if (!source.has(CATALOG)) return null;
  let state;
  try { state = JSON.parse((await source.buffer(CATALOG)).toString("utf8")); } catch { fail("MIRA_BACKUP_DAMAGED"); }
  const rows = (kind, name) => (Array.isArray(state?.[kind]) && state[kind].every((row) => plain(row) && text(row.id) && text(row[name])) ? state[kind] : fail("MIRA_BACKUP_DAMAGED"));
  const sources = Array.isArray(state?.sources) ? state.sources.filter((row) => plain(row) && text(row.id) && text(row.name) && text(row.ownerId) && /^[0-9a-f]{64}$/.test(row.contentHash ?? ""))
    // A persona's documents are never standing memory, whatever an archive says.
    .map(row => (row.ownerKind === "personas" ? { ...row, typedMemory: null } : row)) : [];
  return { projects: rows("projects", "name").filter(row => row.id !== "general" || sources.some(doc => doc.ownerKind === "projects" && doc.ownerId === row.id)), portfolios: rows("portfolios", "name"), libraries: rows("libraries", "name"),
    personas: rows("personas", "title"), sources, chats: plain(state.chats) ? state.chats : {}, personaChats: plain(state.personaChats) ? state.personaChats : {} };
}

const personaFields = (row, targets = []) => ({ title: row.title, instructions: row.instructions,
  ...(text(row.discussionPrompt) ? { discussionPrompt: row.discussionPrompt } : {}), ...(text(row.colour) ? { colour: row.colour } : {}), ...(text(row.modelBinding) ? { modelBinding: portableBinding(row.modelBinding, row.localModelKey, targets) } : {}) });

export function createBackupRestore({ writer, index, documentBytes, readLocalTargets = () => [] }) {
  if (!writer || !index) fail("MIRA_BACKUP_PART_INVALID");
  const alreadyPresent = (ownerId, doc) => writer.matchingDocument(doc.ownerKind, ownerId, doc.name, doc.contentHash,
    doc.typedMemory, { sourceId: `backup:source:${doc.id}`, format: doc.format });
  const nameOf = (kind, row) => (kind === "personas" ? row.title : row.name);

  return Object.freeze({
    // One row per item, new or matching one of the owner's by name; and the search indices, when the backup holds any.
    async preview(source) {
      const backup = await readCatalog(source);
      if (!backup) return [];
      const targets = backup.personas.some(row => row.localModelKey) ? readLocalTargets() : [];
      const rows = [], matchedProjects = new Map();
      for (const kind of ["projects", "portfolios", "libraries", "personas"]) for (const row of backup[kind]) {
        const documents = backup.sources.filter((doc) => doc.ownerKind === kind && doc.ownerId === row.id);
        const unfiled = kind === "projects" && row.id === "general";
        const match = unfiled ? writer.row("projects", "general") : writer.findByName(kind, nameOf(kind, row));
        if (kind === "projects" && match) matchedProjects.set(row.id, match.id);
        const applied = Boolean(match) && (kind !== "personas" || JSON.stringify(personaFields(row, targets)) === JSON.stringify(personaFields(match)))
          && documents.every(doc => alreadyPresent(match.id, doc))
          && idsOf(row.projectIds).every(id => match.projectIds?.includes(matchedProjects.get(id)));
        const same = unfiled && applied;
        const yours = Date.parse(match?.updatedAt), incoming = Date.parse(row.updatedAt);
        const bytes = documents.reduce((sum, doc) => sum + (doc.bytes ?? 0), 0);
        const yoursBytes = match && documentBytes?.(kind, match.id);
        rows.push({ kind: UI_KIND[kind], id: row.id, applied,
          ...(Number.isSafeInteger(yoursBytes) && (bytes || yoursBytes) ? { yoursBytes, incomingBytes: bytes } : {}),
          ...(Number.isFinite(yours) && Number.isFinite(incoming) ? { yours, incoming } : {}), name: unfiled ? match.name : nameOf(kind, row), state: same ? "same" : match ? "match" : "new",
          children: { documents: documents.map((doc) => ({ id: doc.id, name: doc.name, bytes: doc.bytes })), ...(Array.isArray(row.projectIds) ? { projects: idsOf(row.projectIds) } : {}) }, bytes });
      }
      if (source.names().some((name) => name.startsWith("data/projects-rag/indexes/"))) rows.push({ kind: "indices", id: "all", labelKey: "backup.indices", state: "new" });
      return rows;
    },

    // `choices`: `[{ kind, id, action, documents? }]` for the ticked items, `action` new, merge, duplicate or skip.
    // Returns the new ids, each chat's projects and personas by them, and what was made or added, for the ledger.
    async restore(source, choices, context, signal) {
      const backup = await readCatalog(source);
      const made = { projects: [], portfolios: [], libraries: [], personas: [], sources: [], added: [], notRestored: [] };
      if (!backup) return { projectMap: {}, chats: {}, made };
      const chosen = new Map(choices.map((choice) => [`${choice.kind}:${choice.id}`, choice]));
      const actionOf = (kind, id) => chosen.get(`${UI_KIND[kind]}:${id}`)?.action ?? null;
      const origin = (what, id) => ({ app: "mira", sourceId: `backup:${what}:${id}`, jobId: context.jobId });
      const maps = { projects: {}, portfolios: {}, libraries: {}, personas: {} };
      const merged = new Set(), paths=[];
      const bindPath = (doc,record) => paths.push([`mira-source:${doc.id}:${doc.revision}`,`mira-source:${record.id}:${record.revision}`]);

      // Only a persona selected for restore can supply a restored chat's binding.
      for (const row of backup.personas) {
        signal?.throwIfAborted();
        const action = actionOf("personas", row.id);
        if (action === "new" || action === "duplicate") {
          const { id, revision } = await writer.createPersona(personaFields(row, row.localModelKey ? readLocalTargets() : []), origin("persona", row.id));
          maps.personas[row.id] = id;
          made.personas.push({ id, name: writer.row("personas", id)?.title ?? row.title, revision });
        }
      }
      // Projects first, since portfolios, libraries, documents and chats refer to them.
      for (const row of backup.projects) {
        signal?.throwIfAborted();
        const action = actionOf("projects", row.id), match = writer.findByName("projects", row.name);
        if (!action || action === "skip") continue;
        if (row.id === "general") {
          if (action !== "merge") fail("MIRA_BACKUP_SELECTION_INVALID");
          maps.projects.general = "general";
          merged.add("projects:general");
          continue;
        }
        if (action === "merge" && match) { maps.projects[row.id] = match.id; merged.add(`projects:${match.id}`); made.projects.push({ id: match.id, merged: true, name: match.name }); continue; }
        const { id } = await writer.createProject({ name: row.name, summary: row.summary ?? "", importOrigin: origin("project", row.id) });
        maps.projects[row.id] = id;
        const current = writer.row("projects", id);
        made.projects.push({ id, merged: false, name: current.name, text: current.summary });
      }
      for (const kind of ["portfolios", "libraries"]) for (const row of backup[kind]) {
        signal?.throwIfAborted();
        const action = actionOf(kind, row.id), match = writer.findByName(kind, row.name);
        if (!action || action === "skip") continue;
        const projectIds = [...new Set(idsOf(row.projectIds).map((id) => maps.projects[id]).filter(Boolean))];
        if (action === "merge" && match) {
          maps[kind][row.id] = match.id;
          merged.add(`${kind}:${match.id}`);
          const add = await writer.addProjects(kind, match.id, projectIds, context.jobId);
          if (add.length) made.added.push({ kind, id:match.id, projectIds:add, jobId:context.jobId });
          continue;
        }
        const create = kind === "portfolios" ? writer.createPortfolio : writer.createLibrary;
        const { id } = await create({ name: row.name, description: row.description ?? "", projectIds, importOrigin: origin(kind === "portfolios" ? "portfolio" : "library", row.id) });
        maps[kind][row.id] = id;
        const current = writer.row(kind, id);
        made[kind].push({ id, name: current.name, text: current.description, projectIds: [...current.projectIds] });
      }

      // Documents, each under its owner's new id; within a merge, one already there by name and contents is not added again.
      const withIndex = chosen.has("indices:all");
      const offered = [], writes = new Map();
      try {
        for (const doc of backup.sources) {
          signal?.throwIfAborted();
          const owner = maps[doc.ownerKind]?.[doc.ownerId];
          if (!owner) continue;
          const named = chosen.get(`${UI_KIND[doc.ownerKind]}:${doc.ownerId}`)?.documents;
          if (Array.isArray(named) && !named.includes(doc.id)) continue;
          const prior = writer.findSourceByOrigin(origin("source", doc.id), doc.ownerKind, owner);
          if (prior && (prior.revision !== 1 || prior.contentHash !== doc.contentHash)) continue;
          if (!prior && merged.has(`${doc.ownerKind}:${owner}`)) {
            const existing=alreadyPresent(owner,doc);
            if (existing) { bindPath(doc,existing); continue; }
          }
          const blob = `data/projects-rag/blobs/${doc.contentHash}`;
          const body = source.has(blob) ? await source.buffer(blob) : null;
          if (!body || sha256(body) !== doc.contentHash) { made.notRestored.push({ name: doc.name, reason: "reason.damaged" }); continue; }
          // An index is offered only for this content; the index service takes it only with this computer's embedding model.
          const indexName = `data/projects-rag/indexes/${doc.id}.json`;
          if (withIndex && source.has(indexName)) {
            let record = null;
            try { record = JSON.parse((await source.buffer(indexName)).toString("utf8")); } catch { record = null; }
            if (record?.source?.contentHash === doc.contentHash && await index.offerReady(record, writes)) offered.push(doc.contentHash);
          }
          const { record } = await writer.publishSource({ ownerKind: doc.ownerKind, ownerId: owner, name: doc.name, body, format: doc.format,
            typedMemory: doc.typedMemory ?? null, originalCreatedAt: doc.createdAt, importOrigin: origin("source", doc.id) }, signal);
          if (await writes.get(record.id)) made.indices = (made.indices ?? 0) + 1;
          bindPath(doc,record);
          made.sources.push({ typedMemory: record.typedMemory, ownerKind: record.ownerKind, ownerId: record.ownerId, name: record.name, id: record.id, revision: record.revision, contentHash: record.contentHash });
        }
      } finally { index.withdrawOffers(offered); }

      // Each backup chat's further projects and chosen personas, by the new ids, set once the browser confirms the chat.
      const chats = {};
      for (const [chat, ids] of Object.entries(backup.chats)) {
        const projectIds = [...new Set(idsOf(ids).map((id) => maps.projects[id]).filter(Boolean))];
        const personas = {};
        for (const [projectId, selection] of Object.entries(backup.personaChats[chat]?.selections ?? {})) {
          const target = projectId === "general" ? "general" : maps.projects[projectId];
          const personaIds = [...new Set(idsOf(selection?.personaIds).map((id) => maps.personas[id]).filter(Boolean))];
          if (target && personaIds.length) personas[target] = personaIds;
        }
        chats[chat] = { projectIds, personas };
      }
      const reportMaps = Object.fromEntries(Object.entries(maps).map(([kind,values])=>[kind,Object.entries(values)]));
      return { projectMap: maps.projects, chats, made, reportMaps:{...reportMaps,paths} };
    },
  });
}
