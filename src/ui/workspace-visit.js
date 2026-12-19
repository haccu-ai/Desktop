import { openReaderThread, openReaderSource } from "./reader-pane.js";
import { viewSource } from "./reader-documents.js";

// Read vs Open for a saved object's items. Every action is dropped once the owner session ends.
export function createWorkspaceVisit({kind, record, active, readThreadSnapshot, allThreadRecords,
  openConversation, openProject, openProjectFor, onBuildReport, showHeading}) {
  const personaId = kind === "personas" ? record.id : null;
  function openThread(thread) {
    if (active()) return openConversation(thread.id,openProjectFor(thread.id));
  }
  function readThread(thread,passageId = null) {
    if (!active()) return;
    return openReaderThread(thread,{scope:[kind,record.id],personaId,readThreadSnapshot,allThreadRecords,
      passageId,onBuildReport,onOpen:() => openThread(thread)});
  }
  function visitItem(value) {
    const item = value.parentItem || value;
    if (!active()) return;
    if (item.kind === "source") return openReaderSource(item.source,{load:signal => viewSource(item.url,item.source,signal)});
    if (item.kind === "project") return item.record && openProject(item.record.id);
    if (!item.record) return item.kind ? showHeading() : undefined;
    if (personaId && item.personaId !== undefined && item.personaId !== personaId) return;
    return readThread(item.record,item.kind ? null : item.id);
  }
  return {visitItem,readThread,openThread};
}
