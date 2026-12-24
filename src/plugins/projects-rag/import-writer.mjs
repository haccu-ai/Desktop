// The one narrow door the chat importer uses into Projects: projects,
// portfolios, sources and chat placements are written only through here, and
// everything it creates carries the import identity it was created with, so
// a rerun finds it again by that identity and never by its name.
import { mergedIds, sameOrigin } from "./catalog-import.mjs";
const KINDS = new Set(["projects", "portfolios", "libraries", "personas"]);
const nameOf = (kind, row) => (kind === "personas" ? row.title : row.name);
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const lower = (value) => String(value).trim().toLowerCase();
const MAX_NAME = 80;
const MAX_SUMMARY = 1000;
const MAX_TRIES = 1000;

// Cut to the catalog's name limit without leaving half a character behind.
function cut(value, max) {
  const text = String(value ?? "").trim();
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const last = head.charCodeAt(head.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head).trim();
}

// "report.md" -> "report (2).md"; no extension -> "report (2)".
export function numberedName(name, number) {
  if (number < 2) return name;
  const dot = name.lastIndexOf(".");
  const hasExtension = dot > 0 && name.length - dot <= 20;
  const stem = hasExtension ? name.slice(0, dot) : name;
  const extension = hasExtension ? name.slice(dot) : "";
  return `${stem.slice(0, 150)} (${number})${extension}`;
}

const sameSourceOrigin = (row, origin, ownerKind, ownerId) => row.ownerKind === ownerKind && row.ownerId === ownerId &&
  row.origin?.kind === "import" && row.origin.app === origin.app && row.origin.sourceId === origin.sourceId &&
  (row.origin.jobId ?? null) === (origin.jobId ?? null);

// Why a project, portfolio, library or persona an import made must stay:
// renamed, edited, or holding something the import did not put there.
function keepReason(next, kind, row, expected) {
  // Slugs and revision 1 are reusable. Prove ownership inside removeIf,
  // including when a user deletes and recreates the same name before Undo.
  if (expected.createdBy && row.importOrigin?.jobId !== expected.createdBy &&
      !sameOrigin(row.importOrigin, expected.origin)) return "undo.changed";
  if (nameOf(kind, row) !== expected.name) return "undo.renamed";
  if (kind === "personas") {
    if (row.revision !== expected.revision) return "undo.changed";
    if (next.sources.some(source => source.ownerKind === "personas" && source.ownerId === row.id)) return "undo.holdsYours";
    const linked = Object.values(next.personaChats ?? {}).some(chat =>
      Object.values(chat.selections).some(selection => selection.personaIds.includes(row.id)));
    return linked ? "undo.holdsYours" : null;
  }
  if (kind === "projects") for (const group of ["portfolios","libraries"]) {
    for (const owner of next[group]) {
      if (!owner.projectIds.includes(row.id)) continue;
      if (expected.groups?.some(link => link.kind === group && link.id === owner.id) &&
          (!expected.jobId || owner.importOrigin?.jobId === expected.jobId)) continue;
      if (expected.jobId && mergedIds(next,group,owner.id,expected.jobId).includes(row.id)) continue;
      return "undo.holdsYours";
    }
  }
  if ((kind === "projects" ? row.summary : row.description) !== expected.text) return "undo.changed";
  if (kind === "projects" && Object.values(next.chats).some((ids) => ids.includes(row.id))) return "undo.holdsYours";
  if (kind !== "projects" && row.projectIds.some((id) => !(expected.projectIds ?? []).includes(id))) return "undo.holdsYours";
  if (next.sources.some((source) => source.ownerKind === kind && source.ownerId === row.id)) return "undo.holdsYours";
  return null;
}

