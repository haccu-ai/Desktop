import { extname, isAbsolute } from "node:path";

const TEXT_LIMIT = 1024 * 1024;
const CONTENT_LIMIT = 10 * 1024 * 1024;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const TEXT_EXTENSIONS = new Set([".txt", ".md", ".markdown", ".json", ".jsonl", ".csv", ".tsv", ".html", ".htm", ".xml", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".sh", ".ps1", ".css", ".scss", ".sql", ".svg", ".mmd", ".mermaid"]);
const escapeXml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const wrapText = (text, width = 88) => {
  const lines = [];
  for (const paragraph of String(text).split(/\r?\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = "";
    for (const word of words) {
      if (line && `${line} ${word}`.length > width) { lines.push(line); line = word; }
      else line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
  }
  return lines;
};

// Retained text/Office/PDF generation.  Every tool writes exactly the
// operation-scoped output files; nothing touches the parent store.
export function createGenerationService({ deps } = {}) {
  if (!deps) fail("DOCUMENT_GENERATION_SERVICE_INVALID");
  const safePath = (value) => {
    if (typeof value !== "string" || !value || isAbsolute(value) || value.includes("\0") || value.split(/[\\/]/).some((part) => !part || part === "." || part === "..")) fail("DOCUMENT_INPUT_INVALID");
    return value;
  };
  const textExtension = (value) => { safePath(value); if (!TEXT_EXTENSIONS.has(extname(value).toLowerCase())) fail("DOCUMENT_UNSUPPORTED_FORMAT"); };
  const fixedExtension = (value, expected) => { safePath(value); if (extname(value).toLowerCase() !== expected) fail("DOCUMENT_INPUT_INVALID"); };
  const cell = (value) => value === null ? "" : typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : (fail("DOCUMENT_INPUT_INVALID"), "");
  async function writeText(ctx, lease, name, content, signal) {
    textExtension(name);
    if (typeof content !== "string") fail("DOCUMENT_INPUT_INVALID");
    if (Buffer.byteLength(content) > TEXT_LIMIT) fail("DOCUMENT_LIMIT_EXCEEDED");
    const output = await ctx.writeOutput(lease, name, Buffer.from(content, "utf8"), "text/plain", signal);
    return { text: `Wrote ${content.length} characters to ${name}`, extraction: null, outputs: [output] };
  }
  async function replaceText(ctx, lease, { path: name, oldText, newText, replaceAll }, signal) {
    textExtension(name);
    // Handler defaults are materialized only after successful admission: the
    // signed ordinary arguments are verified before this point.
    const all = typeof replaceAll === "boolean" ? replaceAll : false;
    if (typeof oldText !== "string" || !oldText || typeof newText !== "string") fail("DOCUMENT_INPUT_INVALID");
    const original = await ctx.readInputText(lease, name, signal);
    const matches = original.split(oldText).length - 1;
    if (matches === 0) fail("DOCUMENT_INPUT_INVALID");
    if (!all && matches !== 1) fail("DOCUMENT_INPUT_INVALID");
    const edited = all ? original.split(oldText).join(newText) : original.replace(oldText, newText);
    if (Buffer.byteLength(edited) > TEXT_LIMIT) fail("DOCUMENT_LIMIT_EXCEEDED");
    const output = await ctx.writeOutput(lease, name, Buffer.from(edited, "utf8"), "text/plain", signal);
    return { text: `Edited ${name}; replaced ${all ? matches : 1} occurrence(s)`, extraction: null, outputs: [output] };
  }
  async function createWord(ctx, lease, { path: name, title, paragraphs, tables }, signal) {
    const titleValue = typeof title === "string" ? title : "";
    const paragraphValues = Array.isArray(paragraphs) ? paragraphs : [];
    const tableValues = Array.isArray(tables) ? tables : [];
    fixedExtension(name, ".docx");
    const { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } = deps.requirePublic("docx");
    const children = [];
    if (titleValue) children.push(new Paragraph({ text: titleValue, heading: HeadingLevel.TITLE }));
    for (const value of paragraphValues) children.push(new Paragraph({ children: [new TextRun(String(value ?? ""))] }));
    for (const table of tableValues) {
      const values = [...(Array.isArray(table?.headers) && table.headers.length ? [table.headers.map(cell)] : []), ...(Array.isArray(table?.rows) ? table.rows.map((row) => (Array.isArray(row) ? row.map(cell) : [])) : [])];
      children.push(new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: values.map((row, rowIndex) => new TableRow({
          children: row.map((value) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: value, bold: rowIndex === 0 && Array.isArray(table.headers) && table.headers.length > 0 })] })] })),
        })),
      }));
    }
    const bytes = await Packer.toBuffer(new Document({ sections: [{ children }] }));
    const output = await ctx.writeOutput(lease, name, bytes, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", signal);
    return { text: `Created ${name}`, extraction: null, outputs: [output] };
  }
  async function createSpreadsheet(ctx, lease, { path: name, sheets }, signal) {
    fixedExtension(name, ".xlsx");
    const sheetValues = Array.isArray(sheets) ? sheets : [];
    const ExcelJS = deps.requirePublic("exceljs");
    const workbook = new ExcelJS.Workbook();
    for (const sheetData of sheetValues) {
      const sheet = workbook.addWorksheet(String(sheetData?.name));
      sheet.addRows((Array.isArray(sheetData?.rows) ? sheetData.rows : []).map((row) => (Array.isArray(row) ? row.map((value) => (value === null ? null : typeof value === "number" || typeof value === "boolean" ? value : String(value ?? ""))) : [])));
      if (sheetData?.headerRow === true && sheet.rowCount) {
        sheet.getRow(1).font = { bold: true };
        sheet.views = [{ state: "frozen", ySplit: 1 }];
        sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: Math.max(1, sheet.columnCount) } };
      }
      sheet.columns.forEach((column) => {
        column.width = Math.min(60, Math.max(10, ...column.values.slice(1).map((value) => String(value ?? "").length + 2)));
      });
    }
    const output = await ctx.writeOutput(lease, name, await workbook.xlsx.writeBuffer(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", signal);
    return { text: `Created ${name}`, extraction: null, outputs: [output] };
  }
  async function createPresentation(ctx, lease, { path: name, title, slides }, signal) {
    fixedExtension(name, ".pptx");
    const titleValue = typeof title === "string" ? title : "";
    const slideValues = Array.isArray(slides) ? slides : [];
    const PptxGenJS = deps.requirePublic("pptxgenjs");
    const presentation = new PptxGenJS();
    presentation.layout = "LAYOUT_WIDE";
    presentation.author = "HACCU Desktop";
    presentation.subject = titleValue;
    presentation.title = titleValue;
    presentation.lang = "en-GB";
    for (const slideData of slideValues) {
      const slide = presentation.addSlide();
      slide.background = { color: "F7F8FC" };
      slide.addText(String(slideData?.title ?? ""), { x: 0.7, y: 0.45, w: 11.9, h: 0.6, fontFace: "Aptos Display", fontSize: 28, bold: true, color: "20243A" });
      if (slideData?.body) slide.addText(String(slideData.body), { x: 0.85, y: 1.35, w: 11.5, h: 1.1, fontFace: "Aptos", fontSize: 18, color: "30354D", breakLine: false });
      const bullets = (Array.isArray(slideData?.bullets) ? slideData.bullets : []).map((value) => ({ text: String(value), options: { bullet: { indent: 20 }, breakLine: true } }));
      if (bullets.length) slide.addText(bullets, { x: 0.9, y: slideData?.body ? 2.55 : 1.45, w: 11.2, h: 4.1, fontFace: "Aptos", fontSize: 21, color: "30354D", breakLine: true, paraSpaceAfterPt: 10 });
    }
    const output = await ctx.writeOutput(lease, name, await presentation.write({ outputType: "arraybuffer" }), "application/vnd.openxmlformats-officedocument.presentationml.presentation", signal);
    return { text: `Created ${name}`, extraction: null, outputs: [output] };
  }
  async function createPdf(ctx, lease, { path: name, title, paragraphs }, signal) {
    fixedExtension(name, ".pdf");
    const titleValue = typeof title === "string" ? title : "";
    const paragraphValues = Array.isArray(paragraphs) ? paragraphs : [];
    const { PDFDocument, StandardFonts, rgb } = deps.requirePublic("pdf-lib");
    const pdf = await PDFDocument.create();
    const regular = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const addPage = () => pdf.addPage([595.28, 841.89]);
    let page = addPage();
    let y = 790;
    if (titleValue) { page.drawText(titleValue, { x: 52, y, size: 22, font: bold, color: rgb(0.12, 0.14, 0.23) }); y -= 42; }
    for (const paragraph of paragraphValues) {
      for (const line of wrapText(paragraph)) {
        if (y < 55) { page = addPage(); y = 790; }
        page.drawText(line, { x: 52, y, size: 11, font: regular, color: rgb(0.16, 0.18, 0.24) });
        y -= 15;
      }
      y -= 9;
    }
    const output = await ctx.writeOutput(lease, name, await pdf.save(), "application/pdf", signal);
    return { text: `Created ${name}`, extraction: null, outputs: [output] };
  }
  return Object.freeze({ writeText, replaceText, createWord, createSpreadsheet, createPresentation, createPdf });
}
