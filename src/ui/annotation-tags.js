import { styleActionMenu, styleActionMenuItem, menuHeading } from "./control-action-menu.js";
import { dropdownItem, buildDropdownChevron } from "./control-dropdown.js";
// Tag zone + existing-tags suggestion popover for the inline annotation panel (#510).
// Split out of annotation-controls.js because it is the most involved piece of UI: chips,
// a typed-tag combobox with autocomplete and an explicit "Create…" option, and a separate
// searchable "existing tags" dropdown, all sharing one suggestion popover.
import { buildChoice, buildButton, buildTextField, buildStatus } from "./style-central.js";
import { readAnnotationStatus, writeAnnotation, knownTags } from "./annotation-store.js";

let uid = 0;

// Builds the tags editor inside `panel` for `item`. `token`/`currentGeneration` guard
// against the panel having moved on to a different item (or closed) by the time an async
// read/write resolves. Calls `onSaved()` after each successful write so the caller can
// refresh the marker's content dot. Returns a cleanup function.
export function buildTagsEditor(panel, item, token, currentGeneration, onSaved, filter = null) {
  const zone = document.createElement("div");
  zone.className = "mira-annotation__tag-zone";
  const chips = document.createElement("div");
  chips.className = "mira-annotation__tag-chips";
  const input = buildTextField({variant:"tagEntry", placeholder: "Type a tag and press Enter", label: "Add a tag" });

  if (panel.closest("[data-heading-overlay]")) input.placeholder = "Add a tag to this " + item.kind + ".";
  if (filter) {
    input.placeholder = filter.placeholder;
    input.setAttribute("aria-label",filter.label);
    input.id = "tag-search-" + (++uid);
  }
  // An empty title stops an ancestor's native hover tooltip from showing over the entry.
  input.title = "";
  zone.append(chips, input);
  zone.addEventListener("click", e => { if (e.target === zone || e.target === chips) input.focus(); });

  const existingButton = buildButton("Existing tags", { className: "mira-annotation__existing-tags" });
  existingButton.dataset.localUiTooltip = "Add an existing tag";
  existingButton.setAttribute("aria-label", "Existing tags");
  existingButton.setAttribute("aria-haspopup", "listbox");
  existingButton.setAttribute("aria-expanded", "false");
  existingButton.prepend(buildDropdownChevron());

  const menu = document.createElement("div");
  menu.className = "mira-annotation__suggestions";
  styleActionMenu(menu,"scroll");
  menu.setAttribute("popover", "manual");
  const search = buildTextField({variant:"framed", type: "search", placeholder: "Search tags", label: "Search tags" });
  search.title = "";
  const list = document.createElement("div");
  list.setAttribute("role", "listbox");
  // The enclosing popover already handles outside clicks and Escape. Do not
  // let generic menu enrolment send a second Escape when the input loses hover.
  list.dataset.localUiPointerDismiss = "true";
  list.id = "mira-annotation__tag-options-" + (++uid);
  menu.append(search, list);

  if (!filter?.words) zone.append(existingButton);
  panel.append(zone, menu);

  const syncExisting = () => { existingButton.hidden = !!filter && (filter.words || !filter.knownTags().length); };
  syncExisting();
  let tags = filter?.values || [];
  const field = item?.editNoteTags ? "noteTags" : "tags";
  let revision = 0, error, expectedNote;

  let suggestions = [];
  let highlighted = 0;
  let source = null;

  function save(update) {
    if (filter) { filter.values.splice(0,filter.values.length,...tags);tags=filter.values;onSaved();return; }
    const attempt = ++revision;
    const active = () => currentGeneration() === token && revision === attempt;
    void writeAnnotation(item, { [field]:update, expectedNote }).then(result => {
      if (!active()) return;
      error?.remove(); error = null;
      tags = result[field]; paint(); onSaved();
    }).catch(async () => {
      if (currentGeneration() !== token) return;
      if (!error) {
        error = buildStatus(); error.textContent = "Could not save tags."; panel.prepend(error);
      }
      const status = await readAnnotationStatus(item);
      if (active()) { tags = status[field]; paint(); }
    });
  }
  function closeMenu() {
    if (menu.matches?.(":popover-open")) menu.hidePopover();
    source = null;
    existingButton.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    search.removeAttribute("aria-activedescendant");
  }
  function paint() {
    chips.replaceChildren();
    for (const tag of tags) {
      const chip = document.createElement("span");
      chip.className = "mira-annotation__tag-chip";
      const label = document.createElement("span");
      label.textContent = tag;
      const remove = buildButton("×", { className: "mira-button--chip-remove" });
      remove.setAttribute("aria-label", "Remove " + tag);
      remove.onclick = () => { tags = tags.filter(t => t !== tag); paint(); save(current=>current.filter(t=>t!==tag)); input.focus(); };
      chip.append(label, remove);
      chips.append(chip);
    }
  }
  function commit(name) {
    if (input.readOnly) return;
    const clean = (name || "").trim();
    if (!clean || clean.includes(",")) return;
    if (filter?.words && filter.adopt?.(clean)) { input.value = ""; closeMenu(); input.focus(); return; }
    const match = (filter?.knownTags || knownTags)().find(t => t.toLocaleLowerCase() === clean.toLocaleLowerCase());
    const value = match || clean;
    if (!tags.some(t => t.toLocaleLowerCase() === value.toLocaleLowerCase())) tags = [...tags, value];
    input.value = ""; search.value = "";
    if (filter?.words) filter.draft?.("");
    else if (filter) filter.query?.("");
    closeMenu(); paint(); save(current=>[...current,value]); input.focus();
  }
  function position() {
    if (!source || typeof window === "undefined") return;
    const anchor = source === search ? existingButton : input;
    const rect = anchor.getBoundingClientRect();
    const width = filter ? menu.offsetWidth : Math.min(290, window.innerWidth - 24);
    if (!filter) menu.style.width = width + "px";
    menu.style.left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left)) + "px";
    const below = rect.bottom + 5, above = rect.top - menu.offsetHeight - 5;
    menu.style.top = (window.innerHeight - rect.bottom < menu.offsetHeight + 14 && rect.top > menu.offsetHeight + 10 ? above : below) + "px";
  }
  function highlight(index) {
    highlighted = index;
    [...list.children].forEach((node, i) => node.setAttribute("aria-selected", String(i === highlighted)));
    const current = list.children[highlighted];
    if (current) { source?.setAttribute("aria-activedescendant", current.id); current.scrollIntoView?.({ block: "nearest" }); }
  }
  function present(field) {
    const raw = field.value;
    const query = raw.trim().toLocaleLowerCase();
    const typing = field === input;
    if (filter?.words) { if (field === input) filter.draft?.(raw); return; }
    if (filter && typing) filter.query?.(raw);
    const known = (filter?.knownTags || knownTags)();
    const matches = known
      .filter(name => !tags.some(t => t.toLocaleLowerCase() === name.toLocaleLowerCase()) &&
        (typing ? name.toLocaleLowerCase().startsWith(query) : name.toLocaleLowerCase().includes(query)))
      .sort((a, b) => a.localeCompare(b));
    const exact = known.some(name => name.toLocaleLowerCase() === query);
    if (typing && (!query || exact)) { closeMenu(); return; }
    source = field;
    search.hidden = typing;
    list.replaceChildren();
    suggestions = matches.slice();
    // Explicit "Create …" alternative: always offered while typing unless the text already
    // matches an existing tag exactly (case-insensitive) or contains a comma.
    if (typing && (!filter || filter.allowNew) && raw.trim() && !raw.includes(",")) suggestions.push(raw.trim());
    suggestions.forEach((name, index) => {
      const isCreate = typing && index >= matches.length;
      const option = dropdownItem(isCreate ? "Create “" + name + "”" : name);
      option.id = list.id + "-" + index;

      styleActionMenuItem(option);
      option.tabIndex = -1;
      option.onmousedown = e => e.preventDefault();
      option.onclick = () => commit(name);
      list.append(option);
    });
    if (!suggestions.length) {
      list.append(menuHeading("No matches.","Try a different search."));
    }
    if (!menu.matches?.(":popover-open")) menu.showPopover?.();
    existingButton.setAttribute("aria-expanded", String(!typing));
    list.scrollTop = 0;
    position();
    highlight(0);
    if (!typing) search.focus();
  }
  for (const field of [input, search]) {
    field.setAttribute("aria-controls", list.id);
    field.setAttribute("aria-autocomplete", "list");
    field.addEventListener("input", () => present(field));
    field.addEventListener("keydown", e => {
      if (e.isComposing) return;
      if (e.key === "Escape" && source) { e.preventDefault(); e.stopPropagation(); closeMenu(); input.focus(); return; }
      if (e.key === "Enter" || (filter && e.key === ",")) {
        e.preventDefault();
        // On Enter: a highlighted suggestion from the open menu wins; otherwise fall back to
        // committing the typed text itself as a create. A tag filter only takes a whole existing tag.
        let name = source === field ? suggestions[highlighted] : (field === input ? input.value : null);
        if (filter && !filter.allowNew && !filter.words && source !== field && name &&
          !filter.knownTags().some(t => t.toLocaleLowerCase() === name.trim().toLocaleLowerCase())) name = null;
        if (name) commit(name);
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!source) { search.value = ""; present(search); }
        else if (suggestions.length) highlight((highlighted + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
      }
    });
  }
  existingButton.onclick = () => { if (source === search) { closeMenu(); input.focus(); } else { search.value = ""; present(search); } };
  const onPointerDown = e => { if (!panel.contains(e.target) && !menu.contains(e.target) && !existingButton.contains(e.target)) closeMenu(); };
  document.addEventListener("pointerdown", onPointerDown);
  const onWindowResize = () => position();
  window.addEventListener?.("resize", onWindowResize);

  if (filter) {
    filter.paint=paint;
    filter.sync=syncExisting;
    filter.clear=()=>{input.value="";search.value="";closeMenu();};
  } else {
    input.readOnly = true;
    existingButton.disabled = true;
    readAnnotationStatus(item).then(status => {
      if (currentGeneration() !== token) return;
      if (item.editNoteTags) expectedNote = {value:status.note};
      input.readOnly = false;
      existingButton.disabled = false;
      if (status.stale) {
        const warning = buildStatus({tone:"muted"});
        warning.textContent = "This item changed since it was annotated. Your note and tags are kept, but review them.";
        panel.prepend(warning);
      }
      tags = status[field];
      paint();
      if (!panel.dataset?.restored) input.focus();
    });
  }

  return () => {
    closeMenu();
    document.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener?.("resize", onWindowResize);
  };
}

