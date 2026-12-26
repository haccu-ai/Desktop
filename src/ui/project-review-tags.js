import { projectEvidence, resolveEvidence } from "./project-review-reports.js";
import {buildNotesFilter,buildTagFilters} from "./annotation-tags.js";
import { buildHeading, buildButton, buildChoice, buildDropdownChevron, buildList, buildListRow, buildStatus } from "./style-central.js";
import { ANNOTATIONS_CHANGED_EVENT, noteItem, readAnnotation as readAnnotationRecord, writeAnnotation as writeAnnotationRecord, knownTags as knownTagNames } from "./annotation-controls.js";
import { SECTIONS, groupHits, matchedTerms, mergeGroups, relatedNotes, reportPassages, threadIndex } from "./review-tag-groups.js";
import { buildSection } from "./review-tag-sections.js";
import { buildTagRow } from "./review-tag-rows.js";
import { createTagCommands, fold, sameTag } from "./review-tag-commands.js";

function displayName(item) {
  return item.name ?? ((item.thread || "Thread") + " — " + (item.speaker || "You"));
}
function displayKind(item) {
  return item.kind ? item.kind[0].toUpperCase() + item.kind.slice(1) : "Thread";
}
function evidenceText(item) { return item.text || item.name || ""; }

// Project Tags lets an owner search, bulk-apply and rename/delete across every taggable item
// reviewSources() hands back for the project, reusing the same annotation records as in-chat tags.
// A saved workspace passes context={ownerKind,label}; its own heading is never bulk-written or text-searched.
// Optional callbacks: peekItem(parent, matches, terms), shareItems(rows), createHouseSelect(select, variant).
export async function showProjectTags({initialTag, host, signal, items, visitItem, peekItem, shareItems, createHouseSelect, openEvidenceFor, showAppMessage, context,
  readAnnotation = readAnnotationRecord, writeAnnotation = writeAnnotationRecord, knownTags = knownTagNames}) {
  const owner = context?.ownerKind || "project";
  const annotations = new Map();
  await Promise.all(items.map(async item => {
    annotations.set(item.id, (await readAnnotation(item)) || {tags:[], note:"", noteTags:[]});
  }));
  if (signal.aborted) return;
  // Group thread results without collapsing individual annotation or citation identities.
  const messages = new Map(), checks = new Map(), masters = [];
  for (const item of items) if (!item.kind && item.threadId) {
    if (!messages.has(item.threadId)) messages.set(item.threadId,[]);
    messages.get(item.threadId).push(item);
  }
  const tagFilter = initialTag ? [initialTag] : [], wordFilter = [];
  const order = {thread:"updated", source:"updated"};
  let matchAll = true, status = "", results = [];
  const picks = new Set(), expanded = new Set();
  let searchRequest, reportRequest;
  let sourceHits = new Map();

  function criteria() { return [...tagFilter, ...wordFilter]; }
  const termsNow = () => criteria().length ? criteria() : [...expanded];
  const scope = (notes=includeNotes())=>items.filter(item=>(item.kind || !item.threadId) && (notes || item.kind !== "note"));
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
  function hasTerm(part,term,viaName) {
    const word = wordFilter.some(w=>sameTag(w,term));
    if (viaName) return word && part.kind!==owner && fold(part.name).includes(fold(term));
    return tagged(part,term) || (word && contains(part,term));
  }
  const membersFor = (tag,notes=includeNotes())=>scope(notes).filter(item=>parts(item).some(p=>tagged(p,tag)));
  const taggedParts = (members,tag)=>members.flatMap(parts).filter(p=>tagged(p,tag));
  const passagesFor = groups => reportPassages(groups.flatMap(group=>group.parts), {messages, persona:owner==="persona",
    headingMatches:item=>(criteria().length ? tagFilter : [...expanded]).some(tag=>tagged(item,tag))});
  const makeGroups = (hits,terms) => groupHits(hits, item=>matchingParts(item,terms), threadIndex(items), displayName);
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
  panel.className = "local-ui-model-panel mira-stack mira-stack--editor local-ui-review-panel local-ui-review-panel--tags mira-review--tags";
  host.setAttribute("aria-label", "Tags");

  const {tagColumn,wordColumn} = buildTagFilters({signal,knownTags,tagFilter,wordFilter,change,
    onQuery:value=>{ query = value; change(); },
    onDraft:value=>{ draft = value; status = ""; message.textContent = idleMessage(); },
    onAdopt:notice=>{ draft = ""; query = ""; picks.clear(); status = notice; refresh(); }
  });
  if (initialTag) tagColumn.paint();
  const apply = buildButton("Apply tags…", {type:null, variant:"action"});
  apply.title = "auto-tag selected threads and sources. this action cannot be undone.";
  const queryRow = document.createElement("div"); queryRow.className = "mira-form-columns local-ui-review-query";
  queryRow.append(tagColumn.root, wordColumn.root);

  const matchAllChoice = buildChoice({type:"radio", surface:"native", attributes:{name:"report-match"}});
  const matchAnyChoice = buildChoice({type:"radio", surface:"native", attributes:{name:"report-match"}});
  matchAllChoice.checked = true;
  matchAllChoice.onchange = matchAnyChoice.onchange = () => { matchAll = matchAllChoice.checked; change(); };
  function radioLabel(input, text) { const label = document.createElement("label"); label.className = "mira-stack mira-stack--flow"; label.append(input, " " + text); return label; }
  const matchCaption = document.createElement("span"); matchCaption.textContent = "Match:";
  const matchRow = document.createElement("div"); matchRow.className = "mira-stack mira-stack--flow local-ui-review-match mira-review__match";
  matchRow.append(matchCaption, radioLabel(matchAllChoice, "All"), radioLabel(matchAnyChoice, "Any"));

  const {includeLabel,enabled:includeNotes,syncInclude} = buildNotesFilter(()=>{
    // Notes are local. Keep document hits and let sync prune only cards that disappear.
    confirmHost.replaceChildren();
    renderCurrent();
  });
  const total = buildStatus({tone:"muted", tag:"span", collapse:true});
  const selection = document.createElement("div"); selection.className = "mira-stack mira-stack--flow";
  selection.append(matchRow, total);
  const controlsRow = document.createElement("div"); controlsRow.className = "mira-form-columns local-ui-review-tag-options mira-review__options";
  controlsRow.append(selection, includeLabel);

  const report = buildButton("Build report", {type:null, variant:"primary"});
  report.setAttribute("aria-label","Build report");
  report.classList.add("mira-tooltip--below-end");
  report.dataset.localUiTooltip="Choose what to include in your report.";
  const heading = buildHeading("page"); heading.tabIndex = -1; heading.textContent = "Manage tags";
  const actions = document.createElement("div"); actions.className = "mira-stack mira-stack--flow";
  actions.append(apply, report);
  const commandsRow = document.createElement("div"); commandsRow.className = "mira-review-heading";
  commandsRow.append(heading, actions);
  const band = document.createElement("div"); band.className = "mira-stack mira-stack--editor mira-form-band";
  band.append(queryRow, controlsRow);

  const message = buildStatus({collapse:true});
  const confirmHost = document.createElement("div"); confirmHost.className = "local-ui-review-confirm";
  const list = buildList({scroll:"tall", dense:true, className:"local-ui-review-results mira-review__results"});

  panel.append(commandsRow, band, message, confirmHost, list);
  host.replaceChildren(panel);

  const commands = createTagCommands({signal, confirmHost, annotations, knownTags, readAnnotation, writeAnnotation, showAppMessage,
    membersFor, taggedParts, displayName, displayKind,
    forget: tag => expanded.delete(tag),
    done: (text, update) => { confirmHost.replaceChildren(); update?.(); status = text; refresh(); },
    applied: (terms, count) => {
      confirmHost.replaceChildren();
      tagFilter.length = 0; wordFilter.length = 0; tagColumn.clear(); wordColumn.clear(); tagColumn.paint(); wordColumn.paint();
      draft = ""; query = ""; expanded.clear();
      for (const term of terms) expanded.add(savedTag(term) || term);
      status = "Tags applied to " + count + " " + (count === 1 ? "item." : "items.");
      picks.clear(); refresh();
    }});

  function renderCurrent() {
    const offset = list.scrollTop;
    if (criteria().length) renderFiltered(); else renderBrowse();
    list.scrollTop = offset;
  }
  // Refresh only what the write touched: the scoped list, known tags and matches. Filters and unrelated picks survive.
  document.addEventListener?.(ANNOTATIONS_CHANGED_EVENT, ({detail})=>{
    if (signal.aborted) return;
    const changed = items.find(item=>item.id===detail.id);
    if (!changed) return;
    annotations.set(changed.id,detail);
    const note = noteItem(changed,detail.note);
    items = items.filter(item=>item.id!==note.id);
    if (!detail.stale && detail.note.trim()) {
      items.push(note);
      annotations.set(note.id,{tags:detail.noteTags});
    }
    confirmHost.replaceChildren();
    syncInclude(items); tagColumn.sync();
    renderCurrent();
  },{signal});

  const registerCheck = (check,id) => checks.set(check,id);
  function rowEnv(terms) {
    const shown = group => terms ?? termsNow();
    return {
      selected: id=>picks.has(id),
      toggle: (id,on)=>{ if (on) picks.add(id); else picks.delete(id); sync(); },
      peek: group=>{
        if (peekItem) peekItem(group.parent, group.parts, shown(group));
        else visitItem?.(group.parts[0] || group.parent);
      },
      open: visitItem && (group=>visitItem(group.parts[0] || group.parent)),
      build: group=>buildReport([group]),
      share: shareItems && (group=>{
        const rows = passagesFor([group]);
        if (rows.length) shareItems(rows); else message.textContent = "No authorised passages to share.";
      }),
      stale: group=>group.parts.some(part=>annotations.get(part.id)?.stale),
      hover: group=>matchedTerms(group, shown(group), hasTerm, includeNotes() ? relatedNotes(items, group.parent, threadIndex(items)) : []).join(", ")
    };
  }

  function renderBrowse() {
    list.replaceChildren(); checks.clear(); masters.length = 0;
    const union = new Map();
    for (const tag of [...knownTags()].sort((a,b)=>a.localeCompare(b))) {
      if (!fold(tag).startsWith(fold(query))) continue;
      const members = membersFor(tag);
      if (!members.length && !membersFor(tag,true).length) continue;
      const groups = makeGroups(members,[tag]);
      const row = buildListRow("review");
      const label = document.createElement("span");
      const open = expanded.has(tag);
      const toggle = buildButton(tag, {variant:"thread",className:"mira-stack mira-stack--flow"});
      toggle.prepend(buildDropdownChevron(!open));
      toggle.setAttribute("aria-expanded", String(open));
      toggle.onclick = () => { if (expanded.has(tag)) expanded.delete(tag); else expanded.add(tag); renderBrowse(); };
      const count = buildStatus({tone:"muted", tag:"span", collapse:true});
      count.textContent = groups.length + " " + (groups.length === 1 ? "item" : "items");
      const [menuButton, menu] = commands.tagMenu(tag, expanded);
      label.className = "mira-card__label"; label.append(toggle); row.append(label, count, menuButton, menu); list.append(row);
      if (open) for (const group of groups) {
        mergeGroups(union, group);
        list.append(buildTagRow(group, rowEnv([tag]), registerCheck));
      }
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
    list.replaceChildren(); checks.clear(); masters.length = 0;
    results = makeGroups(scope().map(item=>sourceHits.get(item.id) || item).filter(matches));
    for (const [key,title] of SECTIONS) {
      const groups = results.filter(group=>group.section===key);
      if (!groups.length) continue;
      const section = buildSection({key, title, groups, order:order[key], picks, createHouseSelect, onSelect:sync,
        onOrder:(section,value)=>{ order[section] = value; renderCurrent(); }});
      masters.push(section.refresh);
      list.append(section.head);
      for (const group of section.rows) list.append(buildTagRow(group, rowEnv(), registerCheck));
    }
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
    const chosen = results.filter(group => picks.has(group.id));
    for (const id of picks) if (!chosen.some(group=>group.id===id)) picks.delete(id);
    for (const [check,id] of checks) check.checked = picks.has(id);
    for (const update of masters) update();
    total.textContent = "(" + chosen.length + " selected)";
    report.disabled = !chosen.length;
    apply.hidden = !wordFilter.length;
    apply.disabled = !chosen.length || !wordFilter.length || chosen.some(group=>group.hits.some(item=>item.kind===owner));
  }
  async function refresh() {
    searchRequest?.abort();
    sourceHits.clear();
    if (signal.aborted) return;
    confirmHost.replaceChildren();
    matchRow.hidden = criteria().length < 2;
    syncInclude(items); tagColumn.sync();
    message.textContent = idleMessage();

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

  apply.onclick = () => {
    if (apply.disabled) return;
    commands.confirmApply(results.filter(group=>picks.has(group.id)).flatMap(group=>group.hits), [...wordFilter]);
  };
  async function buildReport(chosenGroups) {
    if (!chosenGroups.length) return;
    const chosen = chosenGroups.flatMap(group=>group.hits);
    if (chosen.some(item=>item.unavailable)) { message.textContent="One of the selected documents couldn’t be read.";return; }
    let selected = passagesFor(chosenGroups);
    if (!selected.length) { message.textContent = "No authorised passages to include."; return; }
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
      } finally { if (!request.aborted) report.disabled = !results.some(group=>picks.has(group.id)); }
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
    openEvidenceFor(criteria().length ? criteria().join(" · ") : context?.label || "Project evidence", passages,
      {terms:termsNow(), match:matchAll ? "All" : "Any", notes:includeNotes()});
  }
  report.onclick = () => buildReport(results.filter(group=>picks.has(group.id)));
  refresh();
}
