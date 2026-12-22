import { iconMarkup } from "./icons.js";
import { buildButton, buildTextField, buildStatus } from "./style-central.js";
import { readAnnotationStatus, writeAnnotation as storeWrite, knownTags as storeKnownTags, ANNOTATIONS_CHANGED_EVENT } from "./annotation-store.js";
import { buildTagsEditor } from "./annotation-tags.js";

export { ANNOTATIONS_CHANGED_EVENT };

export const knownTags = storeKnownTags;

export function noteItem(item,text) {
  return {kind:"note",id:JSON.stringify(["note",item.id]),parentItem:item,
    name:"Note · "+(item.name || item.thread+" — "+item.speaker),text};
}

export async function readAnnotation(item) {
  if (item.parentItem) {
    const data = await readAnnotationStatus(item.parentItem);
    return {tags:data.noteTags,note:"",noteTags:[],stale:data.stale || data.note!==item.text};
  }
  return readAnnotationStatus(item);
}

export async function writeAnnotation(item, patch) {
  if (item.parentItem) {
    const result = await storeWrite(item.parentItem,{noteTags:patch.tags,expectedNote:{value:item.text}});
    return {tags:result.noteTags,note:"",noteTags:[]};
  }
  return storeWrite(item, patch);
}

let generation = 0;
let activePanel = null; // {button, item, cleanup}
// The open editor outlives its host DOM: a vendor re-render replaces the marker pair, and the
// editor is rebuilt on the new pair until the user toggles or dismisses it.
let remembered = null; // {key, slotType, draft, focus}

const editorKey = (item, kind) => item.kind + "|" + item.id + "|" + kind + (item.editNoteTags ? "|note-tags" : "");
// Slots are told apart by the data-* marker their host sets (transcript, reader, heading...), so a
// second pair for the same item in a different kind of slot never adopts a live editor.
const slotTypeOf = slot => slot instanceof HTMLElement ? Object.keys(slot.dataset).sort().join(" ") : "";

function restoreFieldFocus(field, saved, alive) {
  const active = document.activeElement;
  if (!saved || !alive() || !field.isConnected || (active && active !== document.body && active !== field)) return;
  field.focus();
  const max = field.value.length;
  field.setSelectionRange(Math.min(saved.start,max),Math.min(saved.end,max));
}

function closeActive(forget = true) {
  if (!activePanel) return;
  const { button, cleanup } = activePanel;
  activePanel = null;
  if (forget) remembered = null;
  generation++;
  cleanup(!forget);
  button?.setAttribute("aria-expanded", "false");
}

function buildMarker(kind, label) {
  const button = buildButton("", { className: "mira-button--icon mira-annotation__marker local-ui-annotation-" + kind + "-marker" });
  button.innerHTML = iconMarkup(kind,{size:"md"});
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-expanded", "false");
  button.dataset.localUiTooltip = label;
  button.dataset.annotationKind = kind;
  button.dataset.hasContent = "false";
  return button;
}

// Cosmetic content dot stays in sync even while a panel is open elsewhere; this is purely
// idempotent per-button so it does not need generation guarding the way panel saves do.
async function refreshMarkers(item, buttons) {
  const status = await readAnnotationStatus(item);
  paintMarkers(buttons,status);
}

function paintMarkers(buttons,status) {
  const pair = buttons[0]?.parentElement;
  if (pair?.hasAttribute("data-heading-annotations")) {
    const strip = pair.parentElement.nextElementSibling?.nextElementSibling;
    if (strip?.hasAttribute("data-heading-tags")) {
      strip.hidden = !status.tags.length;
      strip.replaceChildren(...status.tags.map(tag => {
        const chip = buildButton(tag, {className:"mira-annotation__tag-chip"});
        const label = document.createElement("span");
        label.textContent = tag;
        chip.replaceChildren(label);
        chip.onclick = () => {
          closeActive();
          chip.dispatchEvent(new CustomEvent("mira-heading-tag", {bubbles:true,detail:tag}));
        };
        return chip;
      }));
    }
  }
  for (const button of buttons) {
    if (!button.isConnected) continue;
    const kind = button.dataset.annotationKind;
    const content = kind === "tags" ? (button.dataset.noteTags ? status.noteTags : status.tags).length > 0 : Boolean(status.note.trim());
    button.dataset.hasContent = String(content);
    button.classList.toggle("mira-button--annotated",content);
  }
}