export function createImportWriter({ catalog, sources }) {
  if (!catalog || !sources) fail("MIRA_IMPORT_WRITER_INVALID");

  async function createContainer(kind, input, importOrigin) {
    const existing = catalog.findByImportOrigin(kind, importOrigin);
    if (existing) return { id: existing.id, adopted: true };
    const made = await catalog.createRecord(kind, input, importOrigin);
    return { id: made.id, adopted: false };
  }

  const findSourceByOrigin = (origin, ownerKind, ownerId) =>
    catalog.snapshot().sources.find((row) => sameSourceOrigin(row, origin, ownerKind, ownerId)) ?? null;

  return Object.freeze({
    // A project made, or found again, by its import identity. portfolioIds put
    // it inside those portfolios in the same write that makes it.
    async createProject({ name, summary = "", portfolioIds = [], importOrigin }) {
      const title = cut(name, MAX_NAME);
      if (!title) fail("MIRA_CATALOG_INVALID");
      return createContainer("projects", { name: title, summary: cut(summary, MAX_SUMMARY), portfolioIds }, importOrigin);
    },
    async createPortfolio({ name, description = "", projectIds = [], importOrigin }) {
      const title = cut(name, MAX_NAME);
      if (!title) fail("MIRA_CATALOG_INVALID");
      return createContainer("portfolios", { name: title, description: cut(description, MAX_SUMMARY), projectIds }, importOrigin);
    },
    // A restore's shared library and persona (O28), each with a new id bound to this restore.
    async createLibrary({ name, description = "", projectIds = [], importOrigin }) {
      const title = cut(name, MAX_NAME);
      if (!title) fail("MIRA_CATALOG_INVALID");
      return createContainer("libraries", { name: title, description: cut(description, MAX_SUMMARY), projectIds }, importOrigin);
    },
    async createPersona(fields, importOrigin) {
      const made = importOrigin ? await createContainer("personas", fields, importOrigin) : await catalog.createRecord("personas", fields);
      return { id: made.id, revision: 1 };
    },
    // A merge adds the backup's projects to the owner's portfolio or library and changes nothing else (M2); undo takes them out.
    async addProjects(kind, id, projectIds, jobId) {
      const state = await catalog.addProjects(kind, id, projectIds, jobId);
      return mergedIds(state, kind, id, jobId).filter(key => projectIds.includes(key));
    },
    removeProjects(kind, id, projectIds, jobId) { return catalog.removeProjects(kind, id, projectIds, jobId); },
    // A merge can skip a prior job's numbered copy, but must not adopt
    // it into this job's ledger. A matching body alone proves nothing.
    matchingDocument(ownerKind, ownerId, name, contentHash, typedMemory = null, backup) {
      return catalog.snapshot().sources.find(row => {
        if (row.ownerKind !== ownerKind || row.ownerId !== ownerId || row.contentHash !== contentHash ||
            (row.typedMemory ?? null) !== typedMemory) return false;
        if (row.name === name) return true;
        if (!backup || row.revision !== 1 || row.format !== backup.format || row.origin.kind !== "import" ||
            row.origin.app !== "mira" || row.origin.sourceId !== backup.sourceId) return false;
        if (row.origin.originalName !== undefined) return row.origin.originalName === name;
        // Earlier releases retained only the numbered filename. Accept an
        // exact, untruncated numbered form, not arbitrary same-body aliases.
        const number = Number(/ \((\d{1,4})\)(?:\.[^.]{0,19})?$/.exec(row.name)?.[1]);
        return name.length <= 150 && number >= 2 && number <= MAX_TRIES && numberedName(name, number) === row.name;
      });
    },
    findByImportOrigin(kind, importOrigin) { return catalog.findByImportOrigin(kind, importOrigin); },
    // Equal ignoring case and surrounding spaces (D17, D4). Returns the row,
    // so the caller can see whether an import made it (importOrigin).
    findByName(kind, name) {
      if (!KINDS.has(kind)) fail("MIRA_CATALOG_INVALID");
      const wanted = lower(name);
      return catalog.snapshot()[kind].find((row) => lower(nameOf(kind, row)) === wanted) ?? null;
    },
    row(kind, id) {
      if (!KINDS.has(kind)) fail("MIRA_CATALOG_INVALID");
      return catalog.snapshot()[kind].find((entry) => entry.id === id) ?? null;
    },
    findSourceByOrigin,
    // A new source under the owner. The same source item is reused; a name
    // already taken by something else is numbered, never written over.
    async publishSource({ ownerKind, ownerId, name, body, format, importOrigin, typedMemory = null, originalCreatedAt }, signal) {
      const origin = { kind: "import", app: importOrigin.app, sourceId: importOrigin.sourceId, ...(importOrigin.jobId ? { jobId: importOrigin.jobId } : {}) };
      if (importOrigin.app === "mira" && importOrigin.sourceId.startsWith("backup:source:")) origin.originalName = name;
      const existing = findSourceByOrigin(origin, ownerKind, ownerId);
      if (existing) return { record: existing, adopted: true };
      for (let number = 1; number <= MAX_TRIES; number += 1) {
        try {
          const record = await sources.publishNew({ ownerKind, ownerId, name: numberedName(name, number), body, format, origin, typedMemory }, signal, importOrigin.app === "mira" ? originalCreatedAt : undefined);
          return { record, adopted: false };
        } catch (error) {
          if (error?.code !== "MIRA_CATALOG_STALE" && error?.message !== "MIRA_CATALOG_STALE") throw error;
          // A rerun that was interrupted after this source was written but
          // before the caller heard: adopt by identity, not by name.
          const found = findSourceByOrigin(origin, ownerKind, ownerId);
          if (found) return { record: found, adopted: true };
        }
      }
      return fail("MIRA_IMPORT_NAME_EXHAUSTED");
    },
    membership(conversationId) { return [...(catalog.snapshot().chats[conversationId] ?? [])]; },
    // The importer's own placement of a chat, while it stands (O18); null once the owner has filed it.
    // Every chat the importer placed for one source chat (a straight import's, or D4's copy), with its placement.
    placementsFor(app, sourceId) { return Object.entries(catalog.snapshot().importPlacements ?? {}).filter(([, entry]) => !entry.move && entry.app === app && entry.sourceId === sourceId).map(([conversationId, entry]) => ({ conversationId, projectIds: [...entry.projectIds] })); },
    watchReplacements: (jobId, ids, previous) => catalog.watchReplacements(jobId, ids, previous),
    async reserveFiling(entry) {
      const state = await catalog.reserveFiling(entry.id, entry.app, entry.chats, Object.keys(entry.replaced ?? {}));
      return state.importUndo;
    },
    catalogRevision: () => catalog.snapshot().revision,
    withImportRevision: (revision, effect) => catalog.withImportRevision(revision, effect),
    filingClaim: () => catalog.snapshot().importUndo,
    settleFiling: (jobId, revision, removed) => catalog.settleFiling(jobId, revision, removed),
    movedBy(jobId) {
      return Object.entries(catalog.snapshot().importPlacements ?? {}).filter(([, entry]) => entry.move?.jobId === jobId)
        .map(([conversationId, entry]) => ({ conversationId, sourceId: entry.sourceId, projectIds: entry.projectIds }));
    },
    placementOf(conversationId) { const entry = catalog.snapshot().importPlacements?.[conversationId]; return entry && !entry.move ? { ...entry, projectIds: [...entry.projectIds] } : null; },
    placeImportedChat(conversationId, projectIds, origin, selections) { return catalog.placeImportedChat(conversationId, projectIds, origin, selections); },
    moveImportedChat(conversationId, projectIds, origin) { return catalog.moveImportedChat(conversationId, projectIds, origin); },
    unplaceImportedChat(conversationId, origin) { return catalog.unplaceImportedChat(conversationId, origin); },
    // Undo (O21). Each removal checks, inside the same write, that the item is still
    // exactly what the import made, and says why when it is kept.
    async removeSource({ ownerKind, ownerId, name, expected }, signal) {
      try { await sources.remove({ ownerKind, ownerId, name, expected }, signal); return { removed: true }; }
      catch (error) {
        if (error?.code === "MIRA_IMPORT_CHANGED_SINCE") return { removed: false, reason: "undo.changed" };
        if (error?.code === "MIRA_SOURCE_NOT_FOUND" || error?.code === "MIRA_CATALOG_NOT_FOUND") return { removed: true, gone: true };
        throw error;
      }
    },
    async removeContainer(kind, id, expected) {
      if (!KINDS.has(kind)) fail("MIRA_CATALOG_INVALID");
      if (!catalog.snapshot()[kind].some((row) => row.id === id)) return { removed: true, gone: true };
      let reason = null;
      await catalog.removeIf(kind, id, (next, row) => { reason = keepReason(next, kind, row, expected); return reason === null; });
      return catalog.snapshot()[kind].some((row) => row.id === id) ? { removed: false, reason } : { removed: true };
    },
  });
}
