import { buildDisclosureSummary } from "./control-dropdown.js";
import { buildDropdown } from "./control-dropdown.js";
import { reportStorage } from "./report-storage.js";
import { buildDialog, buildDialogActions, buildButton, buildHeading, buildListRow, buildStatus, buildTextField } from "./style-central.js";
import { styleActionButton } from "./control-button.js";

// The same source labels and text must be used at generation and at citation validation.
export function projectEvidence(item) {
  const kind = item.kind;
  return {
    ...(item.loadText ? {loadText:item.loadText} : {}),
    ...(kind==="note" ? {parentItem:item.parentItem} : {}),
    id:item.id, kind, threadId:item.threadId, role:item.role, ...(item.personaId ? {personaId:item.personaId} : {}),
    thread:item.parentItem?.thread || item.parentItem?.name || item.thread || item.name || "Thread",
    speaker:item.speaker || (kind ? kind[0].toUpperCase() + kind.slice(1) : "Thread"),
    text:item.text || item.name || ""
  };
}


// Never substitute a file name for the content of an inaccessible source.
export async function resolveEvidence(items,signal) {
  const resolved = [];
  for (const item of items) {
    signal.throwIfAborted();
    if (!item.loadText) { resolved.push(item); continue; }
    try {
      const text = await item.loadText(signal);
      if (text?.trim()) resolved.push({...item,text});
    } catch { signal.throwIfAborted(); }
  }
  signal.throwIfAborted();
  return resolved;
}

export function showProjectReports(host,store,title,open,labels = {}) {
  const shelf = document.createElement("section");
  shelf.className = "local-ui-model-panel mira-stack mira-stack--editor local-ui-review-panel";
  host.setAttribute("aria-label","Reports");
  const header = document.createElement("div");
  header.className = "mira-stack mira-stack--flow local-ui-review-commands";
  const drafts = store.drafts();
  if (!drafts.length) return open(null);
  const heading = buildHeading("section");
  heading.textContent = drafts.length ? (labels.heading || "Saved in this project") :
    (labels.empty || "No reports have been created yet in this project.");
  const start = buildButton("Build report", {type:null, variant:"primary"});
  start.onclick = () => open(null);
  header.append(heading,start);
  const list = document.createElement("div");
  list.className = "mira-stack";
  shelf.append(header,list);
  const pending = drafts.filter(d=>!d.saved);
  const section = document.createElement("details");
  section.open = Boolean(pending.length && !drafts[0].saved);
  const draftList = document.createElement("div");
  draftList.className="mira-stack";
  section.append(buildDisclosureSummary("Drafts ("+pending.length+")"),draftList);
  if (pending.length) shelf.append(section);
  for (const draft of drafts) {
    const row = buildListRow("review");
    const label = document.createElement("span");
    label.className = "mira-card__label"; label.textContent = draft.name || title;
    const status = buildStatus({tone:"muted",tag:"small",collapse:true});
    status.textContent = draft.saved ? "Saved" : "Draft";
    const resume = styleActionButton(buildButton(draft.saved ? "Open" : "Resume", {type:null}), "text");
    resume.onclick = () => open(draft);
    row.append(label,status,resume);
    (draft.saved ? list : draftList).append(row);
  }
  host.replaceChildren(shelf);
}

export function projectReportControls(saveLabel = "Save to project") {
  const name = buildTextField({variant:"framed",label:"Report name",placeholder:"Report name"});
  const save = buildButton(saveLabel, {type:null, variant:"action"});
  return {name,save};
}

// Keep native message roles and speaker metadata outside the editable text.
// An edit spanning a message separator merges those blocks into one passage.
function reviseBlocks(blocks, before, after) {
  if (before === after) return blocks;
  let left = 0, right = 0;
  const limit = Math.min(before.length,after.length);
  while (left < limit && before[left] === after[left]) left++;
  while (right < limit-left && before.at(-1-right) === after.at(-1-right)) right++;
  const revised = [{...blocks[0]}];
  for (const block of blocks.slice(1)) {
    if (block.start <= left) revised.push(block);
    else if (block.start-2 >= before.length-right) revised.push({...block,start:block.start+after.length-before.length});
  }
  return revised;
}

