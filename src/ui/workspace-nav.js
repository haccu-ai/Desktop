import { sectionTabMarkup } from "./control-tab.js";
import { buttonMarkup } from "./control-button.js";
import { setNavigationItemActive } from "./settings-shell.js";

export const WORKSPACE_SECTIONS = {
  workspaces:["tasks","sources","add","notes","tags","reports"],
  tasks:["seams","sources","add","notes","tags","reports"],
  portfolios:["projects","sources","add","notes","tags","reports"],
  libraries:["sources","projects","notes","tags","reports"],
  personas:["instructions","model","threads","sources","notes","tags","reports"]
};
export const codingAddHint = workspace => workspace ? "Add tasks" : "Add seams";
const TEXT = {
  instructions:["Instructions","Edit what this persona is told"],
  model:["Model","Choose the model this persona uses"],
  threads:["Threads","Threads this persona has contributed to"],
  sources:["Sources","Documents kept here"],
  tasks:["Tasks","Tasks in this workspace"],
  seams:["Seams","Seams in this task"],
  projects:["Projects","Projects linked here"],
  add:["Add","Add projects"],
  notes:["Notes","Find notes and return to a passage"],
  tags:["Tags","Manage tags and find tagged passages"],
  reports:["Reports","Build and reopen saved reports"]
};

// One strip and one alignment boundary for every managed workspace.
export function workspaceStrip(kind, ui, uiHtml) {
  const project = kind === "projects";
  const sections = project ? ["threads","sources","add","notes","tags","reports"] : WORKSPACE_SECTIONS[kind];
  const trailing = sections.includes("add") ? "add" : "notes";
  const nav = document.createElement("nav");
  nav.className = "mira-tabs mira-tabs--sections";
  nav.setAttribute("aria-label",project ? ui("project.contents") : "Workspace sections");
  nav.innerHTML = sections.map(name => {
    const key = name === "add" ? "addTab" : name;
    const [label,hint] = project && !["notes","tags"].includes(name)
      ? [uiHtml("project."+key),ui("project."+key+"Tooltip")] : name === "add" && (kind === "workspaces" || kind === "tasks")
        ? [TEXT.add[0],codingAddHint(kind === "workspaces")] : TEXT[name];
    const active = project && name === "threads";
    const attributes = {"data-project-section":name,"data-local-ui-tooltip":hint};
    if (active) attributes["aria-current"] = "page";
    return sectionTabMarkup(buttonMarkup(label,{className:name === "reports" ? "mira-tooltip--below-end" : "",attributes}),
      {active,trailing:name === trailing});
  }).join("");
  return nav;
}

export function buildWorkspaceNav(kind,onSelect) {
  const nav = workspaceStrip(kind);
  nav.dataset.workspaceNav = "";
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
