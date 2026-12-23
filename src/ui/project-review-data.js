import { reportPassages } from "./report-builder.js";
import { entityItem } from "./annotation-hosts.js";
import { noteItem } from "./annotation-controls.js";
import { readAnnotationStatus } from "./annotation-store.js";
import { openReaderThread, openReaderSource } from "./reader-pane.js";
import { readSource, viewSource } from "./reader-documents.js";

export async function addNoteItems(items,signal,readStatus = readAnnotationStatus) {
  const notes=[];
  for (const item of items) {
    signal.throwIfAborted();
    const data=await readStatus(item);
    if (!data.stale && data.note.trim()) notes.push(noteItem(item,data.note));
  }
  items.push(...notes);
}

export function projectReviewData({api, readThreadSnapshot, allThreadRecords,threadProjectIds,
  openConversation, currentProject, shareReader, selectSection, projectDialog}) {
  function onBuildReport(passages,record,{projectId,title,share,signal}) {
    const project=currentProject();
    if (!passages.length || !project || (projectId && project.id!==projectId) ||
        !threadProjectIds(record.id).includes(project.id)) return;
    if (share) return shareReader({title,projectId:project.id,signal,thread:record,
      authorised:()=>currentProject()?.id===project.id && threadProjectIds(record.id).includes(project.id)
    },passages);
    selectSection("reports",{passages,title:title || record.name,close:()=>selectSection("threads")});
  }
  function visitItem(value) {
    const item = value.parentItem || value;
    if (currentProject()?.id!==item.projectId) return;
    if (item.kind==="source") {
      return openReaderSource(item.source,{load:signal=>viewSource(item.url,item.source,signal)});
    }
    if (item.kind==="project") {
      selectSection("threads");
      projectDialog.querySelector('[data-heading-annotations] button:last-child')?.click();
      return;
    }
    const record = item.record;
    if (!record || !threadProjectIds(record.id).includes(item.projectId)) return;
    return openReaderThread(record,{projectId:item.projectId,readThreadSnapshot,allThreadRecords,onBuildReport,
      passageId:item.kind ? null : item.id,onOpen:()=>openConversation(record.id,item.projectId)});
  }
  async function reviewSources(project,signal,section) {
    const url="/_runtime/projects/"+encodeURIComponent(project.id)+"/sources";
    const [snapshot,listing]=await Promise.all([readThreadSnapshot(),project.system ? {sources:[]} : api(url,{signal})]);
    signal.throwIfAborted();
    const records = allThreadRecords(snapshot.records).filter(r=>threadProjectIds(r.id).includes(project.id));
    const byId = new Map(records.map(r=>[r.id,r]));
    const passages = reportPassages(snapshot,records);
    const items = [entityItem("project",project),...records.map(record=>({...entityItem("thread",record),record})),
      ...passages.map(p=>({...p,record:byId.get(p.threadId)}))];
    for (const source of listing.sources) {
      const item=entityItem("source",{id:source.path,name:source.name});
      items.push({...item,url,source,loadText:async request=>(await readSource(api,url,source,request)).text});
    }
    for (const item of items) item.projectId=project.id;
    if (section==="tags") await addNoteItems(items,signal);
    return items;
  }
  return {reviewSources,visitItem,onBuildReport};
}
