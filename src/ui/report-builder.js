import { searchProject } from "./workspace-search.js";
import { buildDisclosureSummary } from "./control-dropdown.js";
import { buildHeading } from "./control-heading.js";
import { buildButton, buildDialogActions, buildListRow, buildChoice, buildStatus, buildTextField } from "./style-central.js";
import {modelChoices} from "./conference-models.js";
import {reportStorage} from "./report-storage.js";
import {writeAnnotation, noteIsCurrent, ANNOTATIONS_CHANGED_EVENT} from "./annotation-store.js";
import {digest, annotationSignature} from "./annotation-signature.js";
import {editSelectionReport, projectEvidence, projectReportControls, resolveEvidence, showProjectReports} from "./project-review-reports.js";
import {showHeadingTagResults} from "./heading-tag-results.js";
import {showProjectTags} from "./project-review-tags.js";
import {showProjectNotes} from "./project-review-notes.js";
import {reportPassages} from "./report-passages.js";
import {createWorkspaceReports} from "./workspace-reports.js";

export {reportPassages};

export async function showReportBuilder(title, passages, exportSelection, generate, pane, scopeId, threadIds) {
  const store = reportStorage(scopeId,threadIds);
  const controls = pane.onSaved && projectReportControls(pane.saveLabel);
  const draft = pane.draft === undefined ? store.readDraft() : pane.draft;
  passages = passages.map((p,i)=>({...p,number:i+1}));
  await Promise.all(passages.map(async p => {
    if (p.kind==="note" && p.parentItem) p.parentSignature = await annotationSignature(p.parentItem);
    p.signature = await digest(p.text);
    p.annotationSignature = p.kind ? await digest(p.id) : p.signature;
  }));
  if (pane.signal.aborted) return;
  const {host, close, signal} = pane;
  const panel = document.createElement("section");
  panel.className = "local-ui-model-panel mira-stack mira-stack--editor local-ui-review-panel";
  const heading = buildHeading("panel");
  heading.textContent = "Reports";
  host.setAttribute("aria-label",heading.textContent);
  const scope = document.createElement("div");
  scope.textContent = title;
  const target = pane.target;
  const search = buildTextField({variant:"framed",placeholder:"Search passages", label:"Search passages"});
  const list = document.createElement("div");
  list.className = "local-ui-report-passages mira-stack mira-stack--editor";
  const selected = new Set(pane.preselect ? passages : []);
  const ask = (task, items) => generate(task, items, signal);
  const {row:actions,cancel} = buildDialogActions("Cancel");
  actions.classList.add("mira-dialog-actions--end");
  cancel.onclick = close;
  const accept = buildButton("", {type:null, variant:"action"});
  const status = buildStatus({collapse:true});
  const refs = document.createElement("div");
  const output = buildTextField({variant:"framed",multiline:true, label:"Report preview"});
  output.rows = 6; output.hidden = true;
  const notesChoice = buildChoice({row:"option"});
  const notes = notesChoice.children[0];
  notesChoice.append(" Include my notes");
  notesChoice.dataset.localUiTooltip = "Include notes attached to the selected passages.";
  const create = buildButton("Create report", {type:null, variant:"primary"});
  create.setAttribute("aria-label","Create report");
  create.dataset.localUiTooltip = target ? "Model: " + [target.connection, target.name || target.identity].filter(Boolean).join(" / ") :
    "Connect a chat model in Settings to generate reports or suggest tags.";
  const edit = buildButton("Edit selection…", {type:null, variant:"action"});
  // A draft owns its reference order, independent of later thread activity.
  let evidence;
  const selection = () => passages.filter(p => selected.has(p));
  const current = items => items.every(p=>p.kind!=="note" || noteIsCurrent(p.parentItem,p.text,p.parentSignature));
  function validSelection() {
    if (current(selection())) return true;
    status.textContent = "Selection changed. Create the report again.";
    return false;
  }
  const sources = items => items.map((p,i) =>
    "["+(i+1)+"] "+p.thread+" — "+p.speaker+"\n\n"+p.text+
    (notes.checked && metadata(p).note ? "\nNote: "+metadata(p).note : ""));
  function metadata(p) {
    const stored = store.annotation(p);
    return stored?.signature === p.annotationSignature ? stored : {};
  }
  let busy = false;
  function count() {
    evidence = null;
    if (controls) controls.name.hidden = controls.save.hidden = true;
    output.hidden = true; output.value = ""; refs.replaceChildren();
    accept.disabled = !selected.size || busy; create.disabled = edit.disabled = accept.disabled;
    accept.textContent = "Export selected (" + selected.size + ")…";
  }
  function editReport(text, previous) {
    output.value = text;
    output.hidden = false;
    if (!controls) return;
    evidence.id = previous?.id || crypto.randomUUID();
    controls.name.hidden = controls.save.hidden = false;
    controls.name.value = previous?.name || title;
  }
  notes.onchange = count;
  edit.onclick = () => {
    if (busy || signal.aborted || !selected.size || !validSelection()) return;
    pane.editSelection(selection().map(p => ({id:p.id,role:p.role || "assistant",
      content:p.speaker+" — "+p.text+(notes.checked && metadata(p).note ? "\nNote: "+metadata(p).note : "")})));
  };
  create.onclick = async () => {
    if (!selected.size || !validSelection()) return;
    const items = selection(), chosen = sources(items); busy = true; count(); status.textContent = "Preparing report…";
    try {
      const result = await ask("report",chosen);
      const signature = await digest(JSON.stringify(chosen));
      if (signal.aborted) return;
      evidence = {items,chosen,signature};
      if (!unchanged()) return;
      editReport(result); status.textContent = "";
      showLinks(items);
      saveDraft();
    } catch(error) { status.textContent = error.message; }
    finally { busy = false; create.disabled = edit.disabled = accept.disabled = !selected.size; }
    if (!output.hidden) accept.textContent = "Export report…";
  };
  function showLinks(items) {
    refs.replaceChildren();
    for (const [i,p] of items.entries()) {
      const link = buildButton("["+(i+1)+"] "+p.thread+" — "+p.speaker, {type:null, variant:"action"});
      link.onclick = () => {
        search.value = ""; draw();
        const target = list.querySelector('[data-passage="'+p.number+'"]');
        target?.scrollIntoView({block:"center"}); target?.focus({preventScroll:true});
      };
      refs.append(link);
    }
  }
  function unchanged() {
    if (evidence && validSelection() && evidence.items.length === selected.size && evidence.items.every(p=>selected.has(p)) &&
        JSON.stringify(evidence.chosen) === JSON.stringify(sources(evidence.items))) return true;
    count();
    status.textContent = "Selection changed. Create the report again.";
    return false;
  }
  function saveDraft(saved = false) {
    if (!unchanged()) return;
    try {
      const refs = evidence.items.map(({id,signature,kind})=>({id,signature,kind}));
      const fields = controls ? {id:evidence.id,name:controls.name.value.trim() || title,saved} : {};
      store.saveDraft({...fields,text:output.value,notes:notes.checked,evidenceSignature:evidence.signature,refs});
      if (saved) pane.onSaved();
    } catch { status.textContent = "This report could not be saved on this device."; }
  }
  output.oninput = () => saveDraft();
  if (controls) {
    controls.name.oninput = output.oninput;
    controls.save.onclick = () => saveDraft(true);
  }
  accept.onclick = () => {
    if (!selected.size || !validSelection() || (!output.hidden && !unchanged())) return;
    const content = evidence ? [...evidence.chosen] : sources(selection());
    const report = !output.hidden && Boolean(output.value.trim());
    if (report) content.unshift(output.value.trim());
    const caption = report ? "Report from " + title : selected.size + (selected.size === 1 ? " passage from " : " passages from ") + title;
    close(); exportSelection(content.map(text=>({role:"assistant",content:text})), {caption}); };
  const reviews = new Map();
  const batch = buildButton("Suggest tags…", {type:null, variant:"action"});
  batch.hidden = !passages.some(p=>!p.kind);
  batch.onclick = async () => {
    const matching = [...list.children].map(row=>passages[Number(row.dataset.passage)-1]).filter(p=>selected.has(p) && !p.kind);
    if (!matching.length) { status.textContent = "Choose passages and a connected model."; return; }
    const candidates = matching.filter(p=>!metadata(p).reviewed && !reviews.has(p.id));
    if (!candidates.length) {status.textContent = "All matching passages have been reviewed."; return;}
    batch.disabled = true;
    try {
      const vocabulary = tagsFor(matching);
      for (const p of candidates) {
        if (signal.aborted) return;
        if (matching.some(item=>!selected.has(item))) { status.textContent = "Selection changed. Create the report again."; return; }
        status.textContent = "Suggesting tags for "+p.thread+" — "+p.speaker+"…";
        reviews.set(p.id,await suggestedTags(p,vocabulary));
      }
      status.textContent = "Review suggested tags under each passage, then save.";
    } catch(error) { status.textContent = error.message; }
    finally { batch.disabled = false; if (!signal.aborted) draw(); }
  };
  function tagsFor(items) {
    return [...new Set(items.flatMap(row=>(metadata(row).tags || "").split(",").map(t=>t.trim()).filter(Boolean)))];
  }
  async function suggestedTags(p,vocabulary = tagsFor([p])) {
    const result = await ask("tags",["Existing project vocabulary: "+vocabulary.join(", "),p.text]);
    return [...new Set(result.split(/[,\n]/).map(t=>t.trim().replace(/^[-*]\s+/,"")).filter(Boolean))].join(", ");
  }
  function draw() {
    list.replaceChildren();
    const query = search.value.trim().toLocaleLowerCase();
    for (const p of passages) {
      if (p.kind==="note" && !current([p])) continue;
      const meta = metadata(p);
      if (![p.thread,p.speaker,p.text,meta.tags || ""].some(s => s.toLocaleLowerCase().includes(query))) continue;
      const row = document.createElement("section");
      row.dataset.passage = String(p.number); row.tabIndex = -1;
      const label = buildListRow("projectChoice");
      label.dataset.localUiFloatingItem = "Select passages below, then choose Create report.";
      const box = buildChoice({flush:true}); box.checked = selected.has(p);
      box.onchange = () => { if (!current([p])) box.checked = false; if (box.checked) selected.add(p); else selected.delete(p); count(); };
      const caption = document.createElement("span");
      caption.className = "mira-row__title local-ui-selectable-title";
      caption.textContent = p.thread+" — "+p.speaker;
      const body = document.createElement("p"); body.textContent = p.text;
      label.append(caption,box); row.append(label,body);
      // Entity annotations and independent note tags belong to their own editors.
      if (p.kind) { list.append(row); continue; }
      const edit = document.createElement("details");
      const toggle = buildDisclosureSummary("Notes and tags");
      const note = buildTextField({variant:"framed",multiline:true, placeholder:"Note", label:"Note"});
      note.value = meta.note || "";
      let previous = store.annotation(p), warning;
      if (previous && previous.signature !== p.signature) {
        warning = document.createElement("p");
        warning.textContent = "This passage changed since you annotated it. Review your previous note and tags before saving.";
        row.append(warning);
        note.value = previous.note || "";
      }
      body.onmouseup = () => {
        const selection = window.getSelection();
        if (!selection?.rangeCount || !body.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
        const quote = selection.toString().trim();
        if (!quote) return;
        edit.open = true; note.value += (note.value ? "\n" : "")+"“"+quote+"”\n"; note.focus();
      };
      const tags = buildTextField({variant:"framed",placeholder:"Tags, separated by commas", label:"Tags"});
      tags.value = reviews.get(p.id) ?? previous?.tags ?? ""; edit.open = reviews.has(p.id);
      const suggest = buildButton("Suggest tags", {type:null, variant:"action"});
      suggest.onclick = async () => {
        save.disabled = suggest.disabled = true;
        try {
          const result = await suggestedTags(p);
          tags.value = [...new Set([...tags.value.split(","),...result.split(/[,\n]/)].map(t=>t.trim()).filter(Boolean))].join(", ");
          status.textContent = "Review the suggestions, then save the tags you want.";
        } catch(error) { status.textContent = error.message; }
        finally { save.disabled = suggest.disabled = false; }
      };
      const save = buildButton("Save", {type:null, variant:"action"});
      save.onclick = async () => {
        save.disabled = note.readOnly = tags.readOnly = suggest.disabled = true;
        try {
          previous = await writeAnnotation(p,{review:{previous},note:note.value,tags:tags.value});
          warning?.remove();
          reviews.delete(p.id); count(); edit.open = false; status.textContent = "Saved.";
        } catch { status.textContent = "Could not save the note or tags on this device."; }
        finally { save.disabled = note.readOnly = tags.readOnly = suggest.disabled = false; }
      };
      edit.append(toggle,note,tags,suggest,save); row.append(edit); list.append(row);
    }
    if (!list.childElementCount) list.textContent = "No matching passages.";
  }
  document.addEventListener?.(ANNOTATIONS_CHANGED_EVENT, ({detail})=>{
    const affected = passages.filter(p=>p.parentItem?.id===detail.id && (p.text!==detail.note || detail.stale));
    if (!affected.length) return;
    for (const item of affected) selected.delete(item);
    count(); draw();
    status.textContent = "Selection changed. Create the report again.";
  },{signal});
  search.oninput = draw;
  const restored = Array.isArray(draft?.refs) ? draft.refs.map(ref=>passages.find(p=>p.id===ref?.id && p.signature===ref.signature)) : [];
  count();
  if (restored.length && restored.every(Boolean) && new Set(restored).size === restored.length && typeof draft.text === "string") {
    notes.checked = draft.notes === true;
    const chosen = sources(restored);
    const signature = await digest(JSON.stringify(chosen));
    if (signal.aborted) return;
    if (signature === draft.evidenceSignature && current(restored)) evidence = {items:restored,chosen,signature};
    else notes.checked = false;
  }
  if (evidence) {
    for (const passage of evidence.items) selected.add(passage);
    create.disabled = accept.disabled = false;
    editReport(draft.text,draft);
    showLinks(restored); accept.textContent = "Export report…";
  } else if (draft) {
    status.textContent = "A source for your saved report changed or is no longer available here. Review the evidence before creating a new report.";
    if (controls && typeof draft.text === "string") {
      const archived = buildTextField({variant:"framed",multiline:true,label:"Saved report"});
      archived.readOnly = true;
      archived.value = draft.text;
      refs.append(archived);
    }
  }
  if (!current(selection())) {
    for (const item of selected) if (!current([item])) selected.delete(item);
    count(); status.textContent = "Selection changed. Create the report again.";
  }
  draw();
  const missing = pane.subset ? 0 : store.missingAnnotations(passages);
  if (missing) status.textContent += (status.textContent ? " " : "") + (missing === 1 ? "One annotated passage is no longer available here." : missing + " annotated passages are no longer available here.");
  const filters = document.createElement("div");
  filters.className = "mira-stack mira-stack--flow local-ui-review-commands mira-divider mira-divider--full";
  search.classList.add("mira-review-search");
  filters.append(search,notesChoice);
  if (pane.editSelection) actions.append(edit);
  actions.append(batch,accept,create);
  panel.append(heading,scope);
  panel.append(filters,status,list);
  if (controls) panel.append(controls.name);
  panel.append(output,refs);
  if (controls) actions.append(controls.save);
  panel.append(actions);
  host.replaceChildren(panel);
}

export function createReportSession({
  projectReports, readThreadSnapshot, allThreadRecords, threadProjectIds,
  openExportFormat, api, openThreadPane, closeThreadPane, chatModel, selectProjectSection, showAppMessage,
  reviewSources, visitItem, userProjects, createHouseSelect
}) {
  let reportRequest;
  // A persona lookup reads its saved binding without loading, selecting or editing any model.
  function modelFor(threadId,lookup) {
    const recipient = () => {
      const choices = modelChoices();
      const primary = () => { const id = chatModel(threadId); return choices.find(row => row.identity === id); };
      if (!lookup) return {choice:primary()};
      const saved = lookup();
      if (!saved) return null;
      const binding = saved.modelBinding || null;
      return {binding,choice:choices.find(row => row.identity === binding) || primary()};
    };
    const first = recipient();
    const target = first?.choice;
    const generate = async (task,passages,signal) => {
      signal.throwIfAborted();
      if (!target) throw new Error("Connect a chat model in Settings to generate reports or suggest tags.");
      const now = recipient(), current = now?.choice;
      if (!current || now.binding !== first.binding || current.identity !== target.identity || current.revision !== target.revision ||
          current.connection !== target.connection || current.name !== target.name)
        throw new Error("Selection changed. Create the report again.");
      const body = JSON.stringify({identity:target.identity,connectionRevision:target.revision,task,passages});
      if (new Blob([body]).size > 65536) throw new Error("Select fewer passages for this report.");
      return (await api("/_runtime/reports",{method:"POST",headers:{"content-type":"application/json"},signal,body})).text;
    };
    return {target,generate};
  }
  const workspaceReports = createWorkspaceReports({modelFor,showReportBuilder,openExportFormat,showAppMessage,userProjects,createHouseSelect});
  async function openReport(threadId,project,options = {}) {
    try {
      reportRequest?.abort();
      workspaceReports.cancel();
      const host = project ? projectReports : openThreadPane(threadId);
      reportRequest = new AbortController();
      const signal = reportRequest.signal;
      const scope = project ? "project."+project.id : "thread."+threadId;
      const close = options.close || (project ? () => selectProjectSection("reports") : closeThreadPane);
      let {draft,passages,title} = options;
      if (project && draft?.manual) {
        return editSelectionReport({draft,projectId:project.id,title:project.name,openExportFormat,
          onSaved:()=>selectProjectSection("reports")});
      }
      let records = [];
      if (draft?.refs?.some?.(ref=>ref?.kind)) {
        // External evidence is only resolved on explicit Open, never for discovery.
        const items = await reviewSources(project,signal,"tags");
        const wanted = new Set(draft.refs.map(ref=>ref.id));
        const selected = items.filter(item=>wanted.has(item.id) && !item.unavailable);
        passages = (await resolveEvidence(selected,signal)).map(projectEvidence);
      }
      const subset = Boolean(passages);
      if (!subset) {
        const snapshot = await readThreadSnapshot();
        if (signal.aborted) return;
        records = allThreadRecords(snapshot.records).filter(r => project ? threadProjectIds(r.id).includes(project.id) : r.id === threadId);
        passages = reportPassages(snapshot,records);
      }
      if (signal.aborted) return;
      title ||= project?.name || records[0]?.name || "Thread";
      const {target,generate} = modelFor(threadId);
      const pane = {host,signal,target,close,draft,subset,preselect:Boolean(options.passages),
        onSaved:project && (()=>selectProjectSection("reports"))};
      await showReportBuilder(title,passages,(messages, settings) =>
        openExportFormat(false,messages,title,project?.id || "general",{...settings,projectIds:project ? [project.id] : threadProjectIds(threadId)}),generate,pane,scope,records.map(r=>r.id));
    } catch (error) { if (error.name !== "AbortError") await showAppMessage(error.message); }
  }
  async function openProjectReview(project,section,headingTag) {
    try {
      reportRequest?.abort();
      workspaceReports.cancel();
      reportRequest = new AbortController();
      const signal = reportRequest.signal;
      projectReports.replaceChildren();

      if (section === "search") return await searchProject({project,host:projectReports,signal,api,query:headingTag,
        reviewSources,visitItem,openDraft:draft=>openReport(null,project,{draft})});
      const items = await reviewSources(project,signal,section);
      if (signal.aborted) return;
      const close = () => selectProjectSection(section);
      const openEvidenceFor = (evidenceTitle,passages) => openReport(null,project,{title:evidenceTitle,passages,close,draft:null});
      const context = {host:projectReports, signal, items, visitItem, openEvidenceFor, showAppMessage};
      if (headingTag) return await showHeadingTagResults({...context,headingTag,clear:()=>selectProjectSection("threads")});
      if (section === "notes") await showProjectNotes(context);
      else await showProjectTags(context);
    } catch (error) { if (error.name !== "AbortError") await showAppMessage(error.message); }
  }
  return {
    openReport,
    cancel: () => { reportRequest?.abort(); workspaceReports.cancel(); },
    startWorkspace(work) {
      reportRequest?.abort();
      return workspaceReports.start(work);
    },
    startProject(project,section = "reports",headingTag) {
      workspaceReports.cancel();
      if (section !== "reports") return openProjectReview(project,section,headingTag);
      reportRequest?.abort();
      showProjectReports(projectReports,reportStorage("project."+project.id,[]),project.name,
        draft=>openReport(null,project,{draft}));
    }
  };
}
