// projects-rag's backup part (O3): projects (with instructions, summary, chat
// links, documents and memory notes), portfolios, shared libraries with their
// documents' original files, personas, and the search indices. What is
// written is the catalog cut down to the chosen items, the content of their
// sources, and, when Search indices is ticked, those sources' indices.
// Restoring is backup-restore.mjs (O28).
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { createBackupRestore } from "./backup-restore.mjs";

const sizeOf = async (path) => {
  try { const info = await lstat(path); return info.isFile() ? info.size : null; }
  catch (error) { if (error?.code === "ENOENT") return null; throw error; }
};

export function createProjectsBackup({ root, catalog, writer, indexService, readLocalTargets = () => [] }) {
  // Restoring needs the import writer and the index service; a part made only to export does without them.
  const restorer = writer && indexService ? createBackupRestore({ writer, index: indexService, readLocalTargets, documentBytes: (kind, id) => ownedBytes(catalog.snapshot(), kind, id) }) : null;
  const restoring = () => restorer ?? (() => { const error = new Error("MIRA_BACKUP_PART_INVALID"); error.code = error.message; throw error; })();
  const blob = (hash) => join(root, "blobs", hash);
  const indexOwner = source => (source.ownerKind === "libraries" ? "sources" : source.ownerKind) + ":" + source.ownerId;
  const index = (id) => join(root, "indexes", `${id}.json`);
  const ownedBytes = (state, kind, id) => state.sources.filter((source) => source.ownerKind === kind && source.ownerId === id).reduce((sum, source) => sum + source.bytes, 0);
  const owned = (state, kind, id) => state.sources.filter((source) => source.ownerKind === kind && source.ownerId === id).length;

  // A project's or library's documents, and a project's filed chats or a portfolio's projects, for a page's Export (O29).
  const documentsOf = (state, kind, id) => state.sources.filter((source) => source.ownerKind === kind && source.ownerId === id).map((source) => ({ id: source.id, name: source.name, bytes: source.bytes }));
  const chatsIn = (state, id) => Object.entries(state.chats).filter(([, ids]) => ids.includes(id)).map(([chat]) => chat);

  // The catalog holding only the chosen items, and the links between them;
  // `documents` limits a chosen project's or library's sources to those named.
  function cut(state, chosen, documents = new Map()) {
    const keep = (kind, rows) => rows.filter((row) => chosen.has(`${kind}:${row.id}`));
    const projects = [state.projects[0], ...keep("projects", state.projects.slice(1))];
    const projectIds = new Set(projects.map((row) => row.id));
    const within = (row) => ({ ...row, projectIds: row.projectIds.filter((id) => projectIds.has(id)) });
    const libraries = keep("sources", state.libraries).map(within);
    const portfolios = keep("portfolios", state.portfolios).map(within);
    const selected = keep("personas", state.personas);
    const targets = selected.some(row => row.modelBinding) ? readLocalTargets() : [];
    const personas = selected.map(({ importOrigin, ...persona }) => {
      const local = targets.find(row => row.identity === persona.modelBinding && row.target.provider === "local-runtime");
      const key = local?.metadata?.portableModelKey;
      return key ? { ...persona, localModelKey: key } : persona;
    });
    const personaIds = new Set(personas.map((row) => row.id));
    const chats = {};
    for (const [chat, ids] of Object.entries(state.chats)) { const kept = ids.filter((id) => projectIds.has(id)); if (chosen.has(`chats:${chat}`) && kept.length) chats[chat] = kept; }
    const personaChats = {};
    for (const [chat, value] of Object.entries(state.personaChats)) {
      if (!chosen.has(`chats:${chat}`)) continue;
      const selections = {};
      for (const [projectId, selection] of Object.entries(value.selections)) {
        if (projectId !== "general" && !chats[chat]?.includes(projectId)) continue;
        const included = selection.personaIds.filter(id => personaIds.has(id));
        if (included.length) selections[projectId] = { personaIds: included };
      }
      if (Object.keys(selections).length) {
        chats[chat] ??= [];
        personaChats[chat] = { selections };
      }
    }
    const owners = { projects: new Set([...projectIds].filter(id => chosen.has(`projects:${id}`))), libraries: new Set(libraries.map((row) => row.id)), portfolios: new Set(portfolios.map((row) => row.id)), personas: personaIds };
    const named = (source) => documents.get(indexOwner(source))?.has(source.id) ?? true;
    const sources = state.sources.filter((source) => owners[source.ownerKind]?.has(source.ownerId) && named(source));
    return { schema: state.schema, revision: state.revision, projects, libraries, portfolios, personas, chats, personaChats, sources };
  }

  return Object.freeze({
    preview: (source, signal) => restoring().preview(source, signal),
    restore: (source, choices, context, signal) => restoring().restore(source, choices, context, signal),
    // Nothing of projects-rag's is set aside: the catalog and sources take a restore's writes at once.
    async applyPending() { return { applied: [], kept: [] }; },
    async list(signal, capture) {
      const state = catalog.snapshot();
      if (capture) { capture.state = state; capture.indices = new Set(); }
      const chatsOf = (id) => Object.values(state.chats).filter((ids) => ids.includes(id)).length;
      const items = [
        ...state.projects.filter(row => !row.system || owned(state, "projects", row.id)).map((row) => ({ kind: "projects", id: row.id, name: row.name, meta: { key: "backup.projectMeta", values: [chatsOf(row.id), owned(state, "projects", row.id)] }, children: { chats: chatsIn(state, row.id), documents: documentsOf(state, "projects", row.id) }, bytes: ownedBytes(state, "projects", row.id) + Buffer.byteLength(JSON.stringify(row)) })),
        ...state.portfolios.map((row) => ({ kind: "portfolios", id: row.id, name: row.name, meta: { key: "backup.portfolioMeta", values: [row.projectIds.length] }, children: { projects: [...row.projectIds] }, bytes: ownedBytes(state, "portfolios", row.id) + Buffer.byteLength(JSON.stringify(row)) })),
        ...state.libraries.map((row) => ({ kind: "sources", id: row.id, name: row.name, meta: { key: "backup.libraryMeta", values: [owned(state, "libraries", row.id)] }, children: { documents: documentsOf(state, "libraries", row.id) }, bytes: ownedBytes(state, "libraries", row.id) + Buffer.byteLength(JSON.stringify(row)) })),
        ...state.personas.map((row) => ({ kind: "personas", id: row.id, name: row.title, meta: { description: row.instructions }, children: { documents: documentsOf(state, "personas", row.id) }, bytes: ownedBytes(state, "personas", row.id) + Buffer.byteLength(JSON.stringify(row)) })),
        // Each filed chat's project, for its description in the list; the chat itself is the browser's.
        ...Object.entries(state.chats).map(([chat, ids]) => ({ kind: "chats", id: chat, meta: { key: "backup.chatMeta", values: { project: state.projects.find((row) => row.id === ids[0])?.name } }, bytes: 0 })),
      ];
      const sizes = new Map();
      for (const source of state.sources) {
        signal?.throwIfAborted();
        const id = indexOwner(source), bytes = await sizeOf(index(source.id));
        if (bytes) capture?.indices.add(source.id);
        if (bytes) sizes.set(id, (sizes.get(id) ?? 0) + bytes);
      }
      const documents = items.flatMap(item => {
        const id = item.kind + ":" + item.id;
        return sizes.has(id) ? [{ id, name: item.name, bytes: sizes.get(id) }] : [];
      });
      if (documents.length) items.push({ kind: "indices", id: "all", labelKey: "backup.indices",
        children: { documents }, bytes: documents.reduce((sum, row) => sum + row.bytes, 0) });
      return items;
    },
    async write(selection, sink, signal, capture) {
      const chosen = new Set(selection.map(({ kind, id }) => `${kind}:${id}`));
      const documents = new Map(selection.filter((item) => item.documents).map((item) => [`${item.kind}:${item.id}`, new Set(item.documents)]));
      const state = capture?.state ?? catalog.snapshot();
      const kept = cut(state, chosen, documents);
      if (capture) capture.documentIds = kept.sources.map(row=>row.id);
      const anything = kept.sources.length || kept.projects.length > 1 || kept.libraries.length || kept.portfolios.length || kept.personas.length;
      const wantsIndex = chosen.has("indices:all");
      const changed = () => { throw Object.assign(new Error("MIRA_BACKUP_CHANGED"), { code: "MIRA_BACKUP_CHANGED" }); };
      if (!anything && wantsIndex) changed();
      if (!anything) return;
      await sink.data("parts/projects-rag/catalog.json", Buffer.from(JSON.stringify(kept)), signal);
      if (wantsIndex) {
        const owners = documents.get("indices:all"), written = new Set();
        for (const source of kept.sources) {
          if (owners && !owners.has(indexOwner(source))) continue;
          if (capture ? !capture.indices.has(source.id) : !(await sizeOf(index(source.id)))) continue;
          await sink.file(`data/projects-rag/indexes/${source.id}.json`, index(source.id), signal);
          written.add(indexOwner(source));
        }
        // An owner whose only indexed documents were deliberately unticked has no index to write; any other absence is a change.
        const dropped = new Set();
        for (const owner of owners ?? []) {
          if (written.has(owner) || !documents.has(owner)) continue;
          const own = state.sources.filter((source) => indexOwner(source) === owner);
          const wasKept = (source) => kept.sources.some((row) => row.id === source.id);
          const indexed = async (source) => capture ? capture.indices.has(source.id) : Boolean(await sizeOf(index(source.id)));
          let keptIndexed = false, droppedIndexed = false;
          for (const source of own) if (await indexed(source)) { if (wasKept(source)) keptIndexed = true; else droppedIndexed = true; }
          if (!keptIndexed && droppedIndexed) dropped.add(owner);
        }
        if (owners ? [...owners].some((owner) => !written.has(owner) && !dropped.has(owner)) || (!written.size && !dropped.size) : !written.size) changed();
      }
      const hashes = new Set();
      for (const source of kept.sources) {
        if (hashes.has(source.contentHash)) continue;
        hashes.add(source.contentHash);
        await sink.file(`data/projects-rag/blobs/${source.contentHash}`, blob(source.contentHash), signal);
      }
    },
  });
}
