import { reportPassages } from "./report-builder.js";
import { entityItem } from "./annotation-hosts.js";
import { readAnnotationStatus } from "./annotation-store.js";
import { readSource } from "./reader-documents.js";
import { addNoteItems } from "./project-review-data.js";

const OWNER = {portfolios:"portfolio", libraries:"library", personas:"persona"};
export const ownerKind = kind => OWNER[kind];
export const storageScope = (kind,id) => kind+"."+id;

// Scoped review items for a saved object. Persona scope is exactly the threads where its own id
// is attached to a stored contribution; portfolios and libraries never read chat content.
export function workspaceReviewData({api, readThreadSnapshot, allThreadRecords, threadProjectIds, findProject,
  resolveThreadProject, currentProject, passagesFor = reportPassages, readStatus = readAnnotationStatus, read = readSource}) {
  function openProjectFor(threadId) {
    const members = threadProjectIds(threadId).filter(id => id && id !== "general");
    const live = resolveThreadProject?.(threadId);
    if (live && live !== "general" && (members.includes(live) || findProject?.(live))) return live;
    const now = currentProject?.();
    const current = now?.id ?? now;
    if (current && members.includes(current)) return current;
    return members[0] || "general";
  }

  async function participation(record,signal) {
    const snapshot = await readThreadSnapshot();
    signal.throwIfAborted();
    const records = allThreadRecords(snapshot.records);
    const own = passagesFor(snapshot,records).filter(p => p.personaId === record.id);
    const byId = new Map(records.map(r => [r.id,r]));
    const present = own.filter(p => byId.has(p.threadId));
    const ids = new Set(present.map(p => p.threadId));
    return {threads:records.filter(r => ids.has(r.id)), passages:present, byId};
  }

  async function reviewItems(kind,record,signal,section) {
    const url = "/_runtime/"+kind+"/"+encodeURIComponent(record.id)+"/sources";
    const [own,listing] = await Promise.all([kind === "personas" ? participation(record,signal) : null,api(url,{signal})]);
    signal.throwIfAborted();
    const items = [entityItem(OWNER[kind],record)];
    if (own) {
      items.push(...own.threads.map(thread => ({...entityItem("thread",thread),record:thread})),
        ...own.passages.map(p => ({...p,record:own.byId.get(p.threadId)})));
    } else {
      for (const id of record.projectIds || []) {
        const project = findProject?.(id);
        if (project) items.push({...entityItem("project",project),record:project});
      }
    }
    for (const source of listing.sources || []) {
      const item = entityItem("source",{id:source.path,name:source.name});
      items.push({...item,url,source,loadText:async request => (await read(api,url,source,request)).text});
    }
    for (const item of items) { item.ownerKind = kind; item.ownerId = record.id; }
    if (section === "tags") await addNoteItems(items,signal,readStatus);
    return items;
  }
  return {reviewItems,participation,openProjectFor};
}
