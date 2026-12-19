export function assertArchiveThreads(state, projectId, submitted, selectedOnly = false) {
  const members = new Set(Object.keys(state.chats).filter(id => state.chats[id].includes(projectId)));
  if ((!selectedOnly && members.size !== submitted.length) || submitted.some(id => !members.has(id))) {
    const code = "MIRA_ARCHIVE_MEMBERSHIP_STALE";
    throw Object.assign(new Error(code), {code});
  }
}

const fail = code => {throw Object.assign(new Error(code),{code});};
export const ownerRow = (state, kind, id) => state[kind]?.find((row) => row.id === id);
// Exact selected-source archives: opaque tokens only, each resolved to a
// current record of this one owner. No other selection field may ride along.
export const pickedSources = (TOKEN, sourceRecord, state, kind, id, selection) => {
  const paths = selection.sourcePaths;
  if (paths === undefined) return null;
  if (!Array.isArray(paths) || !paths.length || paths.length > 200 || new Set(paths).size !== paths.length ||
      (selection.threads !== undefined && !(Array.isArray(selection.threads) && !selection.threads.length)) ||
      ["selectedThreads", "includeSources", "projects", "includePortfolioSources", "sourceNames"].some((key) => selection[key] !== undefined)) fail("MIRA_ARCHIVE_INVALID");
  return paths.map((path) => {
    const match = typeof path === "string" ? path.match(TOKEN) : null;
    if (!match) fail("MIRA_EXPORT_TOKEN_INVALID");
    const record = sourceRecord(state, { id: match[1], revision: Number(match[2]) });
    if (!record || record.ownerKind !== kind || record.ownerId !== id) fail("MIRA_ARCHIVE_SOURCE_STALE");
    return record;
  });
};
// Final revalidation before ready publication: the selected owner, the
// selected source identities and the selected membership/thread sets are
// rechecked against the current catalog — never an unrelated global-source
// fence and never a stale admission-time snapshot.
export const recheckSelection = (current, captured, kind, id, selection, picked) => {
  const sourceStale = (rows) => rows.some((row) => !current.sources.some((candidate) => candidate.id === row.id && candidate.revision === row.revision && candidate.contentHash === row.contentHash));
  if (picked) {
    if (!ownerRow(current, kind, id)) fail("MIRA_EXPORT_NOT_FOUND");
    if (sourceStale(picked)) fail("MIRA_ARCHIVE_SOURCE_STALE");
  } else if (kind === "projects") {
    if (!current.projects.some((row) => row.id === id)) fail("MIRA_EXPORT_NOT_FOUND");
    assertArchiveThreads(current, id, selection.threads.map((thread) => thread.id), selection.selectedThreads === true);
    if (selection.includeSources && sourceStale(captured.sources.filter((row) => row.ownerKind === "projects" && row.ownerId === id))) fail("MIRA_ARCHIVE_SOURCE_STALE");
  } else if (kind === "portfolios") {
    const portfolio = current.portfolios.find((row) => row.id === id);
    if (!portfolio) fail("MIRA_EXPORT_NOT_FOUND");
    for (const member of selection.projects) {
      if (!portfolio.projectIds.includes(member.id)) fail("MIRA_EXPORT_MEMBERSHIP_STALE");
      if (member.threads) assertArchiveThreads(current, member.id, selection.threads.filter((thread) => thread.projectId === member.id).map((thread) => thread.id));
    }
    if (selection.includePortfolioSources && sourceStale(captured.sources.filter((row) => row.ownerKind === "portfolios" && row.ownerId === id))) fail("MIRA_ARCHIVE_SOURCE_STALE");
  } else {
    if (!current.libraries.some((row) => row.id === id)) fail("MIRA_EXPORT_NOT_FOUND");
    if (sourceStale(captured.sources.filter((row) => row.ownerKind === "libraries" && row.ownerId === id && selection.sourceNames.includes(row.name)))) fail("MIRA_ARCHIVE_SOURCE_STALE");
  }
};
