const LIMIT = 70, SUFFIX = "...";
const graphemes = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, {granularity:"grapheme"}) : null;

export function excerpt(text) {
  const flat = String(text ?? "").trim().replace(/\s+/gu, " ");
  const chars = [];
  for (const part of graphemes ? graphemes.segment(flat) : flat) {
    chars.push(part.segment ?? part);
    if (chars.length>LIMIT) break;
  }
  if (chars.length <= LIMIT) return flat;
  return chars.slice(0, LIMIT - SUFFIX.length).join("").trimEnd() + SUFFIX;
}

export function speakerName(passage, personas = []) {
  if (passage.kind === "note") return "Note";
  if (passage.kind) return passage.speaker || "Source";
  if (passage.role === "user") return passage.speaker || "You";
  const persona = passage.personaId && personas.find(row => row.id === passage.personaId);
  if (persona?.name) return persona.name;
  return passage.speaker && passage.speaker !== "Assistant" ? passage.speaker : "Agent";
}

export function groupPassages(passages) {
  const groups = new Map();
  for (const passage of passages) {
    const key = passage.parentItem?.threadId ?? passage.threadId ?? passage.parentItem?.id ?? passage.id;
    if (!groups.has(key)) groups.set(key, {title:passage.thread, items:[]});
    groups.get(key).items.push(passage);
  }
  return [...groups.values()];
}
