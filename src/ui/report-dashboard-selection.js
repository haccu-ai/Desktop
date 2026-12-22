// Per-thread report selection, kept apart from the DOM so a thread's choice
// survives leaving and returning, and never leaks into another thread.
export function createSelectionStore() {
  const saved = new Map();
  return {
    save(threadId, {ids = [], roles = [], excluded = []}) {
      if (!threadId) return;
      if (!ids.length && !roles.length) saved.delete(threadId);
      else saved.set(threadId, {ids:new Set(ids), roles:new Set(roles), excluded:new Map(excluded)});
    },
    get: threadId => saved.get(threadId),
    clear: threadId => { saved.delete(threadId); }
  };
}

// Map picked passage ids onto the real thread snapshot. Transient or deleted
// turns have no snapshot passage and are dropped; order follows the transcript.
export function stableSelection(ids, passages, threadId) {
  const wanted = new Set(ids);
  const own = passages.filter(passage => passage.threadId === threadId);
  const known = new Set(own.map(passage => passage.id));
  return {
    selectedIds: own.filter(passage => wanted.has(passage.id)).map(passage => passage.id),
    stale: [...wanted].filter(id => !known.has(id)).length
  };
}
