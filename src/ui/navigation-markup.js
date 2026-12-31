import { iconMarkup } from "./icons.js";
import { buildButton, buildDropdownChevron, buildTooltip, sidebarCollectionMarkup } from "./style-central.js";
export function buildNavigationRow() {
  const row = document.createElement("div");
  row.className = "mira-nav-row local-ui-sidebar-item local-ui-sidebar-suboption";
  return row;
}

export function buildConversationStart(label, icon = "newThread") {
  const start = buildButton("", {variant:"sidebarLink"});
  start.dataset.localUiTooltip = label;
  start.innerHTML = iconMarkup(icon, {size:"md", className:"local-ui-new-chat-icon"});
  const caption = document.createElement("span");
  caption.className = "mira-nav-row__caption";
  caption.textContent = label;
  start.append(caption);
  return start;
}

export function createSidebarElements(ui, uiHtml) {
    const sidebarProjects = document.createElement("section");
    sidebarProjects.className = "mira-nav-collections";
    sidebarProjects.id = "local-ui-sidebar-projects";
    const collections = [
      {group:"portfolios", hint:"navigation.portfoliosHint", item:"portfolio", open:"navigation.openPortfolios", title:"navigation.portfolios",
        options:"navigation.portfolioOptions", add:"navigation.newPortfolio", icon:iconMarkup("portfolios", { className: "mira-icon--category local-ui-collection-category-icon" })},
      {group:"projects", hint:"navigation.projectsHint", item:"project", open:"project.openOverview", title:"navigation.projects",
        options:"navigation.projectOptions", add:"navigation.newProject", icon:iconMarkup("projects", { className: "mira-icon--category local-ui-collection-category-icon" })},
      {group:"personas", hint:"navigation.personasHint", item:"persona", open:"navigation.openPersonas", title:"navigation.personas",
        options:"navigation.personaOptions", add:"navigation.newPersona", icon:iconMarkup("personas", { className: "mira-icon--category local-ui-collection-category-icon" })},
      {group:"libraries", item:"library", open:"navigation.openSharedSources", title:"navigation.sharedSources",
        options:"navigation.sharedSourceOptions", add:"navigation.newSharedSource", icon:iconMarkup("sources", { className: "mira-icon--category local-ui-collection-category-icon" })}
    ];
    sidebarProjects.innerHTML = `
      ${collections.map(collection => sidebarCollectionMarkup(collection, ui, uiHtml)).join("\n      ")}
    `;
    for (const row of sidebarProjects.querySelectorAll(".local-ui-collection-nav")) row.classList.add("local-ui-sidebar-item", "mira-nav-row--primary", "local-ui-sidebar-primary-row", "mira-nav-row--split");

    const sidebarMain = document.createElement("div");
    sidebarMain.className = "local-ui-sidebar-main mira-nav-section--inset";
    const sidebarNewThread = buildConversationStart(ui("navigation.newChat"));
    sidebarMain.append(sidebarNewThread, sidebarProjects);

    const sidebarFooter = document.createElement("div");
    sidebarFooter.className = "mira-nav-section--footer local-ui-sidebar-settings-bottom mira-nav-section--inset";
    sidebarFooter.dataset.localUiSidebarFooter = "true";
    const sections = Object.fromEntries(collections.map(({group}) => [group, {
      toggle: sidebarProjects.querySelector(`.local-ui-${group}-toggle-button`),
      link: sidebarProjects.querySelector(`.local-ui-${group}-page-link`)
    }]));
    const sidebarTooltip = buildTooltip("local-ui-sidebar-tooltip");
    return {sidebarProjects, sidebarMain, sidebarNewThread, sidebarFooter, sidebarTooltip, sections};
}

export function createChatTabStrip(ui) {
  const chatTabs = document.createElement("nav");
  chatTabs.className = "mira-tabs mira-tabs--threads local-ui-chat-tabs";
  chatTabs.setAttribute("aria-label", ui("navigation.openChats"));
  return chatTabs;
}

export function styleSidebarState(aside, expanded) {
  aside.classList.add("mira-nav-collections__host");
  aside.dataset.localUiExpanded = String(expanded);
}

export function styleChatViewport(container) {
  container.dataset.localUiChatScroll = "true";
  container.classList.add("mira-page__chat-scroll");
}

export function styleChatLayout(documentRoot, enabled) {
  documentRoot.dataset.localUiChatRoute = String(enabled);
  documentRoot.classList.toggle("mira-page--chat",enabled);
}
