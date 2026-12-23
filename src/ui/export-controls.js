import { buildList } from "./control-list.js";
import { buildStatus } from "./control-status.js";
import { iconMarkup } from "./icons.js";
import { headingMarkup } from "./control-heading.js";
import { infoButtonMarkup, buttonMarkup, buildButton } from "./style-central.js";
import {createAppModal} from "./dialogs.js";
import {buildChoice, mountDropdowns} from "./style-central.js";
// Style Central templates shared by the export dashboard and its dialog.
// Brand glyphs from Simple Icons 14.15.0 (CC0).
const apps = [["email","Email"],["whatsapp","WhatsApp"],["telegram","Telegram"],["discord","Discord"],["x","X"],["reddit","Reddit"],["system","Choose app"]];
const sheetNames = {"sheet-outlook":"Outlook","sheet-whatsapp":"WhatsApp"};
const phoneSheet = "sheet-phone";
const phoneTooltip = "Choose Phone Link or My Phone to send the file to your phone.";
const isSheet = route => route in sheetNames || route === phoneSheet;
const strokeApps = ["email","system","reddit"];
const choiceHost = box => box.closest("label") || box;
const isOn = box => box.getAttribute("aria-pressed") === "true";
const setOn = (box,on) => box.setAttribute("aria-pressed",String(on));
function appButton([id,label]) {
  const button = buildButton("",{variant:"destination",className:"mira-tooltip--beside"});
  button.dataset.app = id;
  button.dataset.localUiTooltip = label;
  button.setAttribute("aria-label",label);
  setOn(button,false);
  button.innerHTML = iconMarkup("destination-" + id,{className:"mira-icon--share-app mira-icon--app-" + id + (strokeApps.includes(id) ? "" : " mira-icon--silhouette")});
  return button.outerHTML;
}
function appChoice([id,label],archive = false) {
  if (!archive) return appButton([id,label]);
  const input = buildChoice({surface:"native",className:"mira-choice--compact",
    type:"radio",
    attributes:{"aria-label":label,...(archive ? {name:"archive-recipient","data-destination":id} : {name:"report-recipient","data-app":id})}});
  const glyph = iconMarkup("destination-" + id,{className:"mira-icon--share-app mira-icon--app-" + id + (strokeApps.includes(id) ? "" : " mira-icon--silhouette")});
  return `<label class="mira-tooltip--beside" data-local-ui-tooltip="${label}">${input.outerHTML}${glyph}</label>`;
}
// Choose app opens the Phone Link sheet on Windows; the browser chooser is offered only when no legacy sheet target exists.
function chooserRoute(available, format) {
  if (available?.includes(phoneSheet)) return phoneSheet;
  if (available?.some(id => id in sheetNames)) return null;
  return canShareFormat(format) ? "system" : null;
}
function chooserTooltip(box, route) {
  choiceHost(box).dataset.localUiTooltip = route === phoneSheet ? phoneTooltip : box.getAttribute("aria-label");
}
function targetRoute(available,id,project = true) {
  const routes = {
    email:["email","sheet-outlook","app-email","web-email"],
    whatsapp:["sheet-whatsapp","whatsapp","app-whatsapp","web-whatsapp"]
  }[id] || [id,"app-"+id,"web-"+id];
  return routes.find(route=>available?.includes(route) && (project || !/^(app|web)-/.test(route)));
}
const documentFormats = [["pdf","export.pdf"],["docx","export.word"],["md","export.markdown"],["txt","export.plainText"]];
const archiveFormats = [["zip","archiveExport.zip"],["tar.gz","archiveExport.tarGzip"]];
export function exportChoices(uiHtml, archive = false) {
  const formats = archive ? archiveFormats : documentFormats;
  const name = archive ? "local-ui-archive-format" : "export-format";
  const choices = formats.map(([value,key]) =>
    `<label>${buildChoice({type:"radio", surface:"native",className:"mira-choice--compact", attributes:{"name":name, "data-format":value, "value":value}}).outerHTML} ${uiHtml(key)}</label>`).join("");
  const heading = (id,key) => headingMarkup("section", uiHtml(key), {id,className:"mira-heading--group" + (archive ? "" : " mira-heading--quiet")});
  const mode = (id,key,icon) => buttonMarkup(iconMarkup(icon,{className:"mira-icon--mode"}) + uiHtml(key), {
    variant:"action", className:"mira-button--segment" + (archive ? "" : " mira-button--quiet"), attributes:{"data-mode":id,"aria-pressed":String(id === "disk")}
  });
  if (archive) return `<div class="local-ui-export-formats" role="radiogroup" aria-label="File format">
      ${heading("local-ui-archive-file-format","export.fileFormat")}
      <div class="mira-choice-list--inline">${choices}</div>
    </div>
    <div class="local-ui-export-destinations">
      <div class="mira-action-row--segmented">${mode("disk","export.disk","destination-save")}${mode("share","export.share","share")}</div>
      <section data-share-options hidden class="mira-dialog__followup">
        <div class="mira-choice-list--apps" role="radiogroup" aria-label="Destination">${apps.filter(([id])=>id!=="reddit").map(item=>appChoice(item,true)).join("")}</div>
      </section>
    </div>`;
  return `<div class="local-ui-export-formats" role="radiogroup" aria-labelledby="local-ui-report-file-format">
      ${heading("local-ui-report-file-format","export.fileFormat")}
      <div class="mira-choice-list--inline">${choices}</div>
    </div>
    <div class="local-ui-export-destinations" role="group" aria-labelledby="local-ui-report-destination">
      ${heading("local-ui-report-destination","export.destination")}
      <div class="mira-action-row--segmented">${mode("disk","export.disk","destination-save")}${mode("share","export.share","share")}</div>
      <section data-share-options hidden class="mira-dialog__followup" aria-labelledby="local-ui-report-apps">
        <p id="local-ui-report-apps" class="mira-dialog__caption">${uiHtml("export.chooseApps")}</p>
        <div class="mira-choice-list--apps mira-choice-list--centered" role="group" aria-label="Destination">${apps.map(item=>appChoice(item)).join("")}</div>
      </section>
    </div>`;
}
export function setupDestinations(dialog, changed) {
  const options = dialog.querySelector("[data-share-options]");
  const modes = [...dialog.querySelectorAll("[data-mode]")];
  const choices = [...dialog.querySelectorAll("[data-destination]")];
  let available = [], revision = 0, sharing = false, project;
  function selected() {
    if (!sharing) return "save";
    const route = choices.find(box=>box.checked && !box.disabled)?.dataset.route;
    return isSheet(route) ? "sheet" : route;
  }
  function sheetName() {
    const route = sharing && choices.find(box=>box.checked && !box.disabled)?.dataset.route;
    return sheetNames[route];
  }
  function refresh(notify = true) {
    const format = dialog.querySelector("[data-format]:checked")?.dataset.format;
    options.hidden = !sharing;
    for (const mode of modes) mode.setAttribute("aria-pressed",String(sharing === (mode.dataset.mode === "share")));
    for (const box of choices) {
      const id = box.dataset.destination;
      const route = id === "system" ? chooserRoute(available,format) : targetRoute(available,id,project);
      box.dataset.route = route || "";
      box.disabled = !route;
      if (!route) box.checked = false;
      if (id === "system") { box.closest("label").hidden = !route; chooserTooltip(box,route); }
    }
    if (notify) changed();
  }
  for (const mode of modes) mode.onclick = () => { sharing = mode.dataset.mode === "share"; refresh(); };
  dialog.addEventListener("change",event=>{ if(event.target.matches("[data-format]")) refresh(); });
  async function reset(api, preferShare, kind) {
    const run = ++revision;
    sharing = preferShare;
    project = kind === "projects";
    available = [];
    for (const box of choices) box.checked = false;
    refresh();
    try {
      const {targets} = await api("/_runtime/projects/general/exports");
      if (run !== revision || !dialog.open || !Array.isArray(targets)) return;
      available = targets;
      refresh(false);
    } catch { /* Keep the system chooser and local saving available. */ }
  }
  function savedFailure({fileName,uncertain,savedAs},ui) {
    const box = choices.find(box=>box.checked);
    const apps = box.getAttribute("aria-label");
    box.checked = false;
    return (savedAs ? ui("export.copiesSaved") + " " + fileName + " · " : "") + ui(uncertain ? "export.checkApps" : "export.couldNotOpen",{apps});
  }
  return {reset,selected,sheetName,savedFailure,sharing:()=>sharing};
}
const mime = {zip:"application/zip","tar.gz":"application/gzip",pdf:"application/pdf",md:"text/markdown",txt:"text/plain",docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"};
function canShareFormat(format) {
  return Boolean(mime[format] && navigator.share && navigator.canShare?.({files:[new File([""],"document."+format,{type:mime[format]})]}));
}
export async function shareableFile(receipt,format) {
  const response = await fetch(receipt.downloadUrl);
  if (!response.ok) throw new Error("The exported document could not be opened.");
  const file = new File([await response.blob()],receipt.fileName,{type:mime[format]});
  if (!navigator.canShare?.({files:[file]})) throw new Error("This desktop cannot share the selected document.");
  return file;
}

export function createExportSurfaces(uiHtml, createHouseSelect, ui) {
  const exportFormatDialog = createAppModal("local-ui-export-format-dialog");
  exportFormatDialog.classList.add("mira-dialog--report");
  exportFormatDialog.setAttribute("aria-labelledby","local-ui-report-heading");
  exportFormatDialog.innerHTML = `
      <div class="mira-dialog__body">
        <div class="mira-dialog__header local-ui-model-heading">
          <div class="mira-dialog__summary">
            ${headingMarkup("panel", uiHtml("export.chooseFormat"), {id:"local-ui-report-heading",className:"mira-heading--group"})}
            <p class="mira-dialog__caption local-ui-export-count" hidden></p>
          </div>
          ${buttonMarkup("×", {variant:"closeExport", attributes:{"aria-label":ui("common.close")}})}
        </div>
        ${exportChoices(uiHtml)}
        <div class="mira-dialog__extras local-ui-option-line">
          <div class="mira-form__option mira-form__option--trailing local-ui-option-line">
            <div class="local-ui-export-memory-list"></div>
            ${infoButtonMarkup(ui("export.aboutMemory"), "local-ui-export-memory-help")}
          </div>
          <p id="local-ui-export-memory-help" class="mira-status__help local-ui-info-text" hidden>${uiHtml("export.memoryHelp")}</p>
          <template data-dropdown class="local-ui-memory-type" aria-label="${uiHtml("export.memoryType")}" hidden><option value="note">${uiHtml("export.note")}</option><option value="decision">${uiHtml("export.decision")}</option><option value="assumption">${uiHtml("export.assumption")}</option><option value="instruction">${uiHtml("export.instruction")}</option></template>
        </div>
        ${buildStatus({className:"local-ui-export-status", collapse:true}).outerHTML}
      </div>
  `;

  mountDropdowns(exportFormatDialog, createHouseSelect);
  const archiveDialog = createAppModal("local-ui-archive-dialog");
  archiveDialog.classList.add("mira-dialog--report");
  archiveDialog.innerHTML = `
      <div class="mira-dialog__body">
        <div class="mira-dialog__header local-ui-model-heading">${headingMarkup("panel", uiHtml("archiveExport.title"))}${buttonMarkup("×", {variant:"closeArchive", attributes:{"aria-label":ui("common.close")}})}</div>
        ${buildList({className:"local-ui-archive-list local-ui-pane-list", scroll:"medium"}).outerHTML}
        ${exportChoices(uiHtml, true)}
        ${buildStatus({className:"local-ui-archive-status"}).outerHTML}
        <div class="mira-dialog-actions--end mira-dialog-actions--sticky local-ui-export-footer">${buttonMarkup(uiHtml("common.cancel"), {variant:"archiveCancel"})}${buttonMarkup(uiHtml("export.exportAction"), {variant:"archiveSave"})}</div>
      </div>
  `;

  const selectionBar = createSelectionBar(uiHtml);
  selectionBar.id = "local-ui-export-selection-bar";
  selectionBar.hidden = true;
  return {exportFormatDialog, archiveDialog, selectionBar};
}

export function createSelectionBar(uiHtml) {
  const selectionBar = document.createElement("section");
  selectionBar.className = "mira-toolbar";
  const groups = [["user","prompts"], ["assistant","responses"], ["none","none"]];
  const checkboxes = groups.map(([value,key]) => {
    const box = buildChoice({type:"checkbox",surface:"native",className:"mira-choice--compact",
      attributes:{"data-select":value}});
    return `<label>${box.outerHTML}${uiHtml("export." + key)}</label>`;
  });
  selectionBar.innerHTML = `
    <div class="mira-toolbar__selection local-ui-export-bulk">
      <div class="mira-choice-list--inline" role="group" aria-label="${uiHtml("export.reportSelection")}" aria-description="${uiHtml("export.selectHelp")}">${checkboxes.join("")}</div>
      <span class="mira-toolbar__count">(<span class="local-ui-export-selected-count">0</span> ${uiHtml("export.selected")})</span>
    </div>
    <div>${buttonMarkup(uiHtml("common.cancel"), {variant:"exportCancel"})}${buttonMarkup("Save/Share", {variant:"action",attributes:{"data-share-originals":"true"}})}${buttonMarkup(uiHtml("export.exportSelected"), {variant:"exportSelection"})}</div>`;
  return selectionBar;
}

export function createExportButton(ui) {
  const exportButton = buildButton("", {variant:"roundel"});
  exportButton.disabled = true;
  exportButton.id = "local-ui-export-button";
  exportButton.dataset.localUiTooltip = ui("export.tooltip");
  exportButton.setAttribute("aria-label", ui("export.tooltip"));
  exportButton.innerHTML = iconMarkup("report", {size:"toolbar",bold:true});
  return exportButton;
}

// Each report handoff targets one app. The system share sheet is
// a separate, browser-mediated alternative; it must not duplicate a handoff.
export function setupReportDestinations(dialog, ui) {
  const modes = [...dialog.querySelectorAll("[data-mode]")];
  const apps = [...dialog.querySelectorAll("button[data-app]")];
  const system = apps.find(box => box.dataset.app === "system");
  const options = dialog.querySelector("[data-share-options]");
  const modeRow = dialog.querySelector(".mira-action-row--segmented");
  const status = dialog.querySelector(".local-ui-export-status");
  let sharing, available, run = 0;
  const route = box => box.dataset.route || box.dataset.app;
  const selected = () => sharing ? apps.filter(box => isOn(box) && !box.disabled).map(box => route(box)) : [];
  const submit = () => dialog.dispatchEvent(new CustomEvent("report-submit"));
  function refresh() {
    for (const mode of modes) mode.setAttribute("aria-pressed", String(sharing === (mode.dataset.mode === "share")));
    options.hidden = !sharing;
    status.textContent = "";
  }
  function availability() {
    const format = dialog.querySelector("[data-format]:checked").dataset.format;
    for (const box of apps) {
      const id = box.dataset.app;
      // X reports use the browser composer, even if a desktop shortcut exists.
      const next = id === "x" ? "web-x" : box === system ? chooserRoute(available,format) : targetRoute(available,id);
      box.dataset.route = next || id;
      box.disabled = !next;
      if (box.disabled) setOn(box,false);
    }
    choiceHost(system).hidden = system.disabled;
    chooserTooltip(system,system.dataset.route);
    refresh();
  }
  for (const mode of modes) mode.onclick = () => {
    sharing = mode.dataset.mode === "share";
    refresh();
    if (!sharing) submit();
  };
  for (const box of apps) box.onclick = () => {
    for (const other of apps) setOn(other,other === box);
    submit();
  };
  dialog.addEventListener("change", event => {
    if (event.target.matches("[data-format]")) availability();
  });
  async function reset(api, preferShare) {
    const revision = ++run;
    available = null;
    sharing = Boolean(preferShare);
    modeRow.inert = false;
    for (const box of apps) setOn(box,false);
    availability();
    let targets;
    try { ({targets} = await api("/_runtime/projects/general/exports")); } catch { /* Save remains available. */ }
    if (revision !== run || !dialog.open) return;
    // A prepared browser file must not switch to a native request on late discovery.
    if (dialog.querySelector(".local-ui-export-destinations").inert || modeRow.inert) return;
    available = Array.isArray(targets) ? targets : [];
    const message = status.textContent;
    availability();
    if (message) status.textContent = message;
  }
  function partial(failed, uncertain) {
    const names = ids => apps.filter(box => ids.includes(route(box))).map(box => box.getAttribute("aria-label")).join(", ");
    for (const box of apps) {
      setOn(box,failed.includes(route(box)));
      box.disabled = !isOn(box);
    }
    refresh();
    return [failed.length && ui("export.couldNotOpen",{apps:names(failed)}),
      uncertain.length && ui("export.checkApps",{apps:names(uncertain)})].filter(Boolean).join(" ");
  }
  function explain(failed, reasons) {
    for (const box of apps) {
      const id = route(box), reason = reasons?.[id];
      if (!failed.includes(id) || !["launch","attachment"].includes(reason)) continue;
      const detail = document.createElement("small");
      detail.className = "mira-status__help";
      detail.textContent = (failed.length > 1 ? box.getAttribute("aria-label") + ": " : "") + ui("export." + reason);
      status.append(document.createElement("br"), detail);
    }
  }
  function clear() {
    for (const box of apps) setOn(box,false);
    availability();
  }
  // A held export keeps only its own destination icon live for the retry gesture.
  function settle(held) {
    dialog.querySelector(".local-ui-export-destinations").inert = held && !selected().length;
    modeRow.inert = held;
    if (held) for (const box of apps) box.disabled ||= !isOn(box);
  }
  return {reset, selected, partial, explain, clear, settle, appName:()=>apps.find(isOn)?.getAttribute("aria-label"), sheetName:()=>sheetNames[selected()[0]], sheet:()=>isSheet(selected()[0]), save:() => !sharing};
}

export function renderProjectCopies(exportFormatDialog,owners,ui) {
    const memoryList = exportFormatDialog.querySelector(".local-ui-export-memory-list");
    memoryList.replaceChildren(...owners.map(project => {
      const box = buildChoice({surface:"native",className:"mira-choice--compact local-ui-export-memory"});
      box.dataset.projectId = project.id;
      const label = document.createElement("label");
      label.className = "mira-form__option mira-form__option--trailing";
      label.append(ui("export.addToProject", {projectName:project.name}), box);
      return label;
    }));
    exportFormatDialog.querySelector(".mira-dialog__extras").hidden = !owners.length;
    exportFormatDialog.querySelector(".local-ui-memory-type").value = "note";
    exportFormatDialog.querySelector(".local-ui-memory-type").hidden = true;
}
