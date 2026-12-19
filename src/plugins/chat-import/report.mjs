// The report at the end of an import (O12, O20): what was imported, left as it
// was, overwritten, copied or merged, and what could not be imported and why.
// Its figures come from what the host planned and what the browser says it wrote.
// `restore` (a MIRA backup, O28): what does not fit this computer, documents that could not be restored, and whether settings wait for the next start.
export function buildReport({ held, transfer, entry, counts = {}, refused = [], restore = null }) {
  const written = new Set(counts.written ?? []);
  const entries = transfer?.batches.flatMap((batch) => batch.entries) ?? [];
  const done = (action) => entries.filter((row) => row.action === action && written.has(row.conversationId));
  const plain = entries.filter((row) => (row.action === "write") && written.has(row.conversationId));
  const sources = entry?.sources ?? [];
  const files = sources.filter(item => item.key?.startsWith("file:")).length;
  const memory = sources.filter(item => item.typedMemory === "note" || item.key?.startsWith("memory:") || item.key?.includes("#memory:")).length;
  const copyMode = transfer?.copyMode === true;
  const failed = (counts.failed ?? []).map((row) => ({ sourceId: row.sourceId ?? null, conversationId: row.conversationId ?? null, reason: row.reason ?? "reason.damaged" }));
  const restored = (kind) => (entry?.restore?.containers ?? []).filter((row) => row.kind === kind).length;
  const resumed = new Set(counts.resumed ?? []);
  const recovered = new Set((transfer?.recoverable ?? []).filter(row => resumed.has(row.id)).map(row => row.key));
  const importedKeys=new Set([...recovered,...entries.filter(row=>written.has(row.conversationId)).map(row=>row.key)]);
  const replacements = (transfer?.recoverable ?? []).filter(row => row.overwrite && resumed.has(row.id)).length;
  const titles = new Map((held?.chats ?? []).map(row => [row.key, row.chat.title]));
  const replacedTitles = [...done("overwrite"), ...recoveredRows()].map(row => titles.get(row.key)).filter(Boolean);
  function recoveredRows() {
    return (transfer?.recoverable ?? []).filter(row => row.overwrite && resumed.has(row.id));
  }
  const preview = held?.previewSummary;
  const identical = copyMode ? [] : (preview?.rows ?? []).filter(row => (row.applied || row.state === "same") &&
    !transfer?.backupChoices?.some(choice => choice.id === row.id && choice.part === row.part && choice.kind === row.kind && choice.action === "duplicate"));
  const sameProjects = copyMode || preview?.rows ? [] : (preview?.projects ?? [])
    .filter(row => row.present && !row.newSources && !entry?.projects?.[row.sourceId]).map(row => row.name);
  const unchanged = [...(transfer?.decisions ?? [])].filter(([key, action]) => action === "none" && !recovered.has(key)).map(([key]) => key);
  return {
    jobId: transfer?.ledgerId ?? null,
    settingsLabels: [...new Set([...(restore?.labels ?? []), ...(restore?.browserLabels ?? [])].filter(Boolean))],
    adapterVersion: held?.adapterVersion, copyMode, replacedTitles, sameProjects,
    app: held?.app ?? null, appLabel: held?.appName ?? null,
    imported: {
      chats: copyMode ? 0 : plain.length + recovered.size - replacements,
      projects: Object.values(entry?.projects ?? {}).filter((row) => !row.merged).length,
      portfolios: (entry?.portfolio ? 1 : 0) + restored("portfolios"),
      sources: sources.length, files, memory, documents: sources.length - files - memory,
      // A restore's libraries, personas and settings (O28).
      indices: restore?.indices ?? 0, libraries: restored("libraries"), personas: restored("personas"), settings: (restore?.settings ?? 0) + (restore?.browser ?? 0),
    },
    ...(held?.covered?{covered:held.covered,
      ambiguous:held.chats.filter(row=>row.ambiguous&&importedKeys.has(row.key)).map(row=>({kind:row.ambiguous,title:row.chat.title}))}:{}),
    skipped: transfer?.skipped ?? {},
    ...(held?.map?.unusedNames ? {unusedNames:held.map.unusedNames,
      numberedProjects:held.map.numbered.filter(p=>Object.hasOwn(entry?.projects??{},p.sourceId) && !entry.projects[p.sourceId].merged).map(p=>p.name)} : {}),
    filed: held?.map && !held.map.unusedNames ? Object.values(entry?.chats ?? {}).filter(row => ["assigned", "moved"].includes(row.state) && row.projectIds?.length && !row.awaitingMap).length : 0,
    unchanged: { chats: unchanged.length, ...Object.fromEntries(["projects","personas","portfolios","sources"].flatMap(kind => {
      const n = identical.filter(row => row.kind === kind).length;
      return n ? [[kind === "sources" ? "libraries" : kind, n]] : [];
    })) },
    overwritten: done("overwrite").length + replacements,
    missing: transfer?.missing ?? [],
    copies: copyMode ? [] : done("duplicate").map(row => held.chats.find(chat => chat.key === row.key)?.chat.title).filter(Boolean),
    copied: copyMode ? plain.length : done("duplicate").length,
    merged: Object.entries(entry?.projects ?? {}).filter(([, row]) => row.merged).map(([sourceId, row]) => ({ sourceId, ...(held?.map?.numbered?.some(p=>p.sourceId===sourceId)?{numbered:true}:{}), name: held?.source.projects.find((project) => project.sourceId === sourceId)?.name ?? row.name ?? sourceId })),
    notImported: [...(held?.notImported ?? []), ...(transfer?.notImported ?? []), ...failed.map(row => ({ ...row, title: titles.get(row.sourceId) })), ...(restore?.damaged ?? []).map((row) => ({ path: row.name, container: null, reason: row.reason }))],
    // What the map could not file or reported (O18), and chats moved by the owner since their provisional placement.
    notFiled: [...(held?.ambiguousMemory ?? []).filter(file => sources.some(row => row.key === "memory:" + file.sourceId))
      .map(file => ({ kind: "memory", ...file })), ...[...refused, ...(transfer?.movedSince ?? [])].map(row => ({ ...row, title: row.title ?? titles.get(row.sourceId) })),
      ...(held?.map?.notFiled ?? []).map((row) => ({ kind: "chat", sourceId: row.id, title: row.title ?? "", reason: row.reason })),
      ...(held?.map?.reported ?? []).map((row) => ({ kind: row.kind, sourceId: row.id, name: row.name, reason: row.reason }))],
    ...(restore ? { notHere: [...new Set(restore.notHere)], settingsNextStart: restore.nextStart } : {}),
  };
}
