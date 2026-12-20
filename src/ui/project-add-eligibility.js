export function eligibleAddThreads({records, firstPrompts, threadInProject, projectId}) {
  return records.filter(record => firstPrompts.has(record.id) && !threadInProject(record.id, projectId));
}
