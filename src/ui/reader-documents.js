// Visual and text consumers share the same source-revision authority. Reports
// and search retain the extractor, never access a browser URL or document body.
import { buildHeading } from "./control-heading.js";

export const readSource = (api,url,source,signal) =>
  api(url+"?preview="+encodeURIComponent(source.path),{signal});

const images = new Set(["image/jpeg","image/png","image/webp","image/bmp"]);
export async function viewSource(url,source,signal) {
  const response = await fetch(url+"?view="+encodeURIComponent(source.path), {
    signal, mode:"same-origin", redirect:"error", cache:"no-store"
  });
  if (!response.ok) throw new Error("READER_UNAVAILABLE");
  const format = response.headers.get("x-mira-reader-type");
  if (!format) return response.json();
  if (!images.has(format) && format !== "application/pdf") throw new Error("READER_UNKNOWN_TYPE");
  const blob = await response.blob();
  return {format,media:blob.slice(0,blob.size,format)};
}

function showMedia(container, result, signal, name) {
  const pdf = result.format === "application/pdf";
  if (pdf && navigator.pdfViewerEnabled === false) throw new Error("READER_PDF_UNAVAILABLE");
  const element = document.createElement(pdf ? "iframe" : "img");
  if (pdf) { element.title = name; element.className = "mira-prose__frame"; }
  else element.alt = name;
  const url = URL.createObjectURL(result.media);
  signal.addEventListener("abort", () => URL.revokeObjectURL(url), {once:true});
  element.src = pdf ? url+"#view=FitH&navpanes=0" : url;
  container.classList.toggle("local-ui-reader-document--pdf",pdf);
  container.replaceChildren(element);
}

// Detached XML is data only. Never adopt source nodes, follow relationships
// outside word/media, or load external links, macros, HTML, SVG, or templates.
function officeXml(text) {
  if (!text || /<!DOCTYPE|<!ENTITY/i.test(text)) return null;
  const doc = new DOMParser().parseFromString(text,"application/xml");
  return doc.querySelector("parsererror") ? null : doc;
}
function wordDocument(container, word) {
  const body = officeXml(word.body)?.getElementsByTagNameNS("*","body")[0];
  if (!body) return false;
  const pictures = new Map(), media = new Map(word.images);
  for (const rel of officeXml(word.relationships)?.getElementsByTagNameNS("*","Relationship") || []) {
    const target = rel.getAttribute("Target");
    if (!media.has(target) || rel.getAttribute("TargetMode") === "External") continue;
    const type = target.split(".").pop().toLowerCase().replace(/^jpg$/,"jpeg");
    if (images.has("image/"+type)) pictures.set(rel.getAttribute("Id"),"data:image/"+type+";base64,"+media.get(target));
  }
  const fragment = document.createDocumentFragment();
  const attr = (el,key) => el?.getAttribute("w:"+key) ?? el?.getAttribute("r:"+key);
  const child = (el,type) => el?.getElementsByTagNameNS("*",type)[0];
  let nodes=0;
  function paint(el,parent,depth) {
    if (++nodes > 60000 || depth > 48) throw new Error("READER_LIMIT");
    const tag = el.localName;
    if (tag === "t") { parent.append(el.textContent); return; }
    if (tag === "br" || tag === "cr") { parent.append(document.createElement("br")); return; }
    if (tag === "tab") { parent.append("\t"); return; }
    if (tag === "drawing" || tag === "pict") {
      const src = pictures.get(attr(child(el,"blip"),"embed") || attr(child(el,"imagedata"),"id"));
      if (src) {
        const image = document.createElement("img");
        image.alt = child(el,"docPr")?.getAttribute("descr") || "";
        image.loading = "lazy"; image.src = src; parent.append(image);
      }
      return;
    }
    let target = parent;
    if (tag === "p") {
      const style = attr(child(el,"pStyle"),"val") || "";
      target = /^(?:title|heading)/i.test(style) ? buildHeading("section") : document.createElement("p");
      parent.append(target);
    } else if (tag === "tbl" || tag === "tr" || tag === "tc") {
      target = document.createElement(({tbl:"table",tr:"tr",tc:"td"})[tag]);
      if (tag !== "tr") target.className = tag === "tbl" ? "mira-prose__table" : "mira-prose__cell";
      parent.append(target);
    } else if (tag === "r") {
      const props = child(el,"rPr");
      for (const [key,style] of [["b","strong"],["i","em"],["u","u"]]) {
        const option=child(props,key);
        if (!option || /^(0|false|off|none)$/i.test(attr(option,"val"))) continue;
        const wrap=document.createElement(style); target.append(wrap); target=wrap;
      }
    } else if (!["body","hyperlink","ins","sdt","sdtContent","smartTag"].includes(tag)) return;
    for (const item of el.children) paint(item,target,depth+1);
  }
  paint(body,fragment,0);
  if (!fragment.textContent.trim() && !fragment.querySelector("img")) return false;
  container.replaceChildren(fragment);
  return true;
}

function inline(node,line) {
  let cursor=0;
  for (const m of line.matchAll(/\*\*([^*\n]+)\*\*|`([^`\n]+)`|\*([^*\n]+)\*/g)) {
    const span=document.createElement(m[1] ? "strong" : m[2] ? "code" : "em");
    span.textContent=m[1] || m[2] || m[3];
    node.append(line.slice(cursor,m.index),span);
    cursor=m.index+m[0].length;
  }
  node.append(line.slice(cursor));
}
export function renderMarkdown(container,text) {
  let list, code;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("```")) {
      if (code) code=null;
      else {code=document.createElement("pre"); container.append(code);}
      list=null; continue;
    }
    if (code) { code.append(line+"\n"); continue; }
    const match=line.match(/^\s*([-+*]|\d+\.)\s+(.+)$/);
    if (match) {
      const kind = match[1].endsWith(".") ? "ol" : "ul";
      if (list?.localName !== kind) { list=document.createElement(kind); container.append(list); }
      const item=document.createElement("li"); inline(item,match[2]); list.append(item); continue;
    }
    list=null;
    if (!line.trim()) continue;
    const heading=line.match(/^#{1,6}\s+(.+)$/);
    const node=heading ? buildHeading("section") : document.createElement(line.startsWith("> ")?"blockquote":"p");
    inline(node, heading?.[1] || line.replace(/^> /,"")); container.append(node);
  }
}

export function renderDocument(container, result, signal, name) {
  if (result.media) return showMedia(container,result,signal,name);
  container.classList.add("mira-prose");
  if (result.word) {
    try { if (wordDocument(container,result.word)) return; }
    catch { /* Keep the independently verified plain text for unusual layouts. */ }
  }
  const text = result.text || "";
  const fragment = document.createDocumentFragment();
  if (result.format === "text/markdown") renderMarkdown(fragment,text);
  else {
    const node=document.createElement("p");
    node.textContent=text; fragment.append(node);
  }
  container.replaceChildren(fragment);
  if (!text.trim() || result.extraction?.truncated) {
    const status = document.createElement("p");
    status.textContent = text.trim() ? "Preview shortened. Open the original for the full document." : "No readable text. Open the original to view it.";
    container.append(status);
  }
}
