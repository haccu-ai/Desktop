import { buildButton, buildHeading, buildColumnRow, buildStatus, buildTextField } from "./style-central.js";
import { styleActionButton } from "./control-button.js";
import { ANNOTATIONS_CHANGED_EVENT, annotationPair as annotationPairControl, readAnnotation as readAnnotationRecord } from "./annotation-controls.js";

function displayName(item) {
  return item.name ?? ((item.thread || "Thread") + " — " + (item.speaker || "You"));
}
function displayKind(item) {
  return item.kind ? item.kind[0].toUpperCase() + item.kind.slice(1) : "Thread";
}
const groupLabels = {thread:"Threads", source:"Data sources", project:"Project", portfolio:"Portfolios", persona:"Persona", library:"Library"};
const groupOrder = ["thread", "source", "project", "portfolio", "persona", "library"];

// Project Notes groups every annotated item by what it belongs to (thread, data source or the
// project itself) and reuses the shared Tags/Note editor so edits here stay in sync with in-chat notes.
// A saved workspace passes context={ownerKind,label}; its items are already limited to that scope.
export async function showProjectNotes({host, signal, items, visitItem, context,
  readAnnotation = readAnnotationRecord, annotationPair = annotationPairControl}) {
  const annotations = new Map();
  await Promise.all(items.map(async item => {
    annotations.set(item.id, (await readAnnotation(item)) || {tags:[], note:"", noteTags:[]});
  }));
  if (signal.aborted) return;

  const panel = document.createElement("section");
  panel.className = "local-ui-model-panel mira-stack mira-stack--editor local-ui-review-panel";
  host.setAttribute("aria-label", "Notes");
  const search = buildTextField({variant:"framed",placeholder:"Search notes, thread names and passages", label:"Search notes, thread names and passages"});
  search.type = "search";
  const groupsHost = document.createElement("div"); groupsHost.className = "mira-stack mira-stack--sections local-ui-review-notes";
  panel.append(search, groupsHost);
  host.replaceChildren(panel);

  function card(item) {
    const article = document.createElement("article"); article.className = "mira-stack mira-stack--compact local-ui-review-card";
    const top = buildColumnRow({className:"mira-row--evidence"});
    const title = buildHeading("section"); title.textContent = item.thread || displayName(item);
    const slot = document.createElement("div");
    const edit = styleActionButton(buildButton("Edit note"),"text");
    const controls = annotationPair(item,slot,{noteTags:true,noteAction:edit});
    if (visitItem) {
      const open = buildButton(title.textContent,{variant:"thread"});
      open.dataset.localUiTooltip = "Open";
      open.onclick = () => visitItem(item);
      title.textContent = "";
      title.append(open);
    }
    top.append(title,controls,edit);
    article.append(top);
    const kind = buildStatus({tone:"muted", tag:"span", collapse:true});
    if (!item.kind && item.thread) {
      kind.textContent = [item.role === "user" ? "Prompt" : "Response",item.speaker].filter(Boolean).join(" · ");
      article.append(kind);
    }
    const text = (item.text || "").trim();
    if (text && text !== item.name) {
      const quote = document.createElement("p"); quote.className = "mira-stack--inset mira-status mira-status--muted local-ui-review-quote";
      quote.textContent = "“" + text + "”";
      article.append(quote);
    }
    const note = document.createElement("p"); note.textContent = annotations.get(item.id).note;
    article.append(note);
    article.append(slot);
    let warning;
    function update(value) {
      if (value.stale && !warning) {
        warning = buildStatus({tone:"muted"});
        warning.textContent = "This item changed since it was annotated. Your note and tags are kept, but review them.";
        article.append(warning);
      } else if (!value.stale && warning) { warning.remove(); warning = null; }
      note.textContent = value.note;
      article.dataset.filter = [displayName(item),kind.textContent,text,value.note,...(value.tags || []),...(value.noteTags || [])]
        .join(" ").toLocaleLowerCase();
    }
    update(annotations.get(item.id));
    document.addEventListener?.(ANNOTATIONS_CHANGED_EVENT, ({detail}) => {
      if (detail.id === item.id) { update(detail); if (search.value) search.oninput(); }
    },{signal});
    return article;
  }

  function render() {
    groupsHost.replaceChildren();
    let any = false;
    for (const kind of groupOrder) {
      const members = items.filter(item => (item.kind || "thread") === kind && annotations.get(item.id)?.note?.trim());
      if (!members.length) continue;
      any = true;
      const section = document.createElement("section"); section.className = "mira-stack mira-stack--editor mira-divider local-ui-review-note-group";
      const title = buildHeading("panel");
      title.textContent = context?.ownerKind === kind && context.label ? context.label : groupLabels[kind];
      section.append(title, ...members.map(card));
      groupsHost.append(section);
    }
    if (!any) {
      const empty = buildStatus({tone:"muted", collapse:true});
      empty.textContent = "No notes yet.";
      groupsHost.append(empty);
    }
  }
  search.oninput = () => {
    const query = search.value.trim().toLocaleLowerCase();
    for (const group of groupsHost.children) {
      let visible = false;
      for (const entry of group.children) {
        if (entry.dataset?.filter === undefined) continue;
        const hidden = query !== "" && !entry.dataset.filter.includes(query);
        entry.hidden = hidden; if (!hidden) visible = true;
      }
      group.hidden = !visible;
    }
  };
  render();
}
