const stale = () => { throw Object.assign(new Error("MIRA_PROJECT_SCOPE_STALE"), {code:"MIRA_PROJECT_SCOPE_STALE",status:409}); };
const freeze = value => {
  if (value && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
};
const ownerKey = (kind, id) => JSON.stringify([kind, id]);
const OWNER_TYPE = {projects:"project",libraries:"group",portfolios:"portfolio"};
const TYPED_MEMORY = new Set(["instruction","decision","assumption"]);
const membership = (state, projectId, conversationId) => projectId === "general" || state.chats[conversationId]?.includes(projectId) === true;
function scopeOwners(state, projectId) {
  const project = state.projects.find(row => row.id === projectId);
  if (!project) stale();
  const owners = new Map([[ownerKey("projects", projectId), project]]);
  for (const kind of ["libraries", "portfolios"]) {
    for (const row of state[kind]) if (row.projectIds.includes(projectId)) owners.set(ownerKey(kind, row.id), row);
  }
  return owners;
}

const sourceKeys = ["id","ownerKind","ownerId","name","revision","contentHash","contentRef","format","bytes"];
const assignedTo = (state, projectId, conversationId, id) => state.personaChats[conversationId]?.selections?.[projectId]?.personaIds?.includes(id) === true;

// Per-admitted-persona private views over one synchronously captured state. A view is
// the ordinary base plus only that persona's own files; no roster union, no standing text.
// Ids that are not assigned persona rows are left out, so visibilityFor rejects them.
export function capturePersonaViews({initial,readCurrent,base,projectId,conversationId,personaIds}) {
  if (typeof readCurrent !== "function" || !Array.isArray(personaIds)) stale();
  const views = new Map();
  for (const id of personaIds) {
    const persona = initial.personas.find(row => row.id === id);
    if (!persona || !assignedTo(initial, projectId, conversationId, id)) continue;
    const captured = initial.sources.filter(row => row.ownerKind === "personas" && row.ownerId === id)
      .map(row => Object.fromEntries(sourceKeys.map(key => [key,row[key]])));
    const rows = freeze(captured.map(row => ({id:row.id,path:`personas/${row.ownerId}/${row.name}`,
      origin:{id:row.ownerId,type:"personas",name:persona.title},locator:row.name,revision:row.revision})));
    const ids = new Set([...base.sources.map(row => row.id), ...captured.map(row => row.id)]);
    const personaRevision = persona.revision;
    const assertCurrent = () => {
      base.assertCurrent();
      const current = readCurrent(), row = current.personas.find(candidate => candidate.id === id);
      if (!row || row.revision !== personaRevision || !assignedTo(current, projectId, conversationId, id)) stale();
      const currentSources = new Map(current.sources.map(source => [source.id,source]));
      for (const previous of captured) {
        const source = currentSources.get(previous.id);
        if (!source || sourceKeys.some(key => source[key] !== previous[key])) stale();
      }
    };
    views.set(id, Object.freeze({...base, sources:Object.freeze([...base.sources, ...rows]), assertCurrent,
      assertSource(sourceId) { assertCurrent(); if (!ids.has(sourceId)) stale(); }}));
  }
  return Object.freeze({
    visibilityFor(id) {
      if (id === null) return base;
      const view = typeof id === "string" ? views.get(id) : undefined;
      if (!view) stale();
      return view;
    },
    assertCurrent() { for (const view of views.values()) view.assertCurrent(); },
  });
}

// Pure projection over the catalog owner's validated snapshots. No storage or IO.
export function captureProjectVisibility({initial,readCurrent,projectId,conversationId}) {
  if (typeof readCurrent !== "function" || typeof projectId !== "string" || typeof conversationId !== "string" || !conversationId) stale();
  const owners = scopeOwners(initial, projectId);
  if (!membership(initial, projectId, conversationId)) stale();
  const project = owners.get(ownerKey("projects", projectId));
  const captured = initial.sources.filter(row => owners.has(ownerKey(row.ownerKind, row.ownerId))).map(row => ({
    id:row.id,ownerKind:row.ownerKind,ownerId:row.ownerId,name:row.name,revision:row.revision,
    contentHash:row.contentHash,contentRef:row.contentRef,format:row.format,bytes:row.bytes,
  }));
  const capturedOwners = [...owners.keys()];
  const sourceIds = new Set(captured.map(row => row.id));
  const sharedScopes = [];
  for (const kind of ["libraries", "portfolios"]) for (const row of initial[kind]) {
    if (owners.has(ownerKey(kind,row.id))) sharedScopes.push({id:row.id,type:kind,name:row.name,revision:row.revision});
  }
  const sourceRevision = initial.revision;
  const projectFacts = freeze({id:project.id,name:project.name,revision:project.revision,sharedScopes});
  const sources = freeze(captured.map(row => ({id:row.id,path:`${row.ownerKind}/${row.ownerId}/${row.name}`,
    origin:{id:row.ownerId,type:row.ownerKind,name:owners.get(ownerKey(row.ownerKind,row.ownerId)).name},
    locator:row.name,revision:row.revision})));
  const standing = freeze([...owners].flatMap(([key, owner]) => {
    const kind = JSON.parse(key)[0], text = kind === "projects" ? owner.summary : owner.description;
    return typeof text === "string" && text.trim() !== ""
      ? [{kind:kind === "projects" ? "project-description" : "scope-description",ownerType:OWNER_TYPE[kind],ownerName:owner.name,text}] : [];
  }).concat(initial.sources.filter(row => owners.has(ownerKey(row.ownerKind, row.ownerId)) && TYPED_MEMORY.has(row.typedMemory)).map(row => ({
    kind:row.typedMemory,id:row.id,revision:row.revision,contentHash:row.contentHash,format:row.format,bytes:row.bytes,createdAt:row.createdAt,
    ownerType:OWNER_TYPE[row.ownerKind],ownerName:owners.get(ownerKey(row.ownerKind, row.ownerId)).name,name:row.name,
  }))));
  function assertCurrent() {
    const current = readCurrent(), currentOwners = scopeOwners(current,projectId);
    if (!membership(current,projectId,conversationId) || capturedOwners.some(key => !currentOwners.has(key))) stale();
    const currentSources = new Map(current.sources.map(row => [row.id,row]));
    for (const previous of captured) {
      const row = currentSources.get(previous.id);
      if (!row || Object.keys(previous).some(key => row[key] !== previous[key])) stale();
    }
  }
  return Object.freeze({projectId,conversationId,sourceRevision,project:projectFacts,sources,standing,assertCurrent,
    canSearchThread(id) {
      const scopeOf = state => {
        const own = state.chats[conversationId] ?? [];
        if (projectId !== "general") return own.includes(projectId) ? projectId : null;
        return own.length === 0 ? "general" : own.length === 1 ? own[0] : null;
      };
      const current = readCurrent();
      const scope = scopeOf(initial);
      if (!scope || scope !== scopeOf(current) || id === conversationId) return false;
      const allowed = state => {
        const target = state.chats[id] ?? [];
        return scope === "general" ? !target.length : target.includes(scope);
      };
      return allowed(initial) && allowed(current);
    },
    assertSource(id) { assertCurrent(); if (!sourceIds.has(id)) stale(); },
  });
}
