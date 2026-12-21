import { readCheckedFile } from "../../lib/checked-read.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { applySetup, exportSetup } from "./area-setup.mjs";
import { captureProjectVisibility, capturePersonaViews } from "./visibility.mjs";
import { changeMembership, validPersonaOrigin, protectFiling, watchReplacements, reserveFiling, settleFiling, findByImportOrigin, clearPlacements, chatsHolding, placeImportedChat, moveImportedChat, unplaceImportedChat } from "./catalog-import.mjs";
import { KINDS, ID, fail, plain, frozen, copy, revision, title, trimmed, applyPersonaBinding, same, ids, closed, validSource, initial, rosters, validateState } from "./catalog-validation.mjs";
import { assertPersonaBundle, personaImportFields } from "./persona-import.mjs";

export function createCatalog({ root, now = () => new Date(), onInvalidate = () => {} }) {
  if (typeof root !== "string" || !root || typeof now !== "function" || typeof onInvalidate !== "function") fail("MIRA_CATALOG_INVALID");
  const path = join(root, "catalog.json"); let state, retired = false, retiring = false, uncertain = false, invalidationDebt = null, tail = Promise.resolve();
  const live = () => { if (retired || retiring) fail("MIRA_CATALOG_RETIRED"); if (uncertain) fail("MIRA_CATALOG_COMMIT_UNCERTAIN"); if (!state) fail("MIRA_CATALOG_UNINITIALIZED"); };
  const queue = (run) => {
    const result = tail.then(run, run); tail = result.catch(() => {}); return result;
  };
  const find = (current, kind, id) => current[kind].find((row) => row.id === id);
  // The ID carried by browser actions is the incarnation, not a reusable
  // name. Mint it here for every creation, including restores and setup files.
  function createRow(next, kind, input) {
    const made = {};
    const result = (() => {
      if (!KINDS.has(kind) || !plain(input)) fail("MIRA_CATALOG_INVALID"); const at = now().toISOString();
      if (kind === "projects") {
        const name = title(input.name);
        const row = { id: randomUUID(), name, summary: trimmed(input.summary ?? "", 0, 1000), system: false, revision: 1, createdAt: at, updatedAt: at };
        // DP14: validate all chosen portfolio/library IDs and the unique
        // bounded browser thread IDs before mutation, then insert the project
        // and add its ID to each selected collection and chat membership in
        // this one clone commit.
        const portfolioIds = input.portfolioIds ?? [], libraryIds = input.libraryIds ?? [], threadIds = input.threadIds ?? [];
        if (!ids(portfolioIds) || !ids(libraryIds) || !Array.isArray(threadIds) || new Set(threadIds).size !== threadIds.length ||
            threadIds.some((id) => typeof id !== "string" || !id || Buffer.byteLength(id, "utf8") > 512)) fail("MIRA_CATALOG_INVALID");
        for (const id of portfolioIds) if (!find(next, "portfolios", id)) fail("MIRA_CATALOG_INVALID");
        for (const id of libraryIds) if (!find(next, "libraries", id)) fail("MIRA_CATALOG_INVALID");
        for (const id of portfolioIds) find(next, "portfolios", id).projectIds.push(row.id);
        for (const id of libraryIds) find(next, "libraries", id).projectIds.push(row.id);
        for (const id of threadIds) next.chats[id] = [...(next.chats[id] ?? []), row.id];
        clearPlacements(next, threadIds);
        next.projects.push(row); made.row = row;
        return { revision: next.revision + 1, projectIds: [row.id, ...portfolioIds, ...libraryIds, ...threadIds], sourceIds: [], personaIds: [] };
      }
      if (kind === "personas") { const row = personaRecord(input); next.personas.push(row); made.row = row; return { revision: next.revision + 1, projectIds: [], sourceIds: [], personaIds: [row.id] }; }
      const name = title(input.name); const projectIds = input.projectIds ?? [];
      if (!ids(projectIds) || projectIds.some((id) => !find(next, "projects", id))) fail("MIRA_CATALOG_INVALID");
      const row = { id: randomUUID(), name, description: trimmed(input.description ?? "", 0, 1000), projectIds, revision: 1, createdAt: at, updatedAt: at }; next[kind].push(row); made.row = row;
      return { revision: next.revision + 1, projectIds, sourceIds: [], personaIds: [] };
        })();
    return { row: made.row, change: result };
  }
  function removeRow(next, kind, id) {
    if (!KINDS.has(kind) || !ID.test(id) || (kind === "projects" && id === "general")) fail("MIRA_CATALOG_INVALID");
    const row = find(next, kind, id); if (!row) fail("MIRA_CATALOG_NOT_FOUND");
    if (kind === "projects") clearPlacements(next, chatsHolding(next, id));
    next[kind].splice(next[kind].indexOf(row), 1);
    const sourceIds = next.sources.filter((source) => source.ownerKind === kind && source.ownerId === id).map((source) => source.id);
    next.sources = next.sources.filter((source) => !sourceIds.includes(source.id));
    if (kind === "projects") {
      for (const group of [...next.libraries, ...next.portfolios]) group.projectIds = group.projectIds.filter((project) => project !== id);
      for (const projects of Object.values(next.chats)) {
        const index = projects.indexOf(id);
        if (index >= 0) projects.splice(index, 1);
      }
      for (const [, value] of rosters(next)) delete value.selections[id];
    }
    if (kind === "personas") for (const [, value] of rosters(next)) for (const selection of Object.values(value.selections)) {
      const index = selection.personaIds.indexOf(id);
      if (index >= 0) selection.personaIds.splice(index, 1);
    }
    return { revision: next.revision + 1, projectIds: kind === "projects" ? [id] : [], sourceIds, personaIds: kind === "personas" ? [id] : [] };
  }
  // Opaque mira-source tokens must name current rows of the scoped owner. Unless
  // scoped, every row of every owner sharing a selected content hash is included.
  function pickSources(current, ownerKind, ownerId, tokens, scoped) {
    if (!KINDS.has(ownerKind) || !Array.isArray(tokens) || !tokens.length || tokens.length > 200 || new Set(tokens).size !== tokens.length) fail("MIRA_CATALOG_INVALID");
    const own = current.sources.filter((row) => row.ownerKind === ownerKind && row.ownerId === ownerId);
    const picked = tokens.map((token) => own.find((row) => token === `mira-source:${row.id}:${row.revision}`) ?? fail("MIRA_CATALOG_STALE"));
    if (scoped) return picked;
    const hashes = new Set(picked.map((row) => row.contentHash));
    return current.sources.filter((row) => hashes.has(row.contentHash));
  }
  const OWNER_TYPE = { projects: "Project", libraries: "Library", portfolios: "Portfolio", personas: "Persona" };
  const locationOf = (current, row) => {
    const owner = find(current, row.ownerKind, row.ownerId);
    return `${OWNER_TYPE[row.ownerKind]} ${owner ? (owner.name ?? owner.title) : row.ownerId} / ${row.name}`;
  };
  function personaRecord(input) {
    const name = title(input.title);
    const at = now().toISOString();
    return applyPersonaBinding({ id: randomUUID(), title: name,
      instructions: trimmed(input.instructions, 1, 20000), revision: 1, createdAt: at, updatedAt: at }, input);
  }
  // One preview revision follows only this import's own catalogue writes.
  // Other callers still use the normal queue, even while an owner awaits I/O.
  const imports = new AsyncLocalStorage();
  function checkImport() {
    const scope = imports.getStore();
    if (scope?.active && scope.revision !== state.revision) fail("MIRA_CHAT_IMPORT_STALE");
    return scope;
  }
  async function write(next, invalidation) {
    // Never replace the last readable catalog with an invalid candidate.
    const validated = validateState(next);
    const bytes = `${JSON.stringify(validated)}\n`;
    try { await atomicReplaceFile(path, bytes); } catch (error) {
      if (error.atomicFileEffects?.renamed) uncertain = true;
      throw error;
    }
    state = validated;
    const scope = imports.getStore();
    if (scope?.active) scope.revision = state.revision;
    if (process.env.MIRA_DEBUG_CATWRITES) console.log("CATWRITE rev=" + state.revision + " kinds=" + JSON.stringify(Object.keys(invalidation || {})) + " " + new Error().stack.split("\n").slice(1, 5).map((s) => s.trim().slice(0, 110)).join(" | "));
    try { await onInvalidate(frozen(copy(invalidation))); }
    catch (error) {
      // A callback failure after durable publication cannot roll the state
      // back: retain the first invalidation debt so quiescence reports it
      // instead of letting later admissions continue past a failed
      // revocation.
      error.code ??= "MIRA_CATALOG_INVALIDATION_FAILED";
      invalidationDebt ??= error;
      throw error;
    }
    return state;
  }
  function choosePersonas(next, conversationId, projectId, personaIds, imported) {
    if (typeof conversationId !== "string" || !conversationId || Buffer.byteLength(conversationId, "utf8") > 512 ||
        (!next.chats[conversationId] && projectId !== "general") || !find(next, "projects", projectId) ||
        !ids(personaIds) || personaIds.some((id) => !find(next, "personas", id))) fail("MIRA_CATALOG_INVALID");
    if (!imported) clearPlacements(next, [conversationId]);
    next.chats[conversationId] ??= [];
    const value = next.personaChats[conversationId] ?? { selections: {} };
    const previous = value.selections?.[projectId]?.personaIds ?? [];
    value.selections[projectId] = { personaIds: [...personaIds] };
    next.personaChats[conversationId] = value;
    return { revision: next.revision + 1, projectIds: [projectId], sourceIds: [], personaIds: [...new Set([...previous, ...personaIds])] };
  }
  function mutate(operation) {
    // Reserve ordinary mutation admission synchronously before enqueue: a
    // call admitted before retirement belongs to the serialization tail and
    // runs to completion; only calls made after retirement begins are new
    // rejected admissions.
    live();
    return queue(async () => {
      if (uncertain) fail("MIRA_CATALOG_COMMIT_UNCERTAIN");
      if (!state) fail("MIRA_CATALOG_UNINITIALIZED");
      checkImport();
      const next = copy(state);
      const changed = operation(next);
      if (changed === null) return state;
      protectFiling(state, next);
      next.revision += 1;
      return write(next, changed);
    });
  }
  return frozen({
    async initialize() {
      if (retired) fail("MIRA_CATALOG_RETIRED"); if (state) return state;
      await mkdir(root, { recursive: true, mode: 0o700 });
      try { const stat = await lstat(path); if (!stat.isFile() || stat.isSymbolicLink()) fail("MIRA_CATALOG_INVALID"); state = validateState(JSON.parse(await readCheckedFile(path, stat, "utf8"))); }
      catch (error) { if (error?.code !== "ENOENT") { if (error.message === "MIRA_CATALOG_INVALID") throw error; fail("MIRA_CATALOG_INVALID"); } state = validateState(initial(now)); await atomicReplaceFile(path, `${JSON.stringify(state)}\n`); }
      return state;
    },
    snapshot() { live(); checkImport(); return frozen(copy(state)); },
    withImportRevision(revision, effect) {
      const scope = { revision, active:true };
      return imports.run(scope, async () => {
        try { checkImport(); const result = await effect(); checkImport(); return result; }
        finally { scope.active = false; }
      });
    },
    capture() {
      live(); const captured = state;
      return frozen({ revision: captured.revision, snapshot: frozen(copy(captured)), assertCurrent() {
        live(); if (state.revision !== captured.revision) fail("MIRA_PROJECT_SCOPE_STALE");
      } });
    },
    captureVisibility({ projectId, conversationId }) {
      live(); return captureProjectVisibility({ initial: state, readCurrent: () => { live(); return state; }, projectId, conversationId });
    },
    capturePersonaViews({ projectId, conversationId, personaIds, base }) {
      live(); return capturePersonaViews({ initial: state, readCurrent: () => { live(); return state; }, base, projectId, conversationId, personaIds });
    },
    exportSetup(kind, id) { live(); return exportSetup(state, kind, id); },
    async importSetup(kind, file, availableThreads) {
      const result = {connected:0, missing:[]};
      await mutate(next => applySetup(next, kind, file, availableThreads, result, now().toISOString(), randomUUID));
      return result;
    },
    async importPersonas(bundle, localTargets = []) {
      assertPersonaBundle(bundle);
      const added = [], skipped = new Set();
      const result = await mutate(next => {
        const existing = new Set(next.personas.map(row => row.title.toLowerCase()));
        for (const input of bundle.personas) {
          const fields = personaImportFields(input, bundle.version, localTargets);
          let row;
          try { row = personaRecord(fields); }
          catch (error) { if (error.code === "MIRA_CATALOG_INVALID") fail("MIRA_PERSONA_FILE_INVALID"); throw error; }
          if (existing.has(row.title.toLowerCase())) { skipped.add(row.title); continue; }
          next.personas.push(row);
          added.push(row.id);
        }
        return added.length ? {revision:next.revision + 1, projectIds:[], sourceIds:[], personaIds:added} : null;
      });
      return { personas:result.personas, added, skipped:[...skipped] };
    },
    create(kind, input) { return mutate((next) => createRow(next, kind, input).change); },
    // An import's project, portfolio or library, or a restored persona (O28): created
    // as create() makes it, with the import identity stored on the record in the same
    // durable write. Only a backup restore can attach an origin to a persona.
    async createRecord(kind, input, importOrigin) {
      if (!["projects", "portfolios", "libraries", "personas"].includes(kind) || (kind === "personas" && importOrigin !== undefined && !validPersonaOrigin(importOrigin))) fail("MIRA_CATALOG_INVALID");
      let id;
      const state = await mutate((next) => { const made = createRow(next, kind, input); if (importOrigin !== undefined) made.row.importOrigin = structuredClone(importOrigin); id = made.row.id; return made.change; });
      return { id, state };
    },
    findByImportOrigin(kind, importOrigin) { live(); return findByImportOrigin(state, kind, importOrigin); },
    watchReplacements(jobId, ids, previous) { return mutate(next => watchReplacements(next, jobId, ids, previous)); },
    reserveFiling(jobId, app, chats, replacements) { return mutate((next) => reserveFiling(next, jobId, app, chats, replacements)); },
    settleFiling(jobId, revision, removed) { return mutate((next) => settleFiling(next, jobId, revision, removed)); },
    placeImportedChat(conversationId, projectIds, origin, selections = {}) {
      return mutate(next => {
        const change = placeImportedChat(next, conversationId, projectIds, origin);
        if (!change) return null;
        // The owner's General roster may coexist with an imported project
        // roster, or be replaced by an incoming General selection.
        if (next.personaChats[conversationId])
          next.importPlacements[conversationId].priorPersonas = copy(next.personaChats[conversationId]);
        for (const [projectId, ids] of Object.entries(selections)) {
          const result = choosePersonas(next, conversationId, projectId, ids, true);
          change.personaIds.push(...result.personaIds);
        }
        return change;
      });
    },
    moveImportedChat(conversationId, projectIds, origin) { return mutate((next) => moveImportedChat(next, conversationId, projectIds, origin)); },
    unplaceImportedChat(conversationId, origin) { return mutate((next) => unplaceImportedChat(next, conversationId, origin)); },
    // Undo removes a record only if check(next, row) still holds inside the same write.
    removeIf(kind, id, check) { return mutate((next) => { const row = find(next, kind, id); if (!row || !check(next, row)) return null; return removeRow(next, kind, id); }); },
    update(kind, id, input) { return mutate((next) => {
      // General is the retained system project: user CRUD cannot rename or
      // delete it (remove already carries this guard).
      if (!KINDS.has(kind) || !ID.test(id) || (kind === "projects" && id === "general") || !plain(input) || !Object.keys(input).length) fail("MIRA_CATALOG_INVALID"); const row = find(next, kind, id); if (!row) fail("MIRA_CATALOG_NOT_FOUND");
      const at = now().toISOString(); let replacement;
      if (kind === "projects") replacement = { ...row, ...(Object.hasOwn(input, "name") ? { name: title(input.name) } : {}), ...(Object.hasOwn(input, "summary") ? { summary: trimmed(input.summary, 0, 1000) } : {}) };
      else if (kind === "personas") replacement = { ...row, ...(Object.hasOwn(input, "title") ? { title: title(input.title) } : {}), ...(Object.hasOwn(input, "instructions") ? { instructions: trimmed(input.instructions, 1, 20000) } : {}) };
      else { const projectIds = Object.hasOwn(input, "projectIds") ? input.projectIds : row.projectIds; if (!ids(projectIds) || projectIds.some((project) => !find(next, "projects", project))) fail("MIRA_CATALOG_INVALID"); replacement = { ...row, ...(Object.hasOwn(input, "name") ? { name: title(input.name) } : {}), ...(Object.hasOwn(input, "description") ? { description: trimmed(input.description, 0, 1000) } : {}), projectIds }; }
      if (kind === "personas") applyPersonaBinding(replacement, input);
      if (same(row, replacement)) {
        if (kind === "personas" && Object.keys(input).every(key => ["title", "instructions", "discussionPrompt", "modelBinding", "colour"].includes(key))) return null;
        fail("MIRA_CATALOG_INVALID");
      }
      replacement.revision += 1; replacement.updatedAt = at; next[kind][next[kind].indexOf(row)] = replacement;
      // The invalidation carries the actual diff: the union of the previous
      // and the replacement memberships, so detached projects are reported.
      return { revision: next.revision + 1, projectIds: kind === "projects" ? [id] : kind === "personas" ? [] : [...new Set([...row.projectIds, ...replacement.projectIds])], sourceIds: [], personaIds: kind === "personas" ? [id] : [] };
    }); },
    remove(kind, id) { return mutate((next) => removeRow(next, kind, id)); },
    // A restore's merge into a portfolio or library (O28, M2), and its undo: projects added or taken out in one write.
    addProjects(kind, id, projectIds, jobId) { return mutate(next => changeMembership(next, kind, id, projectIds, jobId, false, now)); },
    removeProjects(kind, id, projectIds, jobId) { return mutate(next => changeMembership(next, kind, id, projectIds, jobId, true, now)); },
    setChatProjects(conversationId, projectIds) { return mutate((next) => { if (typeof conversationId !== "string" || !conversationId || !ids(projectIds) || projectIds.some((id) => id === "general" || !find(next, "projects", id))) fail("MIRA_CATALOG_INVALID"); const previous = next.chats[conversationId] ?? []; next.chats[conversationId] = [...projectIds]; clearPlacements(next, [conversationId]); return { revision: next.revision + 1, projectIds: [...new Set([...previous, ...projectIds])], sourceIds: [], personaIds: [] }; }); },
    setChatPersonas(conversationId, projectId, personaIds) { return mutate(next => choosePersonas(next, conversationId, projectId, personaIds, false)); },
    commitSource(expected, record, ownerCreatedAt) { return mutate((next) => {
      if (!validSource(record)) fail("MIRA_CATALOG_INVALID");
      // Keep the staged creation precondition, including for legacy rows.
      const owner = find(next, record.ownerKind, record.ownerId);
      if (!owner) fail("MIRA_CATALOG_NOT_FOUND");
      if (ownerCreatedAt !== undefined && owner.createdAt !== ownerCreatedAt) fail("MIRA_CATALOG_STALE");
      // A shared export may have lost its destination while bytes were staged.
      if (record.ownerKind === "portfolios" && record.origin.kind === "export" &&
          (record.origin.portfolioId !== owner.id || !owner.projectIds.includes(record.origin.projectId))) fail("MIRA_CATALOG_STALE");
      const existing = next.sources.find((source) => source.ownerKind === record.ownerKind && source.ownerId === record.ownerId && source.name === record.name); if ((expected === null && existing) || (expected && (!existing || existing.id !== expected.id || existing.revision !== expected.revision || existing.contentHash !== expected.contentHash))) fail("MIRA_CATALOG_STALE"); if (existing) next.sources[next.sources.indexOf(existing)] = copy(record); else next.sources.push(copy(record)); return { revision: next.revision + 1, projectIds: record.ownerKind === "projects" ? [record.ownerId] : [], sourceIds: [record.id], personaIds: record.ownerKind === "personas" ? [record.ownerId] : [] }; }); },
    removeSource(ownerKind, ownerId, name, expected) { return mutate((next) => { const row = next.sources.find((source) => source.ownerKind === ownerKind && source.ownerId === ownerId && source.name === name); if (!row) fail("MIRA_CATALOG_NOT_FOUND"); if (expected !== undefined && (row.id !== expected.id || row.revision !== expected.revision || row.contentHash !== expected.contentHash)) fail("MIRA_IMPORT_CHANGED_SINCE"); next.sources.splice(next.sources.indexOf(row), 1); return { revision: next.revision + 1, projectIds: ownerKind === "projects" ? [ownerId] : [], sourceIds: [row.id], personaIds: ownerKind === "personas" ? [ownerId] : [] }; }); },
    previewSources(ownerKind, ownerId, tokens) {
      live(); checkImport();
      return frozen({ revision: state.revision, locations: pickSources(state, ownerKind, ownerId, tokens, false).map((row) => locationOf(state, row)) });
    },
    // One write: the exact revision (when given) and the selection are rechecked
    // against the very state being replaced.
    async removeSources(ownerKind, ownerId, tokens, { revision, scoped }) {
      let removed;
      await mutate((next) => {
        if (revision !== undefined && next.revision !== revision) fail("MIRA_CATALOG_STALE");
        removed = pickSources(next, ownerKind, ownerId, tokens, scoped);
        const gone = new Set(removed.map((row) => row.id));
        next.sources = next.sources.filter((row) => !gone.has(row.id));
        const owners = (kind) => [...new Set(removed.filter((row) => row.ownerKind === kind).map((row) => row.ownerId))];
        return { revision: next.revision + 1, projectIds: owners("projects"), sourceIds: [...gone], personaIds: owners("personas") };
      });
      return frozen(copy(removed));
    },
    withCurrentSources(identities, publish) {
      // Admission is reserved synchronously, like mutations: an admitted
      // publication window runs to completion even if retirement begins
      // while it waits behind the tail.
      live();
      return queue(async () => {
        if (uncertain) fail("MIRA_CATALOG_COMMIT_UNCERTAIN");
        if (!state) fail("MIRA_CATALOG_UNINITIALIZED");
        if (!Array.isArray(identities) || typeof publish !== "function" || identities.some((identity) => !closed(identity, ["id", "revision", "contentHash"]) || typeof identity.id !== "string" || !revision(identity.revision) || !/^[0-9a-f]{64}$/.test(identity.contentHash))) fail("MIRA_CATALOG_INVALID");
        for (const identity of identities) {
          const source = state.sources.find((row) => row.id === identity.id);
          if (!source || source.revision !== identity.revision || source.contentHash !== identity.contentHash) fail("MIRA_PROJECT_SCOPE_STALE");
        }
        return publish();
      });
    },
    beginRetire() { retiring = true; },
    async quiesce() {
      // Join the admitted mutation tail, then report a retained
      // post-commit invalidation debt if one latched.
      await tail; if (invalidationDebt) throw invalidationDebt;
    },
    async dispose() { retiring = true; await tail; retired = true; },
  });
}
