import { tiffFrames } from "../../plugins/projects-rag/documents/tiff.mjs";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";

const TEXT_LIMIT = 1024 * 1024;
const LIMIT = 64 * 1024 * 1024;
const PIXELS = 40_000_000;
const RASTER_WIDTH = 1800;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const hasExtractablePdfText = (text) => String(text).replace(/^\s*--\s*\d+\s+of\s+\d+\s*--\s*$/gim, "").trim().length > 0;

export function appendBoundedText(current, addition) {
  if (typeof current !== "string" || typeof addition !== "string") fail("DOCUMENT_EXTRACTION_INVALID");
  const room = TEXT_LIMIT - Buffer.byteLength(current);
  if (room <= 0) return Object.freeze({ text: current, truncated: true });
  if (Buffer.byteLength(addition) <= room) return Object.freeze({ text: current + addition, truncated: false });
  let end = addition.length;
  while (end && Buffer.byteLength(addition.slice(0, end)) > room) end--;
  if (end && /[\uD800-\uDBFF]/.test(addition[end - 1])) end--;
  return Object.freeze({ text: current + addition.slice(0, end), truncated: true });
}

export function documentExtraction({ text, format, totalPages = null, pagesProcessed = null, truncated = false, reason = null, language = null } = {}) {
  if (typeof text !== "string" || Buffer.byteLength(text) > TEXT_LIMIT || typeof format !== "string" || !/^[a-z0-9-]{1,32}$/.test(format) ||
      !(totalPages === null || Number.isSafeInteger(totalPages) && totalPages > 0) ||
      !(pagesProcessed === null || Number.isSafeInteger(pagesProcessed) && pagesProcessed >= 0) ||
      typeof truncated !== "boolean" || ![null, "page_limit", "text_limit"].includes(reason) || ![null, "eng"].includes(language) ||
      (totalPages !== null && pagesProcessed !== null && pagesProcessed > totalPages)) fail("DOCUMENT_EXTRACTION_INVALID");
  return Object.freeze({ schema: 1, text, format, totalPages, pagesProcessed, truncated, reason, language });
}