globalThis.document?.addEventListener?.(ANNOTATIONS_CHANGED_EVENT, ({detail}) => {
  for (const host of document.querySelectorAll("[data-annotation-item]")) {
    if (host.dataset.annotationItem === detail.id) paintMarkers(host.children,detail);
  }
});

function staleNotice() {
  const notice = document.createElement("p");
  notice.className = "mira-annotation__stale-notice";
  notice.textContent = "This item changed since it was annotated. Your note and tags are kept, but review them.";
  return notice;
}

function buildNotePanel(panel, item, token, currentGeneration, onSaved, savedFocus) {
  const inline = panel.closest("[data-transcript-editor]");
  const overlay = panel.closest("[data-heading-overlay]");
  const field = buildTextField({variant:inline ? "resizable" : "framed", multiline: true,
    placeholder: overlay ? "Add a note to this " + item.kind + "." : "Write a note…", label: "Note" });
  field.classList.add("mira-annotation__note-field");
  if (inline) field.rows = 3;
  panel.append(field);
  field.readOnly = true;
  const expectedNote = {value:""};
  let error;
  field.addEventListener("input", () => {
    const value = field.value;
    if (field.readOnly) return;
    void storeWrite(item, { note: value, expectedNote })
      .then(()=>{ error?.remove(); error = null; onSaved(); })
      .catch(()=>{if (panel.isConnected && !error) {
        error = buildStatus(); error.textContent="Could not save the note."; panel.prepend(error);
      }});
  });
  readAnnotationStatus(item).then(status => {
    if (currentGeneration() !== token) return;
    field.readOnly = false;
    field.value = expectedNote.value = status.note;
    if (status.stale) panel.prepend(staleNotice());
    if (panel.dataset.restored) {
      restoreFieldFocus(field,savedFocus,() => currentGeneration() === token);
      return;
    }
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  });
  return () => {};
}

function buildPopoverMount() {
  const mount = document.createElement("div");
  mount.className = "mira-annotation__popover";
  mount.setAttribute("popover", "manual");
  document.body.append(mount);
  return mount;
}

function positionPopover(mount, anchor) {
  const rect = anchor.getBoundingClientRect();
  const width = Math.min(320, window.innerWidth - 24);
  mount.style.width = width + "px";
  mount.style.left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left)) + "px";
  const below = rect.bottom + 6, above = rect.top - mount.offsetHeight - 6;
  mount.style.top = (window.innerHeight - rect.bottom < mount.offsetHeight + 16 && rect.top > mount.offsetHeight + 16 ? above : below) + "px";
}

