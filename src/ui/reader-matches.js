// Pure helpers that map review items from Tags onto reader passages.

// Resolve matches to distinct passage hits in transcript order. Note items hit
// their parent passage and ask for the note to be expanded. Items that are not
// in the authorised passage list (stale, other persona) are dropped. When the
// reader passes its heading id, thread-level items (and their notes) become a
// single leading heading hit; otherwise they are dropped as before.
export function evidenceHits(passages, matches, headingId) {
  const order = new Map(passages.map((p,index) => [p.id,index]));
  const hits = new Map();
  for (const match of matches || []) {
    const id = (match?.parentItem || match)?.id;
    const heading = headingId !== undefined && id === headingId;
    if (!heading && !order.has(id)) continue;
    const hit = hits.get(id) || {id, index:heading ? -1 : order.get(id), note:false, heading};
    if (match.kind === "note" || match.parentItem) hit.note = true;
    hits.set(id,hit);
  }
  return [...hits.values()].sort((a,b) => a.index-b.index);
}

export function normaliseTerms(terms) {
  return [...new Set((terms || []).filter(t => t != null).map(t => String(t).trim().toLocaleLowerCase()).filter(Boolean))];
}

export function matchedTags(tags, terms) {
  const wanted = normaliseTerms(terms);
  return new Set((tags || []).filter(tag => wanted.some(term => tag.toLocaleLowerCase().includes(term))));
}

export function shareRows(passages, selected) {
  return passages.filter(p => selected.has(p.id)).map(p => ({
    id:p.id, role:p.role, thread:p.thread, threadId:p.threadId, speaker:p.speaker, text:p.text,
    content:p.speaker+" — "+p.text
  }));
}

export function isNoteMatch(match) {
  return match?.kind === "note" || Boolean(match?.parentItem);
}
