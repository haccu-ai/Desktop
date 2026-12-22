import { resizeForReading } from "./reader-window.js";
// Read-only portrait reading pane shared by project threads and data
// sources (#514). The pane never mutates a message or a source; it only
// hosts the shared annotation controls (Tags/Note) and, for threads, a
// report-selection checkbox per message. Composing or sending a report stays
// with the existing report builder (report-builder.js) — this module only
// reports which passages were selected through `onBuildReport`.
import { buildButton, buildHeading, buildExportChoice } from "./style-central.js";
import { iconMarkup } from "./icons.js";
import { reportPassages } from "./report-builder.js";
import { renderDocument } from "./reader-documents.js";
import { annotationPair } from "./annotation-controls.js";
import { styleActionButton } from "./control-button.js";
import { pageReader } from "./reader-paging.js";
import { showProperties } from "./reader-properties.js";
import { evidenceHits, shareRows } from "./reader-matches.js";
import { buildEvidenceFooter } from "./reader-footer.js";
import { decoratePassage, documentAnnotations, openNote } from "./reader-turns.js";

export { peekEvidence } from "./reader-evidence.js";
export { openReportPreview, openArchivedReport } from "./reader-preview.js";

function mountAnnotationPair(item, slot) {
  const editor = document.createElement("div");
  editor.dataset.readerEditor = "";
  slot.replaceChildren(annotationPair(item,editor), ...slot.querySelectorAll(":scope > [data-pane-toggle],:scope > .local-ui-reader-open-link"));
  slot.parentElement.querySelector(":scope > [data-reader-editor]")?.remove();
  slot.parentElement.append(editor);
}

let instance = null;

