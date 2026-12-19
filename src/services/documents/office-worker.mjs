import { parentPort, workerData } from "node:worker_threads";
import { Readable } from "node:stream";
import path from "node:path";

const LIMIT = 64 * 1024 * 1024, EXPANDED = 256 * 1024 * 1024, ENTRIES = 10000, TEXT_LIMIT = 1024 * 1024;
const invalid = () => { throw Object.assign(new Error("DOCUMENT_OFFICE_INVALID"), { code: "DOCUMENT_OFFICE_INVALID" }); };
const limit = () => { throw Object.assign(new Error("DOCUMENT_OFFICE_LIMIT"), { code: "DOCUMENT_OFFICE_LIMIT" }); };
const safe = (name) => typeof name === "string" && !name.includes("\\") && !name.includes("\u0000") && !name.startsWith("/") && !name.split("/").some((part) => !part || part === "." || part === "..");

// Cheerio owns XML syntax and entity decoding. MIRA projects only Office
// paragraph, tab and table boundaries; adjacent formatting runs stay adjacent.
async function xmlText(value) {
  const { load } = await import(workerData.cheerioPath);
  const $ = load(String(value ?? ""), { xmlMode: true });
  const parts = [];
  const visit = (node, inText = false) => {
    if (node.type === "text") { if (inText) parts.push(node.data); return; }
    const name = node.name;
    if (["w:tab", "text:tab"].includes(name)) { parts.push("\t"); return; }
    if (["w:br", "w:cr", "a:br", "text:line-break"].includes(name)) { parts.push("\n"); return; }
    if (name === "text:s") {
      const count = Number(node.attribs?.["text:c"] ?? 1);
      if (!Number.isSafeInteger(count) || count < 1 || count > TEXT_LIMIT) limit();
      parts.push(" ".repeat(count)); return;
    }
    const text = inText || ["w:t", "a:t", "text:p", "text:h"].includes(name);
    for (const child of node.children ?? []) visit(child, text);
    if (["w:p", "a:p", "text:p", "text:h", "w:tr", "a:tr", "table:table-row"].includes(name)) parts.push("\n");
    else if (["w:tc", "a:tc", "table:table-cell"].includes(name)) parts.push("\t");
  };
  visit($.root()[0]);
  return parts.join("").replace(/\n{3,}/g, "\n\n").trim();
}
function appendBounded(current, addition) {
  const room = TEXT_LIMIT - Buffer.byteLength(current);
  if (room <= 0) return { text: current, truncated: true };
  if (Buffer.byteLength(addition) <= room) return { text: current + addition, truncated: false };
  let end = addition.length;
  while (end && Buffer.byteLength(addition.slice(0, end)) > room) end--;
  if (end && /[\uD800-\uDBFF]/.test(addition[end - 1])) end--;
  return { text: current + addition.slice(0, end), truncated: true };
}
function textResult(text) {
  if (typeof text !== "string") invalid();
  // Honest bounding: the complete extracted text is bounded once, and only a
  // real cutoff reports truncation.
  const step = appendBounded("", text);
  if (Buffer.byteLength(step.text) > TEXT_LIMIT) limit();
  return { text: step.text, truncated: step.truncated, reason: step.truncated ? "text_limit" : null };
}
// Raw ZIP preflight: exact DP06 limits and raw-entry rejection before any
// parsing engine sees the archive.
async function preflight(bytes) {
  const imported = await import(workerData.unzipperPath); const unzipper = imported.default ?? imported;
  if (typeof unzipper.Parse !== "function") invalid(); const parser = unzipper.Parse({ forceStream: true });
  const seen = new Set(); const files = new Set(); const dirs = new Set(); let count = 0, total = 0;
  // File/directory prefix collisions are rejected in either arrival order:
  // a file may never sit on a segment-boundary prefix of another entry when
  // the two would require the same name to be both a file and a directory.
  const collides = (name, isDir) => {
    if (seen.has(name)) return true;
    // A directory may only nest under other directories, so it collides when
    // it would descend from an already admitted file.
    if (isDir) { for (const other of files) if (name.startsWith(`${other}/`)) return true; }
    // A file may only nest under directories, so it collides when either it
    // or an already admitted file would occupy a shared segment as both a
    // file and a directory.
    for (const other of files) if (!isDir && (other.startsWith(`${name}/`) || name.startsWith(`${other}/`))) return true;
    return false;
  };
  const source = Readable.from([bytes]); source.pipe(parser);
  for await (const entry of parser) {
    const rawPath = entry.path; const isDir = typeof rawPath === "string" && rawPath.endsWith("/");
    const name = typeof rawPath === "string" ? rawPath.replace(/\/$/, "") : undefined;
    if (!safe(name) || collides(name, isDir) || ++count > ENTRIES) { entry.destroy(); invalid(); }
    seen.add(name); (isDir ? dirs : files).add(name); let entryBytes = 0;
    for await (const chunk of entry) { entryBytes += chunk.byteLength; total += chunk.byteLength; if (entryBytes > LIMIT || total > EXPANDED) { entry.destroy(); limit(); } }
  }
  if (count < 1) invalid();
}
const cjs = async (specifierPath) => { const imported = await import(specifierPath); return imported.default ?? imported; };
const entryText = (zip, entryName) => new Promise((resolve, reject) => {
  const entry = zip.file(entryName);
  if (!entry || entry.dir) { resolve(null); return; }
  const stream = entry.nodeStream();
  const chunks = []; let size = 0;
  stream.on("data", (chunk) => { size += chunk.byteLength; if (size > LIMIT) { stream.destroy(); reject(limit()); } chunks.push(chunk); });
  stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  stream.on("error", () => reject(invalid()));
});
// The same parsed object is traversed through its public bounded streaming
// surface for every parsed entry, enforcing the cumulative expanded budget
// before the selected XML extractor consumes it.
async function traverseParsed(zip) {
  const names = Object.keys(zip.files);
  if (names.length > ENTRIES) limit();
  let total = 0;
  for (const name of names) {
    const entry = zip.files[name];
    if (entry.dir) continue;
    await new Promise((resolve, reject) => {
      const stream = entry.nodeStream();
      stream.on("data", (chunk) => { total += chunk.byteLength; if (total > EXPANDED) { stream.destroy(); reject(limit()); } });
      stream.on("end", resolve);
      stream.on("error", () => reject(invalid()));
    });
  }
}
async function xlsxText(bytes) {
  const ExcelJS = await cjs(workerData.exceljsPath);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  const blocks = []; let step = { text: "", truncated: false };
  workbook.eachSheet((sheet) => {
    step = appendBounded(step.text, `# ${sheet.name}\n`);
    sheet.eachRow((row) => { step = appendBounded(step.text, `${row.values.slice(1).map((value) => String(value ?? "")).join("\t")}\n`); });
  });
  return { text: step.text.replace(/\n$/, ""), truncated: step.truncated, reason: step.truncated ? "text_limit" : null };
}
async function run(bytes, format) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > LIMIT ||
      ![".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp"].includes(format) ||
      typeof workerData?.unzipperPath !== "string" || !path.isAbsolute(workerData.unzipperPath) ||
      typeof workerData?.jszipPath !== "string" || !path.isAbsolute(workerData.jszipPath) ||
      typeof workerData?.exceljsPath !== "string" || !path.isAbsolute(workerData.exceljsPath) ||
      typeof workerData?.cheerioPath !== "string" || !path.isAbsolute(workerData.cheerioPath)) invalid();
  bytes = Buffer.from(bytes);
  await preflight(bytes);
  if (format === ".xlsx") return xlsxText(bytes);
  const JSZip = await cjs(workerData.jszipPath);
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: false, createFolders: false });
  await traverseParsed(zip);
  if ([".odt", ".ods", ".odp"].includes(format)) {
    const xml = await entryText(zip, "content.xml");
    if (!xml) invalid();
    return textResult(await xmlText(xml));
  }
  if (format === ".docx") {
    const xml = await entryText(zip, "word/document.xml");
    if (!xml) invalid();
    return textResult(await xmlText(xml));
  }
  const slideNames = Object.keys(zip.files).filter((entry) => /^ppt\/slides\/slide\d+\.xml$/.test(entry))
    .sort((left, right) => Number(left.match(/\d+/)?.[0]) - Number(right.match(/\d+/)?.[0]));
  const slides = [];
  for (let index = 0; index < slideNames.length; index += 1) slides.push(`# Slide ${index + 1}\n${await xmlText(await entryText(zip, slideNames[index]))}`);
  return textResult(slides.join("\n\n"));
}
const WORKER_CODES = new Set(["DOCUMENT_OFFICE_INVALID", "DOCUMENT_OFFICE_LIMIT"]);
parentPort?.once("message", async (message) => {
  try { if (!message || message.v !== 1) invalid(); parentPort.postMessage({ v: 1, ok: true, result: await run(message.bytes, message.format) }); }
  catch (error) {
    // The bounded code travels as private trusted job data; anything the
    // parser engines raised without one is a generic contained failure.
    const code = error && WORKER_CODES.has(error.code) ? error.code : "DOCUMENT_OFFICE_FAILED";
    parentPort.postMessage({ v: 1, ok: false, code });
  }
});