// Paired saved-tag and temporary-word fields share the editor, not annotation storage.
export function buildTagFilters({signal,knownTags,tagFilter,wordFilter,change,onQuery,onDraft,onAdopt}) {
  const sameTag = (a,b)=>a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
  function filterColumn(placeholder, existing) {
    const root = document.createElement("div");
    root.className = "mira-stack mira-stack--compact";
    const filter = {knownTags,values:existing ? tagFilter : wordFilter, words:!existing, label:placeholder, placeholder};
    if (!existing) {
      filter.draft = onDraft;
      filter.adopt = name => {
        const saved = knownTags().find(t=>sameTag(t,name));
        if (!saved) return false;
        const duplicate = tagFilter.some(t=>sameTag(t,saved));
        if (!duplicate) tagFilter.push(saved);
        tagColumn.clear(); tagColumn.paint();
        onAdopt("“" + saved + "” is an existing tag. " + (duplicate ? "Already filtering by this tag." : "Using the saved tag filter."));
        return true;
      };
    } else filter.query = onQuery;
    const dispose = buildTagsEditor(root,null,0,()=>0,change,filter);
    signal.addEventListener("abort",dispose,{once:true});
    return {root,paint:filter.paint,clear:filter.clear,sync:filter.sync};
  }

  const tagColumn = filterColumn("Filter by tag(s)", true);
  const wordColumn = filterColumn("Try new tag(s)", false);
  return {tagColumn,wordColumn};
}

export function buildNotesFilter(change) {
  const includeChoice = buildChoice({flush:true});
  includeChoice.onchange = change;
  const includeLabel = document.createElement("label");
  includeLabel.className = "mira-stack mira-stack--flow local-ui-review-include mira-review__include";
  includeLabel.append("Include notes", includeChoice);
  includeLabel.dataset.localUiTooltip = "Include notes and their tags in the search.";
  return {includeLabel, enabled: () => includeChoice.checked, syncInclude(items) {
    const available = items.some(item=>item.kind==="note");
    includeLabel.hidden = !available;
    if (!available) includeChoice.checked = false;
  }};
}
