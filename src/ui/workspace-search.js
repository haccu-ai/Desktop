import {buildInlineSearch, buildList, buildListRow, buildButton, buildStatus, buildHistoryArrow} from "./style-central.js";
import {styleActionButton} from "./control-button.js";
import {readAnnotationStatus} from "./annotation-store.js";
import {reportStorage} from "./report-storage.js";

const labels = {workspace:"Search this workspace",task:"Search this task",project:"Search this project",portfolio:"Search this portfolio",persona:"Search this persona",library:"Search this shared source"};
const groups = {workspace:"Workspaces",task:"Tasks",project:"Projects", portfolio:"Portfolios", library:"Shared Sources", persona:"Personas", source:"Sources"};
const pageSize = 20;

export function headingSearch(kind) {
  const host = buildInlineSearch(labels[kind], query => {
    host.dispatchEvent(new CustomEvent("mira-workspace-search",{bubbles:true,detail:query}));
  });
  host.querySelector("input").maxLength = 256;
  return host;
}

// A closed, unused search must not reload the current tab or discard its edits.
export function bindWorkspaceSearch(dialog,initial,select,signal) {
  let previous = initial, searching = false;
  dialog.addEventListener("mira-workspace-search", event => {
    if (event.detail) select("search",event.detail);
    else if (searching) select(previous);
  },{signal});
  return name => {
    searching = name === "search";
    if (!searching) {
      previous = name;
      const host = dialog.querySelector("[data-search-owner]");
      if (host) host.dispatchEvent(new Event("mira-search-reset"));
    }
  };
}

export function searchProgress(host) {
  const status = buildStatus();
  status.textContent = "Searching…";
  host.replaceChildren(status);
  return status;
}

const excerpt = (value, needle) => {
  const index = value.toLowerCase().indexOf(needle);
  if (index < 0) return "";
  const start = Math.max(index - 36,0);
  return (start ? "…" : "") + value.slice(start,index + needle.length + 68);
};

// Only traverse items from the current review scope. Source bytes stay in
// the reader; the index returns opaque revision-qualified matches only.
export async function searchWorkspace({items,query,signal,api,scope,visitItem,openDraft,fields=[],selectSection}) {
  const needle = query.trim().toLowerCase();
  const hits = [];
  for (const [section,type,value] of fields) {
    const text = excerpt(value || "",needle);
    if (text) hits.push({type,text,open:()=>selectSection(section)});
  }
  const source = items.find(item => item.source);
  const matches = new Set(source ? (await api(source.url+"?search=1", {
    method:"POST",signal,headers:{"content-type":"application/json"},body:JSON.stringify({query})
  })).paths : []);
  signal.throwIfAborted();
  const store = reportStorage(scope,[]);
  let count = 0;
  for (const item of items) {
    if (++count % 128 === 0) await new Promise(resolve => setTimeout(resolve,0));
    signal.throwIfAborted();
    const title = item.name || item.thread || item.speaker || "";
    const add = (type,text) => hits.push({type,text,open:()=>visitItem(item)});
    const passage = excerpt(item.text || "",needle);
    if (passage || (item.kind && title.toLowerCase().includes(needle)) || (item.source && matches.has(item.source.path))) {
      add(groups[item.kind] || "Threads",
        passage ? title+" — "+passage : title);
    }
    if (!store.annotation(item)) continue;
    const meta = await readAnnotationStatus(item);
    if (meta.stale) continue;
    const note = excerpt(meta.note,needle);
    if (note) add("Notes",title+" — "+note);
    for (const tag of [...meta.tags,...meta.noteTags]) {
      if (tag.toLowerCase().includes(needle)) add("Tags",title+" — "+tag);
    }
  }
  signal.throwIfAborted();
  for (const draft of store.drafts()) {
    const text = excerpt(draft.text,needle);
    if (text || draft.name?.toLowerCase().includes(needle))
      hits.push({type:"Reports",text:[draft.name,text].filter(Boolean).join(" — "),open:()=>openDraft(draft)});
  }
  return hits;
}

export async function showWorkspaceSearch(work) {
  const {host,signal} = work;
  const hits = await searchWorkspace(work);
  if (signal.aborted) return;
  const list = buildList({dense:true});
  if (!hits.length) {
    const empty = buildStatus();
    empty.textContent = "No matches found.";
    host.replaceChildren(empty);
    return;
  }
  let offset = 0;
  const back = buildHistoryArrow("back",globalThis.__localUiText.shell.back);
  const next = buildHistoryArrow("forward",globalThis.__localUiText.shell.forward);
  const pager = document.createElement("div");
  pager.className = "mira-dialog-actions mira-dialog-actions--center";
  pager.append(back,next);
  pager.hidden = hits.length <= pageSize;
  const render = () => {
    back.disabled = offset === 0;
    next.disabled = offset + pageSize >= hits.length;
    list.replaceChildren(...hits.slice(offset,offset+pageSize).map(hit => {
      const row = buildListRow("review");
      const title = document.createElement("span");
      title.className = "mira-card__label";
      title.textContent = hit.text;
      const kind = buildStatus({tag:"small",collapse:true});
      kind.textContent = hit.type;
      const open = styleActionButton(buildButton("Open"),"text");
      open.onclick = () => { if (!signal.aborted) hit.open(); };
      row.append(title,kind,open);
      return row;
    }));
  };
  back.onclick = () => { offset -= pageSize; render(); };
  next.onclick = () => { offset += pageSize; render(); };
  render();
  host.replaceChildren(list,pager);
}

export async function searchProject({project,reviewSources,...work}) {
  const progress = searchProgress(work.host);
  try {
    const items = await reviewSources(project,work.signal,"search");
    work.signal.throwIfAborted();
    await showWorkspaceSearch({...work,items,scope:"project."+project.id});
  } finally { progress.remove(); }
}
