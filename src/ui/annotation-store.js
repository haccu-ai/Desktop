// Read/write/enumeration primitives for inline annotations (ticket #510), layered on top
// of report-storage.js's localStorage key management so this module and report-builder.js
// share the exact same "mira.report.passage.<id>" records rather than two incompatible stores.
//
// Storage-format decision: report-builder.js already treats the stored `tags` field as a
// single comma-joined string (it reads `(meta.tags||"").split(",")` and writes a comma
// string from a text field). This module's public contract promises `tags: string[]`, but
// on disk it keeps writing the comma-joined string - the safe common denominator - so
// existing and future report-builder.js code keeps working unmodified on records this
// module saves. `readAnnotation`/`readAnnotationStatus` accept either a string (legacy or
// report-builder.js) or an array (future) and normalize to an array for callers.
// `noteTags` is new and purely additive: legacy records simply lack it and default to [].
import { reportStorage } from "./report-storage.js";
import { annotationSignature } from "./annotation-signature.js";

export const ANNOTATIONS_CHANGED_EVENT = "mira-annotations-changed";
const prefix = "mira.report.passage.";

export function normalizeTags(raw) {
  const parts = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(",") : [];
  const seen = new Set();
  const tags = [];
  for (const part of parts) {
    const tag = part.trim();
    if (!tag || seen.has(tag.toLocaleLowerCase())) continue;
    seen.add(tag.toLocaleLowerCase());
    tags.push(tag);
  }
  return tags;
}

function store(storage) {
  // Scope/threadIds only matter for reportStorage's draft helpers, which this module never
  // calls; annotation()/saveAnnotation() key purely off the passed item's id.
  return reportStorage("annotation-controls", [], storage);
}

// Synchronous global scan across every mira.report.passage.* record, independent of any
// particular scope or thread list - mirrors reportStorage's own missingAnnotations() scan.
export function knownTags(storage = globalThis.localStorage) {
  const seen = new Set();
  const tags = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix)) continue;
    try {
      const record = JSON.parse(storage.getItem(key));
      for (const tag of [...normalizeTags(record?.tags),...normalizeTags(record?.noteTags)]) {
        const lower = tag.toLocaleLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        tags.push(tag);
      }
    } catch { /* Ignore malformed or unrelated legacy records. */ }
  }
  return tags.sort((a, b) => a.localeCompare(b));
}

function shape(record) {
  return {
    tags: normalizeTags(record?.tags),
    note: typeof record?.note === "string" ? record.note : "",
    noteTags: Array.isArray(record?.noteTags) ? record.noteTags.map(String) : []
  };
}

// Returns the public {tags,note,noteTags} shape plus a `stale` flag for callers (the
// annotationPair panel) that want to warn the user their item changed since it was
// annotated - never discards the stored note/tags just because the signature no longer
// matches ("preserve ... stale records").
export async function readAnnotationStatus(item, storage = globalThis.localStorage) {
  const signature = await annotationSignature(item);
  await pending.get(storage)?.get(item.id);
  const record = store(storage).annotation(item);
  const data = shape(record);
  if (!record) return { ...data, stale: false };
  return { ...data, stale: record.signature !== undefined && record.signature !== signature };
}

export async function readAnnotation(item, storage = globalThis.localStorage) {
  const { stale, ...data } = await readAnnotationStatus(item, storage);
  return data;
}

// Merges patch into whatever is currently on disk - re-read fresh here rather than reusing
// a copy a caller captured earlier, so two overlapping writes for the same item (a typed tag
// commit racing an "existing tags" pick, or a stale digest finishing late) merge onto the
// latest record instead of clobbering each other.
// Sequence per item, not per editor. A delayed digest must not overwrite a
// later keystroke or concurrent tag edit from the reading pane.
const pending = new WeakMap();

// No await between the last check and handing evidence to the model or export.
export function noteIsCurrent(parent, text, signature, storage = globalThis.localStorage) {
  if (!parent || pending.get(storage)?.has(parent.id)) return false;
  const record = store(storage).annotation(parent);
  return Boolean(text?.trim()) && record?.note === text &&
    (record.signature === undefined || record.signature === signature);
}
export function writeAnnotation(item, patch, options = {}) {
  const storage = options.storage ?? globalThis.localStorage;
  if (!pending.has(storage)) pending.set(storage,new Map());
  const writes = pending.get(storage);
  const transaction = (writes.get(item.id) ?? Promise.resolve()).then(
    () => commitAnnotation(item,patch,options));
  const release = () => { if (writes.get(item.id)===settled) writes.delete(item.id); };
  const settled = transaction.then(release,release);
  writes.set(item.id,settled);
  return transaction;
}

async function commitAnnotation(item, patch, { storage = globalThis.localStorage, target = globalThis.document } = {}) {
  const signature = await annotationSignature(item);
  const current = store(storage).annotation(item) || {};
  const data = shape(current);
  // Explicit review is the only action allowed to rebind existing evidence.
  // Reject a report editor that no longer represents what is stored.
  if (patch.review && JSON.stringify(current) !== JSON.stringify(patch.review.previous || {}))
    throw new Error("Annotation changed during review.");
  if (patch.expectedNote && data.note !== patch.expectedNote.value)
    throw new Error("Note changed during editing.");
  const stale = current.signature !== undefined && current.signature !== signature && !patch.review;
  const update = (value, previous) => typeof value === "function" ? value(previous) : value;
  const tags = "tags" in patch ? normalizeTags(update(patch.tags,data.tags)) : data.tags;
  const note = "note" in patch ? String(patch.note ?? "") : data.note;
  const noteTags = "noteTags" in patch ? normalizeTags(update(patch.noteTags,data.noteTags)) : data.noteTags;
  const merged = { ...current, note, tags: tags.join(","), noteTags, signature:stale ? current.signature : signature };
  if (patch.review) merged.reviewed = true;
  store(storage).saveAnnotation(item, merged);
  if (patch.expectedNote) patch.expectedNote.value = note;
  target?.dispatchEvent?.(new CustomEvent(ANNOTATIONS_CHANGED_EVENT, { detail: { id: item.id, tags, note, noteTags, stale } }));
  return patch.review ? merged : { tags, note, noteTags };
}