function togglePanel(item, kind, button, slot, markerButtons, restore = false) {
  const reopening = !restore && activePanel?.button === button;
  closeActive(!restore);
  if (reopening) return;

  const usesSlot = slot instanceof HTMLElement;
  const mount = usesSlot ? slot : buildPopoverMount();
  mount.replaceChildren();
  const token = ++generation;
  const panel = document.createElement("div");
  panel.className = "mira-annotation__panel";
  panel.title = ""; // Do not inherit native hover help from the enclosing row.
  if (restore) panel.dataset.restored = "true";
  mount.append(panel);
  if (!restore) remembered = usesSlot ? { key: editorKey(item, kind), slotType: slotTypeOf(slot), draft: "", focus: null } : null;
  const savedFocus = restore ? remembered?.focus ?? null : null;
  button.setAttribute("aria-expanded", "true");

  const cleanupTasks = [];
  const observer = new MutationObserver(() => {
    if (activePanel?.button === button && (!button.isConnected || !mount.isConnected || (!usesSlot && button.closest("[hidden]")))) closeActive(false);
  });
  observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["hidden"]});
  cleanupTasks.push(() => observer.disconnect());
  const onKeydown = e => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    closeActive();
    button.focus();
  };
  panel.addEventListener("keydown", onKeydown);
  cleanupTasks.push(() => panel.removeEventListener("keydown", onKeydown));

  if (!usesSlot || slot.hasAttribute("data-heading-overlay")) {
    const onPointerDown = e => { if (!mount.contains(e.target) && e.target !== button && !button.contains(e.target)) closeActive(); };
    document.addEventListener("pointerdown", onPointerDown);
    cleanupTasks.push(() => document.removeEventListener("pointerdown", onPointerDown));
  }
  if (!usesSlot) {
    const reposition = () => positionPopover(mount, button);
    window.addEventListener("resize", reposition);
    document.addEventListener("scroll", reposition, true);
    cleanupTasks.push(() => {
      window.removeEventListener("resize", reposition);
      document.removeEventListener("scroll", reposition, true);
    });
  }

  const refresh = () => { if (token === generation) refreshMarkers(item, markerButtons); };
  const editorCleanup = kind === "note"
    ? buildNotePanel(panel, item, token, () => generation, refresh, savedFocus)
    : buildTagsEditor(panel, item, token, () => generation, refresh);
  if (typeof editorCleanup === "function") cleanupTasks.push(editorCleanup);

  const primary = panel.querySelector("textarea,input");
  const entry = kind === "tags" ? primary : null;
  if (restore && entry && remembered?.draft) entry.value = remembered.draft;
  // Focus counts as lost to a remount only if the field is gone with its panel; a blur while
  // the panel is still connected is the user's own and is not restored.
  const focusState = { focused: Boolean(savedFocus) };
  primary?.addEventListener("focusin", () => { focusState.focused = true; });
  primary?.addEventListener("focusout", () => queueMicrotask(() => { if (primary.isConnected) focusState.focused = false; }));
  if (kind === "tags" && savedFocus) queueMicrotask(() => restoreFieldFocus(primary,savedFocus,() => token === generation));
  activePanel = {
    button, item,
    cleanup: keep => {
      if (keep && remembered) {
        if (entry) remembered.draft = entry.value;
        remembered.focus = focusState.focused && primary
          ? { start: primary.selectionStart ?? 0, end: primary.selectionEnd ?? 0 } : null;
      }
      for (const task of cleanupTasks) task();
      if (!usesSlot) { mount.hidePopover?.(); mount.remove(); }
      else mount.replaceChildren();
    }
  };

  if (!usesSlot) {
    mount.showPopover();
    positionPopover(mount, button);
  }
  if (!restore) panel.querySelector("textarea,input")?.focus();
}

// Returns a single inline element with Tags/Note marker buttons. If `slot` (an HTMLElement)
// is given, the collapsible editor mounts there (append/clear); otherwise it opens as a
// popover anchored under the host row.
export function annotationPair(item, slot, {noteTags=false,noteAction,activeThread=false} = {}) {
  const host = document.createElement("span");
  host.className = "mira-annotation__pair";
  const tagsButton = buildMarker("tags", "Tags");
  const noteButton = noteAction || buildMarker("note", "Note");
  if (activeThread) {
    tagsButton.dataset.localUiTooltip = "Tag the currently active thread";
    noteButton.dataset.localUiTooltip = "Add a note to the currently active thread";
  }
  if (noteTags) tagsButton.dataset.noteTags = "true";
  const markers = noteAction ? [tagsButton] : [tagsButton, noteButton];
  host.append(...markers);
  if (noteAction) noteAction.setAttribute("aria-expanded","false");
  host.dataset.annotationItem = item.id;
  refreshMarkers(item, markers);
  tagsButton.onclick = () => togglePanel(noteTags ? {...item,editNoteTags:true} : item, "tags", tagsButton, slot, markers);
  noteButton.onclick = () => togglePanel(item, "note", noteButton, slot, markers);
  if (slot instanceof HTMLElement && remembered) queueMicrotask(() => {
    if (!host.isConnected || !slot.isConnected || activePanel?.button.isConnected || remembered?.slotType !== slotTypeOf(slot)) return;
    const tagsItem = noteTags ? {...item,editNoteTags:true} : item;
    if (remembered.key === editorKey(tagsItem, "tags")) togglePanel(tagsItem, "tags", tagsButton, slot, markers, true);
    else if (remembered.key === editorKey(item, "note")) togglePanel(item, "note", noteButton, slot, markers, true);
  });
  return host;
}
