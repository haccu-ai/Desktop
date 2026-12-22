export const SORT_OPTIONS = Object.freeze([["updated", "Recent"], ["newest", "Created"], ["name", "Name"]]);
export const SECTIONS = Object.freeze([["thread", "Threads"], ["source", "Data sources"]]);

// Same field order as the thread overview (threads.js threadRecordDate / thread-overview.js sortDate).
const RECENT_FIELDS = ["updatedAt", "updated_at", "lastModified", "last_modified", "createdAt", "created_at", "timestamp"];
const CREATED_FIELDS = ["createdAt", "created_at", "timestamp", ...RECENT_FIELDS];

function stamp(item,order) {
  const entity=item.record ? (item.record.metadata ?? item.record) : item.source ?? item;
  const field=(order==="newest" ? CREATED_FIELDS : RECENT_FIELDS).find(name => entity[name]);
  const date=field ? entity[field] : "";
  return Number(date) || Date.parse(date) || 0;
}

export function threadIndex(items) {
  return new Map(items.filter(item => item.kind === "thread" && item.record?.id).map(item => [item.record.id, item]));
}

// A message, a note on a message or a thread heading all roll up to the thread card.
export function parentOf(item, byRecord) {
  const base = item.parentItem || item;
  if (base.kind === "thread") return base;
  return (!base.kind && base.threadId && byRecord.get(base.threadId)) || base;
}

export function sectionOf(parent) {
  return parent.kind === "thread" || (!parent.kind && parent.threadId) ? "thread" : "source";
}

// Raw rows stay in `hits` (what Apply tags writes) and `parts` (the matching material shown and reported).
export function groupHits(hits, matchingFor, byRecord, nameOf) {
  const groups = new Map();
  for (const hit of hits) {
    const parent = parentOf(hit, byRecord);
    if (!groups.has(parent.id)) groups.set(parent.id, {id: parent.id, parent, name: nameOf(parent), section: sectionOf(parent), hits: [], parts: []});
    const group = groups.get(parent.id);
    if (!group.hits.some(row => row.id === hit.id)) group.hits.push(hit);
    for (const part of matchingFor(hit)) if (!group.parts.some(row => row.id === part.id)) group.parts.push(part);
  }
  return [...groups.values()];
}

export function mergeGroups(into, group) {
  const known = into.get(group.id);
  if (!known) { into.set(group.id, {...group, hits: [...group.hits], parts: [...group.parts]}); return; }
  for (const hit of group.hits) if (!known.hits.some(row => row.id === hit.id)) known.hits.push(hit);
  for (const part of group.parts) if (!known.parts.some(row => row.id === part.id)) known.parts.push(part);
}

export function sortGroups(groups, order) {
  const rows = [...groups];
  if (order === "name") return rows.sort((a, b) => a.name.localeCompare(b.name, undefined, {sensitivity: "base"}));
  return rows.sort((a, b) => stamp(b.parent, order) - stamp(a.parent, order));
}

// A heading-only thread stands for its authorised messages (never its name alone); a persona scope keeps only
// headings that were themselves tagged. Passages and notes are unique by id, and a note by parent and text.
export function reportPassages(parts, {messages, persona = false, headingMatches = () => true}) {
  const kept = new Map(), notes = new Set();
  const add = item => {
    if (item.unavailable || kept.has(item.id)) return;
    if (item.kind === "note") {
      const key = JSON.stringify([item.parentItem?.id, item.text]);
      if (notes.has(key)) return;
      notes.add(key);
    }
    kept.set(item.id, item);
  };
  for (const item of parts) {
    if (item.kind !== "thread") add(item);
    else if (!persona || headingMatches(item)) for (const message of messages.get(item.record?.id) || []) add(message);
  }
  return [...kept.values()];
}

export function noteLabel(group) {
  const notes = group.parts.filter(part => part.kind === "note").length;
  if (!notes) return "";
  return (group.parts.length > notes ? "+ " : "") + (notes === 1 ? "Note" : "Notes");
}

// Matched terms only, combined across the matching material and the included notes on the same parent.
export function matchedTerms(group, terms, hasTerm, relatedNotes = []) {
  const material = [...group.parts, ...relatedNotes];
  return [...new Set(terms)].filter(term => hasTerm(group.parent, term, true) || material.some(part => hasTerm(part, term, false)));
}

export function relatedNotes(items, parent, byRecord) {
  return items.filter(item => item.kind === "note" && item.parentItem && parentOf(item, byRecord).id === parent.id);
}
