import { expandTaggedThreads, projectEvidence, resolveEvidence } from "./project-review-reports.js";
import {buildTagFilters} from "./annotation-tags.js";
import {buildMenuButton} from "./control-menu-button.js";
import {positionRowMenu} from "./control-action-menu.js";
import {styleActionButton} from "./control-button.js";
import { reflectBulkChoice, buildButton, buildChoice, buildColumnRow, buildDropdownChevron, buildHeading, buildList, buildListRow,
  buildStatus, buildTextField, styleActionMenu } from "./style-central.js";
import { ANNOTATIONS_CHANGED_EVENT, noteItem, readAnnotation as readAnnotationRecord, writeAnnotation as writeAnnotationRecord, knownTags as knownTagNames } from "./annotation-controls.js";

function displayName(item) {
  return item.name ?? ((item.thread || "Thread") + " — " + (item.speaker || "You"));
}
function displayKind(item) {
  return item.kind ? item.kind[0].toUpperCase() + item.kind.slice(1) : "Thread";
}
function evidenceText(item) { return item.text || item.name || ""; }
function fold(value) { return (value || "").trim().toLocaleLowerCase(); }
function sameTag(a, b) { return fold(a) === fold(b); }

// Project Tags lets an owner search, bulk-apply and rename/delete across every taggable item
// reviewSources() hands back for the project, reusing the same annotation records as in-chat tags.
// A saved workspace passes context={ownerKind,label}; its own heading is never bulk-written or text-searched.
export async function showProjectTags({host, signal, items, visitItem, openEvidenceFor, showAppMessage, context,
  readAnnotation = readAnnotationRecord, writeAnnotation = writeAnnotationRecord, knownTags = knownTagNames}) {
  const owner = context?.ownerKind || "project";
  const annotations = new Map();
  await Promise.all(items.map(async item => {
    annotations.set(item.id, (await readAnnotation(item)) || {tags:[], note:"", noteTags:[]});
  }));
  if (signal.aborted) return;
  // Group thread results without collapsing individual annotation or citation identities.
  const messages = new Map(), checks = new Map();
  for (const item of items) if (!item.kind && item.threadId) {
    if (!messages.has(item.threadId)) messages.set(item.threadId,[]);
    messages.get(item.threadId).push(item);
  }
  const tagFilter = [], wordFilter = [];
  let matchAll = true, includeNotes = false, status = "", results = [];
  const picks = new Set(), expanded = new Set();
  let searchRequest, reportRequest;
  let sourceHits = new Map();

  function criteria() { return [...tagFilter, ...wordFilter]; }
  const scope = (notes=includeNotes)=>items.filter(item=>(item.kind || !item.threadId) && (notes || item.kind !== "note"));
  function parts(item) {
    return item.kind==="thread" ? [item,...(messages.get(item.record?.id) || [])] : [item];
  }
  function tagged(item,tag) {
    const data = annotations.get(item.id);
    return !data?.stale && data?.tags.some(t=>sameTag(t,tag));
  }
  function contains(item,word) {
    return item.kind!==owner && fold(evidenceText(item)).includes(fold(word));
  }
  function matches(item) {
    const group = parts(item);
    const tests = [
      ...tagFilter.map(term=>()=>group.some(p=>tagged(p,term))),
      ...wordFilter.map(term=>()=>group.some(p=>contains(p,term)) ||
        (item.kind!==owner && fold(item.name).includes(fold(term))))
    ];
    return matchAll ? tests.every(test=>test()) : tests.some(test=>test());
  }
  function matchingParts(item,terms=criteria().length ? tagFilter : [...expanded]) {
    if (item.kind!=="thread") return [item];
    return parts(item).filter(p=>terms.some(tag=>tagged(p,tag)) || wordFilter.some(word=>contains(p,word)));
  }
  const membersFor = (tag,notes=includeNotes)=>scope(notes).filter(item=>parts(item).some(p=>tagged(p,tag)));
  const taggedParts = (members,tag)=>members.flatMap(parts).filter(p=>tagged(p,tag));
  function change() { status=""; picks.clear(); refresh(); }

  let draft = "", query = "";
  const savedTag = name => knownTags().find(t=>sameTag(t,name));
  function draftNotice() {
    const saved = draft.trim() && savedTag(draft);
    if (!saved) return "";
    return "“" + saved + "” is an existing tag. " +
      (tagFilter.some(t=>sameTag(t,saved)) ? "Already filtering by this tag." : "Press Enter or comma to filter by it.");
  }
  const idleMessage = () => status || draftNotice() ||
    (wordFilter.length ? "Temporary search. Nothing is tagged unless you choose Apply tags." : "");

  const panel = document.createElement("section");
  panel.className = "local-ui-model-panel mira-stack mira-stack--editor local-ui-review-panel";
  host.setAttribute("aria-label", "Tags");

  const {tagColumn,wordColumn} = buildTagFilters({signal,knownTags,tagFilter,wordFilter,change,
    onQuery:value=>{ query = value; change(); },
    onDraft:value=>{ draft = value; status = ""; message.textContent = idleMessage(); syncReset(); },
    onAdopt:notice=>{ draft = ""; query = ""; picks.clear(); status = notice; refresh(); }
  });
  const queryRow = document.createElement("div"); queryRow.className = "mira-stack mira-stack--columns mira-stack--sections local-ui-review-query";
  queryRow.append(tagColumn.root, wordColumn.root);

  const matchAllChoice = buildChoice({type:"radio", surface:"native", attributes:{name:"report-match"}});
  const matchAnyChoice = buildChoice({type:"radio", surface:"native", attributes:{name:"report-match"}});
  matchAllChoice.checked = true;
  matchAllChoice.onchange = matchAnyChoice.onchange = () => { matchAll = matchAllChoice.checked; change(); };
  function radioLabel(input, text) { const label = document.createElement("label"); label.className = "mira-stack mira-stack--flow"; label.append(input, " " + text); return label; }
  const matchCaption = buildStatus({tone:"muted", tag:"span", collapse:true}); matchCaption.textContent = "Match:";
  const matchRow = document.createElement("div"); matchRow.className = "mira-stack mira-stack--flow local-ui-review-match";
  matchRow.append(matchCaption, radioLabel(matchAllChoice, "All"), radioLabel(matchAnyChoice, "Any"));

  const includeChoice = buildChoice({surface:"native"});
  includeChoice.onchange = () => { includeNotes = includeChoice.checked; change(); };
  const includeLabel = document.createElement("label"); includeLabel.className = "mira-stack mira-stack--flow"; includeLabel.append(includeChoice, " Include notes");

  const reset = styleActionButton(buildButton("Clear"), "text");
  reset.onclick = () => {
    tagFilter.length = 0; wordFilter.length = 0; tagColumn.clear(); wordColumn.clear(); tagColumn.paint(); wordColumn.paint();
    draft = ""; query = ""; expanded.clear(); matchAll = true; matchAllChoice.checked = true; matchAnyChoice.checked = false;
    status = ""; picks.clear(); refresh();
  };
  function syncReset() { reset.hidden = !(tagFilter.length || wordFilter.length || query || draft || status); }
  const controlsRow = document.createElement("div"); controlsRow.className = "mira-stack mira-stack--flow local-ui-review-controls mira-divider mira-divider--full";
  controlsRow.append(tagColumn.browse, includeLabel, matchRow, reset);

  const selectAll = buildChoice({surface:"native"});
  const selectAllLabel = document.createElement("label"); selectAllLabel.className = "mira-stack mira-stack--flow local-ui-review-select-all";
  selectAllLabel.append(selectAll, " Select all");
  const total = buildStatus({tone:"muted", tag:"span", collapse:true});
  const apply = buildButton("Apply tags…", {type:null, variant:"action"});
  const report = buildButton("Build report…", {type:null, variant:"primary"});
  const commandsRow = document.createElement("div"); commandsRow.className = "mira-stack mira-stack--flow local-ui-review-commands";
  const selection = document.createElement("div"), actions = document.createElement("div");
  selection.className = actions.className = "mira-stack mira-stack--flow";
  selection.append(selectAllLabel, total);
  actions.append(apply, report);
  commandsRow.append(selection, actions);

  const message = buildStatus({collapse:true});
  const confirmHost = document.createElement("div"); confirmHost.className = "local-ui-review-confirm";
  const list = buildList({scroll:"tall", dense:true, className:"local-ui-review-results"});

  panel.append(queryRow, controlsRow, commandsRow, message, confirmHost, list);
  host.replaceChildren(panel);

  document.addEventListener?.(ANNOTATIONS_CHANGED_EVENT, ({detail})=>{
    if (signal.aborted) return;
    const owner = items.find(item=>item.id===detail.id);
    if (!owner) return;
    annotations.set(owner.id,detail);
    const note = noteItem(owner,detail.note);
    items = items.filter(item=>item.id!==note.id);
    if (!detail.stale && detail.note.trim()) {
      items.push(note);
      annotations.set(note.id,{tags:detail.noteTags});
    }
    picks.clear(); confirmHost.replaceChildren();
    includeChoice.disabled = !items.some(item=>item.kind==="note");
    if (criteria().length) renderFiltered(); else renderBrowse();
  },{signal});

  function resultRow(item,terms) {
    const matching = matchingParts(item,terms);
    const row = buildColumnRow({className:"mira-row--evidence"});
    row.classList.add("local-ui-review-row", "mira-stack--inset");
    const check = buildChoice({surface:"native"});
    check.setAttribute("aria-label", "Select " + displayName(item));
    checks.set(check,item.id);
    check.onchange = () => { if (check.checked) picks.add(item.id); else picks.delete(item.id); sync(); };
    const label = document.createElement("label"); label.className = "mira-stack mira-stack--flow"; label.append(check, " " + displayName(item));
    const kind = buildStatus({tone:"muted", tag:"span", collapse:true}); kind.textContent = displayKind(item);
    row.append(label, kind);
    if (visitItem) {
      const open = styleActionButton(buildButton("Open"),"text");
      open.onclick = () => visitItem(matching[0] || item);
      row.append(open);
    }
    const stale = matching.some(part=>annotations.get(part.id)?.stale);
    const context = terms === undefined || item.kind === "note" ? matching.map(evidenceText).join(" · ").slice(0,160) : "";
    const text = (stale ? "This item changed since it was annotated. Your note and tags are kept, but review them. " : "") + context;
    if (text) {
      const snippet = buildStatus({tone:"muted", collapse:true}); snippet.textContent = text.trim();
      row.append(snippet);
    }
    return row;
  }

  function tagMenu(tag) {
    const button = buildMenuButton({surface:"thread",label:"Manage "+tag});
    button.setAttribute("aria-label", "Manage " + tag);
    button.setAttribute("aria-haspopup", "menu"); button.setAttribute("aria-expanded", "false");
    const menu = document.createElement("div"); menu.setAttribute("role", "menu"); menu.popover = "auto";
    const rename = buildButton("Rename", {type:null}); rename.setAttribute("role", "menuitem");
    const remove = buildButton("Delete", {type:null}); remove.setAttribute("role", "menuitem");
    rename.onclick = () => { menu.hidePopover(); renameTag(tag); };
    remove.onclick = () => { menu.hidePopover(); confirmDeleteTag(tag, membersFor(tag,true)); };
    menu.append(rename, remove); styleActionMenu(menu);
    button.onclick = () => {
      menu.showPopover();
      positionRowMenu(button,menu);
      rename.focus();
      button.setAttribute("aria-expanded", "true");
    };
    menu.onkeydown = event => { if (event.key === "Escape") { event.stopPropagation(); menu.hidePopover(); button.focus(); } };
    menu.ontoggle = () => button.setAttribute("aria-expanded", String(menu.matches(":popover-open")));
    return [button, menu];
  }

  async function renameItems(matching, next) {
    await Promise.all(matching.map(async item => {
      signal.throwIfAborted();
      // Send the operation, not a pane snapshot, through the per-item queue.
      await writeAnnotation(item, {tags:next});
      annotations.set(item.id, await readAnnotation(item));
    }));
  }
  function renameTag(tag) {
    const field = buildTextField({variant:"framed",label:"Tag name", placeholder:"Tag name"}); field.value = tag;
    field.oninput = () => field.setCustomValidity("");
    const title = buildHeading("section"); title.textContent = "Rename tag";
    const cancel = buildButton("Cancel", {type:null, variant:"action"});
    const save = buildButton("Save", {type:null, variant:"primary"});
    save.onclick = async () => {
      const value = field.value.trim();
      if (!value || value.includes(",") || knownTags().some(known => !sameTag(known, tag) && sameTag(known, value))) {
        field.setCustomValidity("Use a unique tag without commas."); field.reportValidity(); return;
      }
      save.disabled = true;
      try {
        const matching = taggedParts(membersFor(tag,true),tag);
        await renameItems(matching, tags => tags.map(t => sameTag(t, tag) ? value : t));
        confirmHost.replaceChildren();
        if (expanded.delete(tag)) expanded.add(value);
        status = "Renamed “" + tag + "” to “" + value + "”."; refresh();
      } catch { await showAppMessage("This tag could not be renamed on this device."); }
      finally { save.disabled = false; }
    };
    cancel.onclick = () => confirmHost.replaceChildren();
    const actions = document.createElement("div"); actions.className = "mira-dialog-actions local-ui-dialog-actions"; actions.append(cancel, save);
    confirmHost.replaceChildren(title, field, actions); field.focus(); field.select();
  }
  function confirmDeleteTag(tag, members) {
    const title = buildHeading("section"); title.textContent = "Delete tag";
    const note = document.createElement("p");
    note.textContent = "Remove “" + tag + "” from " + members.length + " " + (members.length === 1 ? "item" : "items") + "? Notes and passages will stay.";
    const cancel = buildButton("Cancel", {type:null, variant:"action"});
    const remove = buildButton("Delete", {type:null, variant:"primary"});
    remove.onclick = async () => {
      remove.disabled = true;
      try {
        await renameItems(taggedParts(members,tag), tags => tags.filter(t => !sameTag(t, tag)));
        confirmHost.replaceChildren(); expanded.delete(tag);
        status = "Removed “" + tag + "”."; refresh();
      } catch { await showAppMessage("This tag could not be removed on this device."); }
      finally { remove.disabled = false; }
    };
    cancel.onclick = () => confirmHost.replaceChildren();
    const actions = document.createElement("div"); actions.className = "mira-dialog-actions local-ui-dialog-actions"; actions.append(cancel, remove);
    confirmHost.replaceChildren(title, note, actions);
  }

  function confirmApply(chosen) {
    const terms = [...wordFilter];
    const title = buildHeading("section"); title.textContent = "Apply tags permanently?";
    const summary = document.createElement("p");
    summary.textContent = "Add " + terms.map(term => "“" + term + "”").join(", ") + " to these items?";
    const names = chosen.map(item => { const line = buildStatus({tone:"muted", collapse:true}); line.textContent = displayKind(item) + " · " + displayName(item); return line; });
    const cancel = buildButton("Cancel", {type:null, variant:"action"});
    const confirm = buildButton("Apply tags", {type:null, variant:"primary"});
    confirm.onclick = async () => {
      confirm.disabled = true;
      try {
        await renameItems(chosen, tags => {
          const merged = [...tags];
          for (const term of terms) if (!merged.some(t => sameTag(t, term))) merged.push(term);
          return merged;
        });
        confirmHost.replaceChildren();
        tagFilter.length = 0; wordFilter.length = 0; tagColumn.clear(); wordColumn.clear(); tagColumn.paint(); wordColumn.paint();
        draft = ""; query = "";
        expanded.clear();
        for (const term of terms) expanded.add(savedTag(term) || term);
        status = "Tags applied to " + chosen.length + " " + (chosen.length === 1 ? "item." : "items.");
        picks.clear(); refresh();
      } catch { await showAppMessage("These tags could not be saved on this device."); }
      finally { confirm.disabled = false; }
    };
    cancel.onclick = () => confirmHost.replaceChildren();
    const actions = document.createElement("div"); actions.className = "mira-dialog-actions local-ui-dialog-actions"; actions.append(cancel, confirm);
    confirmHost.replaceChildren(title, summary, ...names, actions);
  }

  function renderBrowse() {
    list.replaceChildren(); checks.clear();
    const union = new Map();
    for (const tag of [...knownTags()].sort((a,b)=>a.localeCompare(b))) {
      if (!fold(tag).startsWith(fold(query))) continue;
      const members = membersFor(tag);
      if (!members.length && !membersFor(tag,true).length) continue;
      const row = buildListRow("review");
      const label = document.createElement("span");
      const open = expanded.has(tag);
      const toggle = buildButton(tag, {variant:"thread",className:"mira-stack mira-stack--flow"});
      toggle.prepend(buildDropdownChevron(!open));
      toggle.setAttribute("aria-expanded", String(open));
      toggle.onclick = () => { if (expanded.has(tag)) expanded.delete(tag); else expanded.add(tag); renderBrowse(); };
      const count = buildStatus({tone:"muted", tag:"span", collapse:true});
      count.textContent = members.length + " " + (members.length === 1 ? "item" : "items");
      const [menuButton, menu] = tagMenu(tag);
      label.className = "mira-card__label"; label.append(toggle); row.append(label, count, menuButton, menu); list.append(row);
      if (open) for (const item of members) { union.set(item.id,item); list.append(resultRow(item,[tag])); }
    }
    results = [...union.values()];
    if (!list.childElementCount) {
      const empty = buildStatus({tone:"muted", collapse:true});
      empty.textContent = query.trim() ? "No tag names match. Try a word or phrase on the right." : "No tags yet. Use the fields above to search and apply tags.";
      list.append(empty);
    }
    sync();
  }
  function renderFiltered() {
    list.replaceChildren(); checks.clear();
    results = scope().map(item=>sourceHits.get(item.id) || item).filter(matches);
    const header = buildListRow("stagedSource");
    header.textContent = results.length + " matching " + (results.length === 1 ? "item" : "items");
    list.append(header);
    for (const item of results) list.append(resultRow(item));
    if (!results.length) {
      const empty = buildStatus({tone:"muted", collapse:true});
      empty.textContent = "Try another term or change the filter.";
      list.append(empty);
    }
    sync();
  }
  function sync() {
    reportRequest?.abort();
    if (message.textContent === "Reading selected documents…") message.textContent = "";
    const chosen = results.filter(item => picks.has(item.id));
    for (const id of picks) if (!chosen.some(item=>item.id===id)) picks.delete(id);
    for (const [check,id] of checks) check.checked = picks.has(id);
    selectAllLabel.hidden = results.length < 2;
    selectAllLabel.lastChild.textContent = " " + reflectBulkChoice(selectAll, chosen.length, results.length);
    total.textContent = "(" + chosen.length + " selected)";
    report.disabled = !chosen.length;
    apply.hidden = !wordFilter.length;
    apply.disabled = !chosen.length || !wordFilter.length || chosen.some(item=>item.kind===owner);
  }
  async function refresh() {
    searchRequest?.abort();
    sourceHits.clear();
    if (signal.aborted) return;
    confirmHost.replaceChildren();
    matchRow.hidden = criteria().length < 2;
    includeChoice.disabled = !items.some(item=>item.kind==="note");
    message.textContent = idleMessage();
    syncReset();
    if (criteria().length) renderFiltered(); else renderBrowse();
    if (!wordFilter.length) return;
    // Tag membership and names are local. Read only files whose contents
    // could change the result, and never publish an obsolete query.
    const pending = scope().filter(item=>item.loadText && !matches(item) &&
      (!matchAll || tagFilter.every(term=>tagged(item,term))));
    if (!pending.length) return;
    searchRequest = new AbortController();
    const request = AbortSignal.any([signal,searchRequest.signal]);
    const caption = message.textContent;
    message.textContent = "Searching documents…";
    try {
      const hits = await resolveEvidence(pending,request);
      if (request.aborted) return;
      sourceHits = new Map(hits.map(item=>[item.id,item]));
      message.textContent = caption + (hits.length < pending.length ? " Some documents couldn’t be read." : "");
      renderFiltered();
    } catch (error) { if (!request.aborted) await showAppMessage(error.message); }
  }

  selectAll.onchange = () => {
    const select = !results.some(item => picks.has(item.id));
    for (const item of results) { if (select) picks.add(item.id); else picks.delete(item.id); }
    sync();
  };
  apply.onclick = () => { if (!apply.disabled) confirmApply(results.filter(item=>picks.has(item.id))); };
  report.onclick = async () => {
    const chosen = results.filter(item => picks.has(item.id));
    if (!chosen.length) return;
    if (chosen.some(item=>item.unavailable)) { message.textContent="One of the selected documents couldn’t be read.";return; }
    let selected = chosen.flatMap(item=>matchingParts(item));
    if (owner==="persona") selected = expandTaggedThreads(selected, messages,
      item=>(criteria().length ? tagFilter : [...expanded]).some(tag=>tagged(item,tag)));
    if (!selected.length) return;
    if (selected.some(item=>item.loadText)) {
      searchRequest?.abort();
      reportRequest?.abort();
      reportRequest = new AbortController();
      const request = AbortSignal.any([signal,reportRequest.signal]);
      report.disabled = true;
      message.textContent = "Reading selected documents…";
      try {
        const fresh = await resolveEvidence(selected,request);
        if (request.aborted) return;
        if (fresh.length !== selected.length) {
          message.textContent = "One of the selected documents couldn’t be read.";
          return;
        }
        if (fresh.some(item=>sourceHits.has(item.id) && item.text !== sourceHits.get(item.id).text)) {
          picks.clear();
          status = "A document changed. Review the evidence before creating a report.";
          return refresh();
        }
        selected = fresh;
      } catch (error) {
        if (!request.aborted) await showAppMessage(error.message);
        return;
      } finally { if (!request.aborted) report.disabled = false; }
    }
    const notes = selected.filter(item=>item.parentItem);
    if (notes.length) {
      reportRequest?.abort();
      reportRequest = new AbortController();
      const request = AbortSignal.any([signal,reportRequest.signal]);
      const states = await Promise.all(notes.map(item=>readAnnotation(item)));
      if (request.aborted) return;
      if (states.some(state=>state.stale)) {
        picks.clear(); status = "Selection changed. Create the report again."; return refresh();
      }
    }
    const passages = selected.map((item,i)=>({...projectEvidence(item),number:i+1}));
    openEvidenceFor(criteria().length ? criteria().join(" · ") : context?.label || "Project evidence", passages);
  };
  refresh();
}
