import { buildDropdown, buildLineItemCard, cardActionColumn, markInfoHeading } from "./style-central.js";

const key = scope => "local-ui-assistance-v1-" + scope;
export function assistanceEnabled(scope) {
  try { return globalThis.localStorage?.getItem(key(scope)) === "true"; }
  catch { return false; }
}

export function assistanceSettings(ui, createRightPaneElement, createHouseSelect) {
  const section = createRightPaneElement("section", {tag:"section", className:"mira-stack"});
  const title = createRightPaneElement("subheading", {text:ui("assistance.heading")});
  markInfoHeading(title, ui("assistance.description"));
  section.append(title);
  for (const scope of ["chats", "codeSeam"]) {
    const label = document.createElement("strong");
    label.className = "mira-card__label local-ui-pane-list-item-label";
    label.textContent = ui("assistance." + scope);
    const {heading, actions} = buildLineItemCard(createRightPaneElement, label);
    const picker = buildDropdown(createHouseSelect, {label:label.textContent,
      options:[[ui("roleManager.off"),"off"],[ui("assistance.on"),"on"]]});
    const sync = () => { picker.select.value = assistanceEnabled(scope) ? "on" : "off"; picker.sync(); };
    sync();
    picker.select.addEventListener("change", () => {
      try { localStorage.setItem(key(scope), String(picker.select.value === "on")); }
      catch { sync(); }
    });
    actions.append(picker.control, cardActionColumn());
    section.append(heading);
  }
  return section;
}