// Delivery cancellation must not discard edits or silently save a project file.
// Keep only the last cancelled composition for this caller and exact capture.
const interrupted = new WeakMap();
// storageScope (plural kind + "." + id) makes Save local to a saved workspace; a project is then optional.
export function editSelectionReport({title,projectId,projectIds,rows,draft,openExportFormat,onSaved,userProjects,createHouseSelect,scope,storageScope}) {
  const local = Boolean(storageScope);
  if (local) projectId = "general";
  const key = JSON.stringify([scope,storageScope,projectId,title,draft || rows]);
  const prior = interrupted.get(openExportFormat);
  interrupted.delete(openExportFormat);
  if (prior?.key === key) draft = prior.draft;
  const dialog = buildDialog({label:"Report builder",size:"large"});
  const body = document.createElement("div");
  body.className = "mira-dialog__body";
  const heading = buildHeading("panel"); heading.textContent = "Report builder";
  const {name,save} = projectReportControls(local ? "Save" : undefined);
  name.value = draft?.name || title;
  const text = buildTextField({variant:"framed",label:"Report",multiline:true});
  text.rows = 12;
  text.value = draft?.text ?? rows.map(row=>row.content).join("\n\n");
  const status = buildStatus({collapse:true});
  const {row,cancel} = buildDialogActions("Cancel");
  row.classList.add("mira-dialog-actions--end");
  const share = buildButton("Save/Share",{variant:"primary"});
  row.append(share,save);
  body.append(heading,name,text);
  let destination, add;
  if (local || !projectId || projectId === "general") {
    const choices = userProjects?.().filter(project=>project.id !== "general") || [];
    if (choices.length && createHouseSelect) {
      destination = buildDropdown(createHouseSelect,{label:"Project",
        options:[["Choose a project",""],...choices.map(project=>[project.name,project.id])]});
      if (prior?.key === key) {
        destination.select.value = prior.destination || "";
        destination.sync();
      }
      destination.select.addEventListener("change",sync);
      body.append(destination.control);
      if (local) {
        add = buildButton("Add to project",{variant:"action"});
        row.append(add);
      }
    } else if (!local) save.hidden = true;
  }
  body.append(status,row);
  dialog.append(body);
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  cancel.onclick = () => dialog.close();

  let previous = text.value, offset = 0;
  let blocks = draft?.blocks || rows.map(({role,content,speaker})=>{
    const start = offset;
    offset += content.length+2;
    return {start,role,speaker};
  });
  const refs = draft?.refs || rows.map(({id})=>({id}));
  function sync() {
    blocks = reviseBlocks(blocks,previous,text.value);
    previous = text.value;
    share.disabled = !name.value.trim() || !text.value.trim();
    save.disabled = share.disabled || save.hidden || (!local && Boolean(destination && !destination.select.value));
    if (add) add.disabled = share.disabled || !destination.select.value;
  }
  text.oninput = name.oninput = sync;
  sync();
  function persist(storageKey) {
    try {
      reportStorage(storageKey,[]).saveDraft({
        id:draft?.id || crypto.randomUUID(),name:name.value.trim(),text:text.value,
        saved:true,manual:true,blocks,refs
      });
    } catch {
      status.textContent = "This report could not be saved on this device.";
      return;
    }
    dialog.close();
    onSaved?.();
  }
  function persistToProject(target) {
    if (!target || target === "general" || (userProjects && !userProjects().some(p=>p.id===target))) {
      status.textContent = "Choose a project.";
      return;
    }
    persist("project."+target);
  }
  save.onclick = () => local ? persist(storageScope) : persistToProject(destination ? destination.select.value : projectId);
  if (add) add.onclick = () => persistToProject(destination.select.value);
  share.onclick = () => {
    const messages = [], speakerIndexes = [];
    for (const [i,block] of blocks.entries()) {
      const end = blocks[i+1] ? blocks[i+1].start-2 : text.value.length;
      const content = text.value.slice(block.start,end);
      if (!content.trim()) continue;
      if (block.speaker && content.split("\n",1)[0] === block.speaker) speakerIndexes.push(messages.length);
      messages.push({role:block.role,content});
    }
    dialog.close();
    const snapshot = {key,destination:destination?.select.value,
      draft:{id:draft?.id,name:name.value,text:text.value,blocks,refs}};
    const onCancel = () => interrupted.set(openExportFormat,snapshot);
    return openExportFormat(false,messages,name.value.trim(),projectId,{speakerIndexes,onCancel,projectIds});
  };
  dialog.showModal();
}
