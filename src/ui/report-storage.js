// Report drafts and reviewed evidence are local to the active project, saved workspace or thread.
const listedScope = /^(?:project|portfolios|libraries|personas)\./;
export function reportStorage(scope, threadIds, storage = localStorage) {
  const prefix = "mira.report.passage.";
  const draftKey = "mira.report.draft." + scope;
  const listed = listedScope.test(scope);
  function read(key) {
    try { return JSON.parse(storage.getItem(key)); } catch { return null; }
  }
  function drafts() {
    const value = read(draftKey);
    if (Array.isArray(value?.drafts)) return value.drafts.filter(row=>typeof row?.text === "string");
    // Give a legacy single report a stable identity without rewriting it on read.
    return typeof value?.text === "string" ? [{id:"legacy",...value}] : [];
  }
  function saveDraft(draft) {
    const value = listed ?
      {drafts:[{id:"legacy",...draft},...drafts().filter(row=>row.id !== (draft.id || "legacy"))]} : draft;
    storage.setItem(draftKey,JSON.stringify(value));
  }
  function missingAnnotations(passages) {
    const present = new Set(passages.map(p => p.id));
    const members = new Set(threadIds);
    let missing = 0;
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      try {
        if (members.has(JSON.parse(id)[0]) && !present.has(id)) missing++;
      } catch { /* Ignore unrelated or obsolete keys. */ }
    }
    return missing;
  }
  return {
    annotation: p => read(prefix + p.id),
    saveAnnotation: (p,value) => storage.setItem(prefix + p.id,JSON.stringify(value)),
    drafts, saveDraft,
    readDraft: () => listed ? drafts()[0] ?? null : read(draftKey),
    missingAnnotations
  };
}
