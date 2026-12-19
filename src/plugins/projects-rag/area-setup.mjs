// A setup is a record and references. It carries no source bytes or messages.
const groups = ["libraries", "portfolios"];
const kinds = ["projects", ...groups];
const validId = id => typeof id === "string" && /^[a-z0-9-]{1,80}$/.test(id) && !(id in Object.prototype) && id !== "general";
const text = (s, max) => typeof s === "string" && s.length <= max;
const stamp = s => text(s, 40) && Number.isFinite(Date.parse(s));
const fail = code => { throw Object.assign(new Error(code), {code}); };
const check = condition => { if (!condition) fail("MIRA_SETUP_INVALID"); };
// The portable setup ID links files across imports; it must never restore
// authority to an outstanding action against a deleted local record.
const app = "mira-area-setup";
const setupId = row => row.importOrigin?.app === app ? row.importOrigin.sourceId : row.id;
const ref = (kind, row) => ({kind, id:setupId(row), name:row.name, createdAt:row.createdAt});

export function exportSetup(state, kind, id) {
  const row = state[kind].find(item => item.id === id && !item.system);
  if (!row) fail("MIRA_PROJECTS_NOT_FOUND");
  const links = [];
  if (kind === "projects") {
    for (const group of groups)
      for (const item of state[group].filter(record => record.projectIds.includes(id))) links.push(ref(group, item));
    for (const [chat, projects] of Object.entries(state.chats))
      if (projects.includes(id)) links.push({kind:"threads", id:chat, name:chat});
  } else {
    for (const item of state.projects.filter(project => row.projectIds.includes(project.id) && !project.system)) links.push(ref("projects",item));
  }
  return {format:"mira-area-setup", version:1, ...ref(kind,row), description:row.summary ?? row.description, links};
}

export function applySetup(state, kind, file, availableThreads, result, now, newId) {
  check(file && file.kind === kind && kinds.includes(kind) && file.format === "mira-area-setup" && file.version === 1);
  check(validId(file.id) && text(file.name,80) && file.name.trim() && text(file.description,1000) && stamp(file.createdAt));
  check(Array.isArray(file.links) && Array.isArray(availableThreads));
  const threads = new Set(availableThreads);
  const allowed = kind === "projects" ? [...groups,"threads"] : ["projects"];
  const taken = [...kinds,"personas"].flatMap(k => state[k]).find(item => item.id === file.id || setupId(item) === file.id);
  let row = state[kind].find(item => setupId(item) === file.id);
  if (taken && (taken !== row || row.createdAt !== file.createdAt)) fail("MIRA_SETUP_CONFLICT");
  const changed = new Set();
  if (!row) {
    row = {id:newId(), importOrigin:{app, sourceId:file.id}, name:file.name, revision:1, createdAt:file.createdAt, updatedAt:now};
    Object.assign(row, kind === "projects" ? {summary:file.description, system:false} : {description:file.description,projectIds:[]});
    state[kind].push(row);
    changed.add(row.id);
  }
  const seen = new Set();
  for (const link of file.links) {
    check(link && allowed.includes(link.kind) && text(link.name,1024) && typeof link.id === "string");
    const key = link.kind + "/" + link.id;
    check(!seen.has(key)); seen.add(key);
    let members, projectId, memberOwner, linkedId = link.id;
    if (link.kind === "threads") {
      check(link.id && Buffer.byteLength(link.id) <= 512 && !(link.id in Object.prototype));
      if (!threads.has(link.id)) { result.missing.push(link.name); continue; }
      members = state.chats[link.id] ??= [];
      projectId = row.id;
    } else {
      check(validId(link.id) && stamp(link.createdAt));
      const other = state[link.kind].find(item => setupId(item) === link.id && item.createdAt === link.createdAt);
      if (!other) { result.missing.push(link.name); continue; }
      linkedId = other.id;
      memberOwner = kind === "projects" ? other : row;
      members = memberOwner.projectIds;
      projectId = kind === "projects" ? row.id : other.id;
    }
    result.connected++;
    if (!members.includes(projectId)) {
      members.push(projectId);
      if (memberOwner && memberOwner !== row) { memberOwner.revision++; memberOwner.updatedAt = now; }
      changed.add(linkedId); changed.add(row.id);
    }
  }
  if (taken && changed.size) { row.revision++; row.updatedAt = now; }
  return changed.size ? {revision:state.revision+1, projectIds:[...changed], sourceIds:[], personaIds:[]} : null;
}
