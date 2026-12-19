import { createHash } from "node:crypto";

const LIMIT = 360, OVERLAP = 60;
const hash = (source, location, text) => createHash("sha256")
  .update(`${source}\0${location || ""}\0${text}`).digest("hex").slice(0, 24);
const heading = (line, current) => {
  const match = String(line).trim().match(/^#{1,3}\s+(Page\s+\d+|Slide\s+\d+|Sheet\s*:?.+|[^#]{1,80})$/i);
  if (!match) return current;
  const value = match[1].trim();
  return /^(?:Page|Slide|Sheet)\b/i.test(value) ? value : `Section: ${value}`;
};
export const terms = (value) => String(value).toLocaleLowerCase("en").normalize("NFKD")
  .replace(/\p{M}+/gu, "").match(/[\p{L}\p{N}]{2,}/gu) || [];
const chunk = (source, location, text) => Object.freeze({
  id: hash(source, location, text), source, location, text,
  terms: Object.freeze(terms(text)), embedding: null,
});

export function chunkText(text, source) {
  if (typeof source !== "string" || !source) throw new Error("MIRA_CHUNK_SOURCE_INVALID");
  const paragraphs = []; let location = null;
  for (const line of String(text).replace(/\r\n/g, "\n").split("\n")) {
    location = heading(line, location);
    const value = line.trim();
    if (value) paragraphs.push({ text: value, location });
  }
  const chunks = []; let buffer = "", chunkLocation = null;
  const emit = (value) => { value = value.trim(); if (value) chunks.push(chunk(source, chunkLocation, value)); };
  const flush = (complete = false) => {
    while (buffer.length > LIMIT || (complete && buffer.trim())) {
      if (buffer.length <= LIMIT) { emit(buffer); buffer = ""; break; }
      let cut = LIMIT;
      const boundary = Math.max(buffer.lastIndexOf(" ", LIMIT), buffer.lastIndexOf("\n", LIMIT));
      if (boundary >= Math.floor(LIMIT * .65)) cut = boundary;
      emit(buffer.slice(0, cut));
      buffer = buffer.slice(Math.max(0, cut - OVERLAP)).trimStart();
    }
  };
  for (const paragraph of paragraphs) {
    if (buffer && paragraph.location && paragraph.location !== chunkLocation) flush(true);
    if (!buffer) chunkLocation = paragraph.location;
    buffer = buffer ? `${buffer}\n\n${paragraph.text}` : paragraph.text;
    flush();
  }
  flush(true);
  return Object.freeze(chunks);
}

const codePointCut = (text, candidate) => {
  if (candidate > 0 && candidate < text.length && /[\udc00-\udfff]/.test(text[candidate]) &&
      /[\ud800-\udbff]/.test(text[candidate - 1])) return candidate - 1;
  return candidate;
};
export function splitChunk(chunkValue) {
  if (!chunkValue || typeof chunkValue.text !== "string" || chunkValue.text.length < 2) return Object.freeze([]);
  const midpoint = Math.floor(chunkValue.text.length / 2);
  const before = chunkValue.text.lastIndexOf(" ", midpoint), after = chunkValue.text.indexOf(" ", midpoint);
  let cut = before >= Math.floor(midpoint * .65) ? before :
    after > midpoint && after <= Math.ceil(midpoint * 1.35) ? after : midpoint;
  cut = codePointCut(chunkValue.text, cut);
  if (cut < 1 || cut >= chunkValue.text.length) return Object.freeze([]);
  return Object.freeze([chunkValue.text.slice(0, cut), chunkValue.text.slice(cut)]
    .map((text) => text.trim()).filter(Boolean)
    .map((text) => chunk(chunkValue.source, chunkValue.location, text)));
}
