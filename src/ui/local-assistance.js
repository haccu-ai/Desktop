import { dialogGate } from "./control-dialog.js";
import { buildDialog, buildDialogActions, buildHeading, buildDropdown, buildLineItemCard, cardActionColumn, markInfoHeading } from "./style-central.js";

const key = scope => "local-ui-assistance-v1-" + scope;
export function assistanceEnabled(scope) {
  try { return globalThis.localStorage?.getItem(key(scope)) === "true"; }
  catch { return false; }
}

const scopes = ["chats","codeSeam"];
const offered = "local-ui-assistance-v1-offered";
function preferences(ui, createRightPaneElement, createHouseSelect, draft) {
  const section = createRightPaneElement("section", {tag:"section", className:"mira-stack"});
  const title = draft ? buildHeading("panel",{className:"mira-heading--strong"}) : createRightPaneElement("subheading", {text:ui("assistance.heading")});
  if (draft) title.textContent = ui("assistance.heading");
  markInfoHeading(title, ui("assistance.description"));
  section.append(title);
  for (const scope of scopes) {
    const label = document.createElement("strong");
    label.className = "mira-card__label local-ui-pane-list-item-label";
    label.textContent = ui("assistance." + scope);
    const {heading, actions} = buildLineItemCard(createRightPaneElement, label);
    const picker = buildDropdown(createHouseSelect, {label:label.textContent,
      options:[[ui("roleManager.off"),"off"],[ui("assistance.on"),"on"]]});
    const sync = () => { picker.select.value = assistanceEnabled(scope) ? "on" : "off"; picker.sync(); };
    sync();
    if (!draft) section.addEventListener("assistance-sync",sync);
    picker.select.addEventListener("change", () => {
      if (draft) { draft[scope] = picker.select.value === "on"; return; }
      try { localStorage.setItem(key(scope), String(picker.select.value === "on")); }
      catch { sync(); }
    });
    actions.append(picker.control, cardActionColumn());
    section.append(heading);
  }
  return section;
}

export function assistanceSettings(ui, createRightPaneElement, createHouseSelect) {
  return preferences(ui,createRightPaneElement,createHouseSelect);
}

// The same catalogue covers startup, local activation and subscription login.
// A file registration, API key or model still loading is not a connected pair.
export function assistanceOffer(ui, createRightPaneElement, createHouseSelect, settings) {
  let dialog, finished = false;
  const gate = dialogGate(resume);
  function resume() {
    if (finished || dialog || gate.busy()) return;
    gate.cancel();
    try {
      if (localStorage.getItem(offered) || scopes.some(scope => localStorage.getItem(key(scope)) !== null)) {
        finished = true;
        return;
      }
    } catch { return; }
    const draft = {};
    const view = buildDialog({label:ui("assistance.heading"),size:"compact"});
    const body = preferences(ui,createRightPaneElement,createHouseSelect,draft);
    body.classList.add("mira-dialog__body");
    const {row,cancel,confirm} = buildDialogActions(ui("common.cancel"),ui("common.ok"));
    row.classList.add("mira-dialog-actions--end");
    body.append(row);
    view.append(body);
    function finish(save) {
      finished = true;
      try {
        if (save) for (const [scope,value] of Object.entries(draft)) localStorage.setItem(key(scope),String(value));
        localStorage.setItem(offered,"true");
      } catch { /* Keep actual stored permissions authoritative. */ }
      settings.dispatchEvent(new Event("assistance-sync"));
      view.close();
      view.remove();
      dialog = null;
    }
    cancel.onclick = () => finish(false);
    confirm.onclick = () => finish(true);
    view.oncancel = event => { event.preventDefault(); finish(false); };
    dialog = view;
    document.body.append(view);
    view.showModal();
  }
  return catalogue => {
    if (finished) return;
    const targets = catalogue?.modelTargets?.items ?? [];
    if (catalogue?.model?.state !== "ready" || !targets.some(row => row.target.provider === "local-runtime") ||
        !targets.some(row => ["openai-chatgpt","openai-codex"].includes(row.target.provider))) {
      gate.cancel();
      if (dialog) { dialog.close(); dialog.remove(); dialog = null; }
      return;
    }
    if (dialog) return;
    resume();
  };
}
