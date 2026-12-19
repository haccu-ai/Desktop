import { Readable } from "node:stream";
// Viewer-only projection, never used for retrieval, tools, or reports. DOCX
// must first pass the existing private Office worker's full archive preflight.
// Read only the same hash-verified bytes, using the pinned JSZip instance.
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const media = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp", "image/bmp"]);
const originalView = format => media.has(format);

export function createWordView(JSZip) {
  return async function wordView(bytes, signal) {
    const zip = await JSZip.loadAsync(bytes, { createFolders:false });
    signal.throwIfAborted();
    let remaining = 24 * 1024 * 1024;
    async function entry(path, limit) {
      const file = zip.file(path);
      if (!file) return null;
      const chunks = [];
      for await (const part of new Readable().wrap(file.nodeStream())) {
        signal.throwIfAborted();
        // Charge expanded bytes even when the per-member limit rejects them.
        remaining -= part.length;
        limit -= part.length;
        if (remaining < 0 || limit < 0) return null;
        chunks.push(part);
      }
      return Buffer.concat(chunks);
    }
    const body = await entry("word/document.xml", 8 * 1024 * 1024);
    if (!body) return null;
    const relationships = await entry("word/_rels/document.xml.rels", 1024 * 1024);
    const images = [];
    if (relationships) for (const key of Object.keys(zip.files)) {
      if (images.length >= 256 || remaining < 1) break;
      const path = /^word\/(media\/[\w .-]+\.(?:jpe?g|png|webp|bmp))$/i.exec(key)?.[1];
      if (!path) continue;
      const data = await entry(key, remaining);
      if (data) images.push([path,data.toString("base64")]);
    }
    return { body:body.toString("utf8"), relationships:relationships?.toString("utf8"), images };
  };
}
const isWordView = format => format === DOCX;

export async function readSourceView({visual,format,name,input,action,documents,readLease}) {
  if (visual && (originalView(format) || format === "image/tiff")) {
    const media = await readLease(input, action.signal);
    input.assertCurrent();
    action.assertCurrent();
    if (format === "image/tiff") {
      const png = await documents.formats.tiffView(media, action.signal);
      input.assertCurrent();
      action.assertCurrent();
      return Object.freeze({ format:"image/png", media:png });
    }
    return Object.freeze({ format, media });
  }
  // A user preview is a UI action, not an index worker. Keep the leased
  // byte stream and currentness checks; the outer action owns release.
  const view = Object.freeze({source:null, bytes:input.bytes, sha256:input.sha256, openRead:input.openRead, assertCurrent:input.assertCurrent});
  const result = await documents.extract(action, { input:view, name }, action.signal);
  input.assertCurrent();
  action.assertCurrent();
  if (visual && isWordView(format) && /\.docx$/i.test(name) && result.ok && result.extraction?.format === "office") {
    const word = await documents.formats.wordView(await readLease(input,action.signal),action.signal);
    input.assertCurrent();
    action.assertCurrent();
    return Object.freeze({ text:result.text, extraction:result.extraction, format, word });
  }
  return Object.freeze({ text:result.text, extraction:result.extraction, format });
}