// Confined extraction owner. Inputs arrive as immutable manifest-authorized
// bytes; this module only classifies, bounds and transforms them.  The whole
// Office parser runs in the bounded worker; OCR runs through one admitted
// operation per extraction whose termination is joined in finally.
export function createExtractionService({ deps, office, ocr } = {}) {
  if (!deps || !office || typeof office.extract !== "function" || !ocr || typeof ocr.createOperation !== "function") fail("DOCUMENT_EXTRACTION_SERVICE_INVALID");
  const { PDFParse } = deps.requirePublic("pdf-parse");
  const { getPath } = deps.requirePublic("pdf-parse/worker");
  PDFParse.setWorker(pathToFileURL(getPath()).href);
  const parserOptions = () => ({ standardFontDataUrl: deps.resources.pdfStandardFonts, cMapUrl: deps.resources.pdfCmaps, cMapPacked: true, wasmUrl: deps.resources.pdfWasm, useWorkerFetch: false, useSystemFonts: false });
  const extension = (name) => extname(String(name)).toLowerCase();
  const imageLike = (name) => [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"].includes(extension(name));
  const officeLike = (name) => [".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp"].includes(extension(name));
  const legacyLike = (name) => [".doc", ".xls", ".ppt"].includes(extension(name));
  const pageCheck = (result, total, page, key) => {
    if (!result || result.total !== total || !Array.isArray(result.pages) || result.pages.length !== 1 || result.pages[0][key] !== page) fail("DOCUMENT_PDF_PAGE_INVALID");
  };
  // OCR through the admitted operation: the operation lazily acquires one
  // real Tesseract worker for this extraction, reuses it across the selected
  // pages, and its termination is joined by the caller's finally.
  async function ocrPages(operation, parser, total, maximumPages, signal) {
    const upper = Math.min(total, maximumPages);
    let text = ""; let truncated = false; let reason = null; let processed = 0;
    for (let page = 1; page <= upper; page += 1) {
      signal?.throwIfAborted();
      const info = await parser.getInfo({ parsePageInfo: true, partial: [page] });
      pageCheck(info, total, page, "pageNumber");
      const { width, height } = info.pages[0];
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) fail("DOCUMENT_PDF_PAGE_INVALID");
      const scale = RASTER_WIDTH / width;
      const rasterWidth = Math.ceil(width * scale);
      const rasterHeight = Math.ceil(height * scale);
      if (!Number.isSafeInteger(rasterWidth) || !Number.isSafeInteger(rasterHeight) || rasterWidth <= 0 || rasterHeight <= 0 || rasterWidth * rasterHeight > PIXELS) fail("DOCUMENT_LIMIT_EXCEEDED");
      const shot = await parser.getScreenshot({ partial: [page], desiredWidth: RASTER_WIDTH, imageDataUrl: false, imageBuffer: true });
      pageCheck(shot, total, page, "pageNumber");
      const actual = shot.pages[0];
      if (Math.abs(actual.width - width * scale) > 1e-9 * Math.max(1, width * scale) || Math.abs(actual.height - height * scale) > 1e-9 * Math.max(1, height * scale) || !actual.data) fail("DOCUMENT_PDF_PAGE_INVALID");
      const recognized = await operation.recognize(Buffer.from(actual.data));
      const step = appendBoundedText(text, `# Page ${page}\n${recognized}\n\n`);
      text = step.text;
      processed = page;
      if (step.truncated) { truncated = true; reason = "text_limit"; break; }
    }
    if (!truncated && upper < total) { truncated = true; reason = "page_limit"; }
    return { text, truncated, reason, pagesProcessed: processed };
  }
  async function extractPdf(bytes, { forceOcr, maximumPdfPages = 20, signal } = {}) {
    if (!Number.isInteger(maximumPdfPages) || maximumPdfPages < 1 || maximumPdfPages > 50) fail("DOCUMENT_INPUT_INVALID");
    const parser = new PDFParse({ data: bytes, ...parserOptions() });
    try {
      const info = await parser.getInfo();
      if (!info || !Number.isSafeInteger(info.total) || info.total <= 0) fail("DOCUMENT_PDF_INFO_INVALID");
      const total = info.total;
      if (!forceOcr) {
        let text = ""; let useful = false; let truncated = false; let reason = null; let processed = 0;
        for (let page = 1; page <= total; page += 1) {
          signal?.throwIfAborted();
          const result = await parser.getText({ partial: [page] });
          pageCheck(result, total, page, "num");
          const candidate = result.pages[0].text ?? "";
          // Truncation reports the pages actually processed, not the total.
          processed = page;
          if (hasExtractablePdfText(candidate)) {
            useful = true;
            const step = appendBoundedText(text, `# Page ${page}\n${candidate}\n\n`);
            text = step.text;
            if (step.truncated) { truncated = true; reason = "text_limit"; break; }
          }
        }
        if (useful) return documentExtraction({ text, format: "pdf", totalPages: total, pagesProcessed: processed, truncated, reason });
      }
      const operation = ocr.createOperation({ signal });
      let ocrResult;
      let terminationDebt = null;
      try {
        ocrResult = await ocrPages(operation, parser, total, maximumPdfPages, signal);
      } finally {
        try { await operation.terminate(); } catch (error) { terminationDebt = error; }
      }
      // A successful recognition whose physical termination failed is not a
      // clean success: the cleanup debt precedes the return.
      if (terminationDebt) throw terminationDebt;
      return documentExtraction({ text: ocrResult.text, format: "pdf", totalPages: total, pagesProcessed: ocrResult.pagesProcessed, truncated: ocrResult.truncated, reason: ocrResult.reason, language: "eng" });
    } finally { await parser.destroy(); }
  }
  async function extractOffice(bytes, name, signal) {
    // The admitted format and the immutable bytes travel into the one bounded
    // worker, which performs the raw preflight and the entire parse.
    const result = await office.extract(bytes, extension(name), signal);
    if (typeof result?.text !== "string" || typeof result?.truncated !== "boolean" || ![null, "text_limit"].includes(result?.reason)) fail("DOCUMENT_EXTRACTION_INVALID");
    return documentExtraction({ text: result.text, format: "office", truncated: result.truncated, reason: result.reason });
  }
  async function extractImage(bytes, name, { maximumImagePages = 20, signal } = {}) {
    if (!Number.isInteger(maximumImagePages) || maximumImagePages < 1 || maximumImagePages > 50) fail("DOCUMENT_INPUT_INVALID");
    const kind = extension(name);
    if ([".tif", ".tiff"].includes(kind)) {
      const UTIF = deps.requirePublic("utif");
      const { PNG } = deps.requirePublic("pngjs");
      const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const { totalPages, upper, png } = tiffFrames(arrayBuffer, UTIF, PNG, maximumImagePages);
      const operation = ocr.createOperation({ signal });
      let text = ""; let truncated = false; let reason = null; let processed = 0;
      let terminationDebt = null;
      try {
        // Every selected frame is processed, including frame two; an
        // unprocessed frame is never counted as processed.
        for (let page = 0; page < upper; page += 1) {
          signal?.throwIfAborted();
          const recognized = await operation.recognize(png(page));
          const step = appendBoundedText(text, `# Page ${page + 1}\n${recognized}\n\n`);
          text = step.text;
          processed = page + 1;
          if (step.truncated) { truncated = true; reason = "text_limit"; break; }
        }
        if (!truncated && upper < totalPages) { truncated = true; reason = "page_limit"; }
      } finally {
        try { await operation.terminate(); } catch (error) { terminationDebt = error; }
      }
      if (terminationDebt) throw terminationDebt;
      return documentExtraction({ text, format: "image", totalPages, pagesProcessed: processed, truncated, reason, language: "eng" });
    }
    const { imageSize } = deps.requirePublic("image-size");
    const detected = imageSize(bytes);
    if (!detected?.width || !detected?.height || detected.width * detected.height > PIXELS) fail("DOCUMENT_LIMIT_EXCEEDED");
    signal?.throwIfAborted();
    const operation = ocr.createOperation({ signal });
    let text;
    let terminationDebt = null;
    try {
      text = await operation.recognize(bytes);
    } finally {
      try { await operation.terminate(); } catch (error) { terminationDebt = error; }
    }
    if (terminationDebt) throw terminationDebt;
    return documentExtraction({ text, format: "image", language: "eng" });
  }
  return Object.freeze({
    async extract(bytes, name, { forceOcr = false, maximumPdfPages = 20, maximumImagePages = 20, signal = new AbortController().signal } = {}) {
      if (!Buffer.isBuffer(bytes) || bytes.byteLength > LIMIT) fail("DOCUMENT_LIMIT_EXCEEDED");
      if (typeof name !== "string" || !name) fail("DOCUMENT_INPUT_INVALID");
      const kind = extension(name);
      if (kind === ".pdf") return extractPdf(bytes, { forceOcr, maximumPdfPages, signal });
      if (officeLike(name)) return extractOffice(bytes, name, signal);
      if (legacyLike(name)) fail("DOCUMENT_UNSUPPORTED_FORMAT");
      if (imageLike(name)) return extractImage(bytes, name, { maximumImagePages, signal });
      const text = new TextDecoder("utf-8").decode(bytes);
      if (Buffer.byteLength(text) > TEXT_LIMIT) fail("DOCUMENT_LIMIT_EXCEEDED");
      return documentExtraction({ text, format: "text" });
    },
  });
}
