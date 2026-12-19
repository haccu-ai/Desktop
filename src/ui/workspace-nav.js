import { sectionTabMarkup } from "./control-tab.js";
import { buttonMarkup } from "./control-button.js";
import { setNavigationItemActive } from "./settings-shell.js";

export const WORKSPACE_SECTIONS = {
  portfolios:["projects","sources","add","notes","tags","reports"],
  libraries:["sources","projects","notes","tags","reports"],
  personas:["instructions","model","threads","sources","notes","tags","reports"]
};
const TEXT = {
  instructions:["Instructions","Edit what this persona is told"],
  model:["Model","Choose the model this persona uses"],
  threads:["Threads","Threads this persona has contributed to"],
  sources:["Sources","Documents kept here"],
  projects:["Projects","Projects linked here"],
  add:["Add","Add projects"],
  notes:["Notes","Find notes and return to a passage"],
  tags:["Tags","Manage tags and find tagged passages"],
  reports:["Reports","Build and reopen saved reports"]
};

export function buildWorkspaceNav(kind,onSelect) {
  const nav = document.createElement("nav");
  nav.className = "mira-tabs mira-tabs--sections";
  nav.dataset.workspaceNav = "";
  nav.setAttribute("aria-label","Workspace sections");
  nav.innerHTML = WORKSPACE_SECTIONS[kind].map(name => sectionTabMarkup(
    buttonMarkup(TEXT[name][0],{className:name === "reports" ? "mira-tooltip--below-end" : "",attributes:{"data-project-section":name,"data-local-ui-tooltip":TEXT[name][1]}}),
    {trailing:name === "add"})).join("");
  for (const button of nav.querySelectorAll("[data-project-section]")) button.addEventListener("click",() => onSelect(button.dataset.projectSection));
  function activate(name) {
    for (const button of nav.querySelectorAll("[data-project-section]")) {
      const active = button.dataset.projectSection === name;
      setNavigationItemActive(button,active);
      button.closest(".local-ui-project-tab")?.setAttribute("data-active",String(active));
    }
  }
  return {element:nav,activate};
}
