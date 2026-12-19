import { reportPassages } from "./report-builder.js";

export async function openProjectDocument({project, records, share, snapshot, openExportFormat}) {
  const passages = reportPassages(await snapshot(), records);
  const included = new Set(passages.map(p => p.threadId));
  const empty = records.find(record => !included.has(record.id));
  if (empty) throw new Error(`“${empty.name}” has no messages to export. Deselect it and try again.`);
  const messages = passages.map(p => ({
    role: p.role,
    content: p.thread + " — " + p.speaker + "\n\n" + p.text
  }));
  if (!messages.length) throw new Error("The selected threads have no messages to export.");
  return openExportFormat(false, messages, project.name, project.id, {
    caption: records.length + (records.length === 1 ? " thread" : " threads") + " selected from " + project.name,
    preferShare: share
  });
}