// main.js (owner-wired) calls this once during boot so the pane can reuse
// real app plumbing (snapshot reads, navigation, right-pane styling). Safe
// to call more than once; later calls replace the dependencies in place.
export function mountReaderPane(deps = {}) {
  if (instance) { Object.assign(instance.deps, deps); return instance.api; }
  const host = document.createElement("section");
  host.id = "local-ui-reader-pane";
  host.className = "mira-page mira-page--overlay mira-page--reader local-ui-reader-pane";
  host.hidden = true;
  host.setAttribute("aria-label", "Reading pane");
  const shell = document.createElement("div");
  shell.className = "mira-page__shell mira-page__shell--reading mira-stack local-ui-reader-shell";
  const header = document.createElement("header");
  header.className = "mira-page__heading mira-stack mira-stack--flow local-ui-reader-heading";
  const title = buildHeading("panel", { className: "local-ui-reader-title" });
  const annotationSlot = document.createElement("div");
  annotationSlot.className = "mira-annotation__pair local-ui-reader-title-annotations";
  header.append(title, annotationSlot);
  const toolbar = document.createElement("div");
  toolbar.className = "mira-page__intro mira-stack mira-stack--flow local-ui-reader-toolbar";
  const status = document.createElement("span");
  status.className = "local-ui-reader-status mira-heading__meta";
  const openLink = styleActionButton(buildButton("Open"),"text");
  openLink.hidden = true;
  openLink.classList.add("local-ui-reader-open-link");
  annotationSlot.append(openLink);
  toolbar.append(status);
  const scroll = document.createElement("div");
  scroll.className = "mira-page__scroll local-ui-reader-body";
  const footer = document.createElement("div");
  footer.className = "mira-page__footer mira-stack mira-stack--flow local-ui-reader-footer";
  footer.hidden = true;
  shell.append(toolbar, header, scroll, footer);
  host.append(shell);
  document.body.append(host);

  const toggle = buildButton("", {className:"mira-button--icon"});
  toggle.id = "local-ui-reader-toggle";
  toggle.classList.add("local-ui-reader-toggle");
  toggle.setAttribute("aria-controls", host.id);
  toggle.setAttribute("aria-expanded", "false");
  document.body.append(toggle);

  const state = { open: false, kind: null, id: null, generation: 0, restore: null, onScroll: null };

  function paintToggle() {
    toggle.innerHTML = iconMarkup(state.open ? "collapseSidebar" : "expandSidebar", { size: "toolbar" });
    const label = state.open ? "Collapse this pane" : "Expand this pane";
    toggle.setAttribute("aria-expanded", String(state.open));
    toggle.setAttribute("aria-label", label);
    toggle.dataset.localUiFloatingItem = label;
    toggle.hidden = false;
  }

  function setOpen(open) {
    if (open !== state.open) resizeForReading(open);
    const focused = document.activeElement === toggle;
    state.open = open;
    host.hidden = !open;
    document.body.classList.toggle("local-ui-reading", open);
    document.body.classList.toggle("mira-page--reading",open);
    paintToggle();
    if (focused) toggle.focus({preventScroll:true});
    instance.deps.onLayoutChange?.(open);
  }

  scroll.addEventListener("scroll", () => { state.onScroll?.(scroll.scrollTop); }, { passive: true });

  function beginSession(kind, id, restoreScrollTop, onScroll, owner) {
    state.controller?.abort();
    state.controller = new AbortController();
    state.generation += 1;
    const generation = state.generation;
    state.settings = false;
    state.kind = kind; state.id = id; state.lastId = id;
    state.onScroll = onScroll || null;
    host.classList.remove("local-ui-reader-pane--evidence");
    header.querySelector(".local-ui-reader-actions")?.remove();
    scroll.replaceChildren();
    footer.classList.remove("local-ui-reader-footer--evidence");
    footer.hidden = true; footer.replaceChildren();
    openLink.hidden = true; openLink.textContent = "Open"; openLink.removeAttribute("aria-label"); openLink.onclick=null;
    toolbar.hidden = false;
    status.textContent = "";
    scroll.scrollTop = restoreScrollTop || 0;
    setOpen(true);
    function dispose() {
      if (generation !== state.generation) return;
      state.generation++;
      state.controller.abort();
      state.kind = state.id = state.onScroll = null;
      header.querySelector(".local-ui-reader-actions")?.remove();
      scroll.replaceChildren();
      clearHeadingAnnotations();
      footer.replaceChildren();
      footer.hidden = openLink.hidden = true;
      title.textContent = status.textContent = "";
      if (state.open) setOpen(false);
    }
    owner?.addEventListener("abort",dispose,{once:true,signal:state.controller.signal});
    return {generation, current: () => generation === state.generation, dispose};
  }

  // Keep reader picks apart from the live conversation and other projects.
  // Reloading a thread only restores passages whose source text is unchanged.
  const readerPicks = new Map();
  async function openReaderThread(record, options = {}) {
    if (!record || record.id === undefined) return;
    const {
      projectId = null, scope = null, personaId = null, readThreadSnapshot, allThreadRecords, onOpen,
      restoreScrollTop = 0, onScroll, reportTitle = record.name, onBuildReport, evidence = null
    } = options;
    const session = beginSession("thread", record.id, restoreScrollTop, onScroll, options.signal);
    host.classList.toggle("local-ui-reader-pane--evidence", Boolean(evidence));
    title.textContent = record.name || "";
    void mountAnnotationPair({ id: JSON.stringify(["thread", String(record.id)]), kind: "thread", name: record.name || "", text: "" }, annotationSlot);
    status.textContent = "Read-only thread";
    if (onOpen) {
      openLink.hidden = false;
      openLink.dataset.localUiTooltip = "Open thread in the main pane and continue the conversation";
      openLink.setAttribute("aria-label", "Open " + (record.name || ""));
      openLink.onclick = () => onOpen();
    }
    if (typeof readThreadSnapshot !== "function") {
      scroll.textContent = "This thread could not be loaded here.";
      return;
    }
    let snapshot;
    try { snapshot = await readThreadSnapshot({only:record.id}); } catch { snapshot = null; }
    if (!session.current()) return;
    if (!snapshot || snapshot.unavailable) { scroll.textContent = "This thread could not be loaded here."; return; }
    const records = typeof allThreadRecords === "function" ? allThreadRecords(snapshot.records).filter(r => r.id === record.id) : [record];
    const everything = reportPassages(snapshot, records.length ? records : [record]);
    const passages = personaId ? everything.filter(p => p.personaId === personaId) : everything;
    const key = JSON.stringify(scope ? [...scope,record.id] : [projectId,record.id]);
    if (!passages.length) { readerPicks.delete(key); scroll.textContent = "Nothing to read yet."; return; }
    const prior = readerPicks.get(key);
    const selected = new Map();
    for (const p of passages) if (prior?.get(p.id) === p.text) selected.set(p.id,p.text);
    if (selected.size) readerPicks.set(key,selected); else readerPicks.delete(key);
    const headingId = JSON.stringify(["thread", String(record.id)]);
    const hits = evidence ? evidenceHits(passages,evidence.matches,headingId) : [];
    const hitIds = new Set(hits.map(h => h.id));
    const target = options.passageId || hits.find(h => !h.heading)?.id;
    const build = evidence && typeof onBuildReport !== "function" ? null : buildButton("Build report…", { type: null, variant: "action" });
    const count = document.createElement("span");
    count.className = "local-ui-reader-selected-count text-muted-foreground";
    let share = null, nav = null, pager = null;
    function syncFooter() {
      count.textContent = "(" + selected.size + " selected)";
      if (build) build.disabled = !selected.size;
      if (share) share.disabled = !selected.size;
    }
    if (build) build.onclick = () => onBuildReport(passages.filter(p=>selected.has(p.id)), record, { projectId, scope, title:reportTitle, branch:everything.at(-1).id });
    function arrive(index) {
      const hit = hits[index];
      if (!hit) return;
      nav?.set(index);
      const node = hit.heading ? header : pager?.jump(hit.id);
      for (const mark of host.querySelectorAll("[data-reader-current]")) delete mark.dataset.readerCurrent;
      if (!node) return;
      node.dataset.readerCurrent = "true";
      if (hit.note) openNote(node);
    }
    if (evidence) {
      ({share, nav} = buildEvidenceFooter(footer,{count,build,shareItems:evidence.shareItems,hits,terms:evidence.terms,
        rows:() => shareRows(passages,selected),go:index => arrive(Math.min(hits.length-1,Math.max(0,index)))}));
    } else footer.append(count, build);
    footer.hidden = false;
    syncFooter();
    // Use the same vendor bubble and Markdown components as live chat, without
    // its edit, branch, model-switch or regeneration action handlers.
    function renderPassage(passage, signal) {
      const article = document.createElement("article");
      article.className = "mira-page__reading-passage mira-stack local-ui-reader-passage";
      if (passage.role === "user") article.classList.add("mira-page__reading-passage--prompt");
      const who = document.createElement("span");
      who.className = "text-muted-foreground";
      who.textContent = evidence && passage.speaker === "Assistant" ? "Agent" : passage.speaker;
      article.append(who);
      const unmount=globalThis.__miraReader.mount(article,passage.text,passage.role === "user");
      signal.addEventListener("abort",()=>unmount(),{once:true});
      article.querySelector(".chat-message-user-bubble")?.classList.add("mira-page__reading-bubble");
      const annotations = document.createElement("div");
      annotations.className = "mira-stack mira-stack--flow mira-page__reading-tools local-ui-reader-tools";
      const pick = buildExportChoice("Add " + passage.speaker + "'s passage to report", (event) => {
        if (event.target.checked) selected.set(passage.id,passage.text); else selected.delete(passage.id);
        if (selected.size) readerPicks.set(key,selected); else readerPicks.delete(key);
        syncFooter();
      }, "Add to report",{transcript:false});
      pick.querySelector("input").checked = selected.has(passage.id);
      article.append(annotations);
      article.dataset.readerPassage = passage.id;
      mountAnnotationPair(passage, annotations);
      annotations.append(pick);
      if (evidence) decoratePassage(article,passage,{hit:hitIds.has(passage.id),terms:evidence.terms,signal});
      return article;
    }
    pager = pageReader(scroll, passages, renderPassage, target, restoreScrollTop, state.controller.signal);
    const opening = options.passageId ? hits.findIndex(h => h.id === options.passageId) : hits.length ? 0 : -1;
    if (opening >= 0) arrive(opening);
  }

  async function openReaderSource(source, options = {}) {
    if (!source) return;
    const {
      settings,
      restoreScrollTop = 0, onScroll, evidence = null
    } = options;
    const id = source.path ?? source.id ?? source.name;
    if (options.toggle && state.open && state.kind === "source" && state.id === id && !state.settings) {
      closeReaderPane();
      return;
    }
    const session = beginSession("source", id, restoreScrollTop, onScroll, options.signal);
    state.settings = Boolean(settings);
    title.textContent = source.name || "";
    const sourceKey = JSON.stringify(["source", String(source.path ?? source.id ?? source.name)]);
    const sourceItem = { id: sourceKey, kind: "source", name: source.name || "", text: "" };
    const documentLevel = Boolean(evidence) && !settings;
    host.classList.toggle("local-ui-reader-pane--evidence", documentLevel);
    if (documentLevel) clearHeadingAnnotations();
    else void mountAnnotationPair(sourceItem, annotationSlot);
    status.textContent = "Reading document…";
    if (settings) {
      await showProperties({settings,scroll,footer,status,session});
      return;
    }
    const body = document.createElement("div");
    body.className = "local-ui-reader-document";
    try {
      const result = await options.load(state.controller.signal);
      if (!session.current()) return;
      renderDocument(body,result,state.controller.signal,source.name);
      status.textContent = "";
      toolbar.hidden = true;
    } catch {
      if (!session.current()) return;
      status.textContent = "Could not display this document. Open the original to view it.";
    }
    if (documentLevel) scroll.append(documentAnnotations(sourceItem,evidence.matches,mountAnnotationPair));
    scroll.append(body);
    scroll.scrollTop = restoreScrollTop;
  }

  function clearHeadingAnnotations() {
    annotationSlot.replaceChildren(openLink);
    header.querySelector(":scope > [data-reader-editor]")?.remove();
  }

  // Generic reader session for caller-built content (e.g. report preview).
  function openReaderContent({ id = "content", title: heading = "", status: text = "", signal, build } = {}) {
    const session = beginSession("report", id, 0, null, signal);
    clearHeadingAnnotations();
    title.textContent = heading;
    status.textContent = text;
    const actions = document.createElement("div");
    actions.className = "mira-stack mira-stack--flow local-ui-reader-actions";
    header.append(actions);
    build?.({ scroll, actions, status, signal: state.controller.signal });
    if (signal?.aborted) session.dispose();
    return { current: session.current, close:session.dispose };
  }

  function closeReaderPane() { setOpen(false); }
  toggle.onclick = () => { if (state.open) closeReaderPane(); else {
    if (!state.kind) {
      title.textContent = "Reading pane";
      status.textContent = "Select a thread or data source.";
    }
    setOpen(true);
  } };
  paintToggle();

  const api = Object.freeze({
    openReaderThread, openReaderSource, openReaderContent, closeReaderPane,
    isOpen: () => state.open,
    currentReading: () => (state.kind ? { kind: state.kind, id: state.id } : null)
  });
  instance = { deps, api, host, toggle };
  return api;
}

export function collapseActiveReader() {
  if (instance?.api.isOpen()) instance.api.closeReaderPane();
}

function ensureInstance() {
  return instance?.api || mountReaderPane({});
}

// Bare exports matching the #514 integration contract: callable even before
// the owner wires `mountReaderPane` from main.js, using a lazily-created
// default pane appended to <body>.
export function openReaderThread(record, options) {
  return ensureInstance().openReaderThread(record, options);
}
export function openReaderSource(source, options) {
  return ensureInstance().openReaderSource(source, options);
}
export function openReaderContent(options) {
  return ensureInstance().openReaderContent(options);
}
export function closeReaderPane() {
  return ensureInstance().closeReaderPane();
}
export function isReaderPaneOpen() {
  return ensureInstance().isOpen();
}
