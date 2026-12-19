import { iconMarkup } from "./icons.js";
import { embeddedFieldClass, styleFramedField, buildSearchLabel } from "./control-field.js";
export * from "./control-notice.js";
export * from "./control-tab.js";
import { buildList, buildColumnRow, buildColumnCell } from "./control-list.js";
export * from "./control-list.js";
export * from "./control-status.js";
export * from "./control-form.js";
export * from "./control-tooltip.js";
import { buildDropdownChevron } from "./control-dropdown.js";
export { buildDropdownChevron };
export { styleActionMenu, styleActionMenuItem } from "./control-action-menu.js";
export { showDialogConfirmation, buildDialog, setDialogNarrow, buildScrollingBody, buildOptionalActions, buildDialogSummary } from "./control-dialog.js";
import { buildHeading } from "./control-heading.js";
export { buildHeading, headingMarkup } from "./control-heading.js";
export { enrolStockListRow, buildListRow, buildAreaCard, buildCardGroup, buildLineItemCard, cardActionColumn } from "./control-card.js";
import { buildTextField, textFieldClass, styleFieldGroup } from "./control-field.js";
export { fileDropMarkup, buildFieldLabel, buildTextField, textFieldMarkup, descriptionFieldMarkup } from "./control-field.js";
import { dropdownItem, mountDropdowns } from "./control-dropdown.js";
export { enrolMenuTriggers, editorMenuItems, dropdownTrigger, dropdownItem, dropdownCaption, dropdownField, buildDropdown, mountDropdowns, menuHeading } from "./control-dropdown.js";
import { styleActionButton, buttonMarkup, buildButton, buildAddRoundel } from "./control-button.js";
export { buildButton, infoButtonMarkup, buttonMarkup, buildHistoryArrow, buildDialogActions, buildAddRoundel, enrolAddRoundel, adoptComposerRoundel } from "./control-button.js";
import { styleChoice } from "./control-choice.js";
export { buildChoice, buildExportChoice } from "./control-choice.js";
import { buildMenuButton } from "./control-menu-button.js";
export { buildMenuButton, configureMenuButton, mountEditorSettingsButton } from "./control-menu-button.js";
import css from "./mira-css.generated.js";
import { rightPaneTitle } from "./icons.js";

// Shared grouped choices. Headings and rows scroll in one viewport.
export function buildEditorStack(createElement) {
  return createElement("section", { tag: "section", className: "mira-stack mira-stack--editor" });
}

export function buildChoiceGrid(group, selection, captions) {
  const viewport = buildList({className:"mira-list--choice-viewport"});
  const list = buildList({className:"mira-list--choice-grid"});
  const groups = buildColumnRow({header:true, className:"mira-row--choice-groups"});
  const columns = buildColumnRow({header:true, className:"mira-row--choice-columns"});
  const cell = text => { const node = buildColumnCell(); node.textContent = text; return node; };
  groups.append(cell(group), cell(selection));
  const headings = [...captions.map(cell), cell("")];
  columns.append(...headings);
  viewport.append(groups, columns, list);
  function setConflictVisibility(visible) {
    groups.firstElementChild.hidden = !visible;
    for (const cell of headings.slice(0,-1)) cell.hidden = !visible;
  }
  return {viewport, list, captions: headings, setConflictVisibility};
}

export function buildFieldChoice(input, label, field) {
  const row = document.createElement("label");
  row.className = "mira-choice-row mira-choice-row--field";
  const caption = document.createElement("span");
  caption.textContent = label;
  row.append(input, caption);
  if (field) row.append(field);
  return row;
}

export function sidebarCollectionMarkup({group, item, icon, open, title, options, add}, ui, uiHtml) {
  const createItem = dropdownItem(ui(add), {variant:"action"});
  createItem.dataset.add = item;
  return `<div class="mira-nav-section--group local-ui-sidebar-group${group === "libraries" ? " mira-nav-section--last" : ""}">
        <div class="mira-nav-section__heading local-ui-sidebar-group-heading"><div class="mira-nav-row--split local-ui-collection-nav">${buttonMarkup(`${icon}${buildDropdownChevron().outerHTML}`, {className:`mira-button--expand local-ui-collection-toggle-button local-ui-${group}-toggle-button`, attributes:{"aria-label":ui(open), "data-local-ui-tooltip":ui(open), "data-open-label":ui(open), "data-expandable":"false"}})}${buttonMarkup(`<span>${uiHtml(title)}</span>`, {className:`mira-nav-row__link local-ui-sidebar-link local-ui-${group}-page-link`})}</div>${buildMenuButton({ surface: "group", label: ui(options) }).outerHTML}<div class="local-ui-sidebar-group-menu" role="menu" hidden>${createItem.outerHTML}</div></div>
        <div class="mira-nav-section__items local-ui-sidebar-submenu mira-nav-section__children local-ui-sidebar-children local-ui-${item}-submenu" hidden></div>
      </div>`;
}

export function createAreaOverview({ id, icon, title, action, addTooltip, search, uiHtml, createHouseSelect, inlineSearch = false }) {
  const page = document.createElement("section");
  page.id = id;
  page.className = "mira-page local-ui-management-page local-ui-collection-overview";
  page.hidden = true;
  page.innerHTML = `<div>
    <header class="mira-page__heading local-ui-right-pane-header local-ui-projects-overview-header">
      ${rightPaneTitle(icon,title)}
      <div class="local-ui-projects-overview-controls">
        <template data-dropdown="card" class="local-ui-overview-sort" aria-label="${uiHtml("overview.sort")}">
          <option value="updated">${uiHtml("overview.sortUpdated")}</option>
          <option value="newest">${uiHtml("overview.sortNewest")}</option>
          <option value="name">${uiHtml("overview.sortName")}</option>
        </template>
        ${buildAddRoundel({label:action, tooltip:addTooltip, square:true}).outerHTML}
      </div>
    </header>
    ${buildList({className:"mira-list--grid local-ui-project-card-grid local-ui-pane-list"}).outerHTML}
  </div>`;
  mountDropdowns(page, createHouseSelect);
  if (search) {
    const sort = page.querySelector("select");
    const filter = buildSearchLabel();
    filter.classList.add("local-ui-project-search");
    filter.hidden = true;
    filter.append(buildTextField({variant:"areaSearch", type:"search", placeholder:search, label:search}));
    if (inlineSearch) {
      const button = buildButton("", {variant:"icon",className:"local-ui-thread-search"});
      button.innerHTML = iconMarkup("search");
      button.setAttribute("aria-label",search);
      button.dataset.localUiTooltip = search;
      button.setAttribute("aria-expanded","false");
      const input = filter.firstElementChild;
      const open = visible => {
        filter.hidden = !visible;
        button.setAttribute("aria-expanded",String(visible));
        if (visible) input.focus();
        else if (input.value) { input.value = ""; input.dispatchEvent(new Event("input")); }
      };
      input.addEventListener("focus", () => button.setAttribute("aria-expanded","true"));
      input.addEventListener("keydown", event => {
        if (event.key === "Escape") { event.stopPropagation(); open(false); button.focus(); }
      });
      button.addEventListener("click", () => open(filter.hidden));
      page.querySelector(".local-ui-projects-overview-controls").prepend(filter,button);
      return page;
    }
    page.querySelector("header").after(filter);
    sort.insertAdjacentHTML("beforeend", `<option value="search">${search}</option>`);
    let previous = sort.value;
    sort.addEventListener("change", () => {
      if (sort.value !== "search") { previous = sort.value; return; }
      sort.value = previous;
      filter.hidden = false;
      queueMicrotask(() => filter.firstElementChild.focus());
    });
    filter.addEventListener("focusout", () => { if (!filter.firstElementChild.value) filter.hidden = true; });
  }
  return page;
}

export function installStyleCentral() {
  const style = document.createElement("style");
  style.dataset.miraStylesheet = "true";
  style.textContent = css;
  return style;
}

export function createStyleCentral({ ui, createHouseSelect }) {
const rightPaneRoleClasses = Object.freeze({
  layout: ["mira-page__layout"], page: [], section: ["local-ui-right-pane-content-section"], header: ["mira-page__heading","local-ui-right-pane-header"], title: ["mira-heading","local-ui-right-pane-title"],
  scroll: ["mira-page__scroll"], footer: ["mira-page__footer"], subheading: ["mira-heading--section","local-ui-right-pane-subheading"], meta: ["mira-card__meta","local-ui-pane-item-meta"], "line-item": ["mira-card"],
  "empty-state": ["mira-page__empty","local-ui-right-pane-empty-state"], field: [textFieldClass], select: ["local-ui-house-select"],
  choice: [], "inline-form": ["mira-action-row","mira-action-row--pane", "local-ui-right-pane-inline-form"], action: ["local-ui-right-pane-action"]
});
const rightPaneModifierClasses = Object.freeze({
  card: "mira-card--area", expanded: "mira-card--expanded",
  "tool-columns": "local-ui-tool-row", destructive: "local-ui-create-cancel", credential: "local-ui-right-pane-credential",
  numeric: "local-ui-right-pane-numeric", "content-sized": embeddedFieldClass, "selectable-row": "local-ui-selectable-row",
  "provider-code": "mira-card--inline-editor"
});
function enrolRightPaneElement(node, role, modifiers = []) {
  if (!(node instanceof Element) || !Object.hasOwn(rightPaneRoleClasses, role)) return node;
  const requestedModifiers = [...new Set(modifiers)].filter(Boolean);
  const validModifiers = requestedModifiers.filter((modifier) => Object.hasOwn(rightPaneModifierClasses, modifier));
  node.dataset.localUiRightPaneRole = role;
  node.dataset.localUiRightPaneModifiers = requestedModifiers.join(" ");
  node.classList.add(...rightPaneRoleClasses[role], ...validModifiers.map((modifier) => rightPaneModifierClasses[modifier]));
  if (role === "field") styleFramedField(node, validModifiers.includes("content-sized"));
  if (role === "line-item") {
    node.dataset.localUiCard = "true";
    node.classList.toggle("mira-card--line",node.classList.contains("local-ui-settings-line-item"));
  }
  if (role === "layout") node.dataset.localUiRightPaneLayout = "true";
  if (role === "scroll") node.dataset.localUiRightPaneScroll = "true";
  if (role === "footer") { node.dataset.localUiRightPaneFooter = "true"; node.classList.add("mira-dialog-actions", "mira-action-row"); }
  return node;
}
function createRightPaneElement(role, { tag = "div", text = "", className = "", modifiers = [] } = {}) {
  const node = role === "subheading" && tag === "div" ? buildHeading("section") : document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return enrolRightPaneElement(node, role, modifiers);
}
function setRightPaneModifier(node, modifier, enabled) {
  if (!(node instanceof Element) || !Object.hasOwn(rightPaneModifierClasses, modifier)) return;
  const modifiers = new Set((node.dataset.localUiRightPaneModifiers || "").split(/\s+/).filter(Boolean));
  if (enabled) modifiers.add(modifier);
  else modifiers.delete(modifier);
  node.dataset.localUiRightPaneModifiers = [...modifiers].join(" ");
  node.classList.toggle(rightPaneModifierClasses[modifier], enabled);
}
function createRightPaneAction(label, { surface = "default", type = "button" } = {}) {
  const button = enrolRightPaneElement(buildButton(label, {type}), "action");
  return styleActionButton(button, surface);
}
const createRightPaneField = (placeholder, type = "text", variant = "standard") => {
  const modifiers = type === "password" ? ["credential"] : type === "number" ? ["numeric"] : [];
  return enrolRightPaneElement(buildTextField({type, placeholder, variant}), "field", modifiers);
};
function attachSecretToggle(input, control = input?.parentElement) {
  if (!(input instanceof HTMLInputElement) || !(control instanceof Element)) return null;
  control.dataset.localUiSettingsSecretControl = "true";
  styleFieldGroup(control, "key", input);
  input.dataset.localUiSettingsScalarInput = "true";
  input.type = "password";
  input.spellcheck = false;
  input.autocomplete = "off";
  let toggle = control.querySelector(".local-ui-settings-secret-toggle");
  if (!toggle) {
    toggle = buildButton("", {variant:"secretToggle"});
    toggle.dataset.visible = "false";
    toggle.innerHTML = iconMarkup("showSecret", { className: "mira-icon--field local-ui-secret-show" }) + iconMarkup("hideSecret", { className: "mira-icon--field local-ui-secret-hide" });
    toggle.addEventListener("click", () => {
      const visible = input.type === "password";
      input.type = visible ? "text" : "password";
      toggle.dataset.visible = String(visible);
      const label = ui(visible ? "preferences.hideApiKey" : "preferences.showApiKey");
      toggle.setAttribute("aria-label", label);
      toggle.dataset.localUiTooltip = label;
    });
    control.append(toggle);
  }
  const label = ui(input.type === "password" ? "preferences.showApiKey" : "preferences.hideApiKey");
  toggle.setAttribute("aria-label", label);
  toggle.dataset.localUiTooltip = label;
  return toggle;
}
function createRightPaneLayout({ contentClass, titleMarkup }) {
  const layout = createRightPaneElement("layout");
  const page = createRightPaneElement("page");
  page.classList.add("mira-page__content");
  page.dataset.localUiRightPanePage = "true";
  const section = createRightPaneElement("section", { tag: "section" });
  section.classList.add("mira-page__section");
  section.dataset.localUiRightPaneSection = "true";
  const header = createRightPaneElement("header");
  const title = createRightPaneElement("title");
  title.innerHTML = titleMarkup;
  header.append(title);
  const scroll = createRightPaneElement("scroll", { className: contentClass });
  section.append(header, scroll);
  page.append(section);
  const footer = createRightPaneElement("footer");
  layout.append(page, footer);
  return { layout, page, section, header, scroll, footer };
}
function rightPaneModifiersFor(node) {
  return [
    node.classList.contains("mira-card--area") && "card",
    node.classList.contains("mira-card--expanded") && "expanded",
    node.matches("textarea") && "multiline",
    node.classList.contains("local-ui-tool-row") && "tool-columns",
    node.classList.contains("local-ui-create-cancel") && "destructive",
    node.matches('input[type="password"]') && "credential",
    node.matches('input[type="number"]') && "numeric",
    node.closest(".local-ui-project-search") && "content-sized",
    node.classList.contains("local-ui-selectable-row") && "selectable-row"
  ].filter(Boolean);
}
function rightPaneScopes(root = document) {
  const scopes = new Set();
  if (root instanceof Element && root.matches('[data-local-ui-right-pane-layout="true"],.local-ui-right-pane-shell')) scopes.add(root);
  for (const node of root.querySelectorAll?.('[data-local-ui-right-pane-layout="true"],.local-ui-right-pane-shell') || []) scopes.add(node);
  return [...scopes];
}
function enrolRightPane(root = document) {
  const scopes = rightPaneScopes(root);
  for (const scope of scopes) {
    if (scope.matches('[data-local-ui-right-pane-layout="true"]')) enrolRightPaneElement(scope, "layout");
    else enrolRightPaneElement(scope, "page");
    for (const node of scope.querySelectorAll('[data-local-ui-right-pane-page="true"],.local-ui-right-pane-shell')) enrolRightPaneElement(node, "page");
    for (const node of scope.querySelectorAll('[data-local-ui-right-pane-section="true"],.local-ui-settings-line-container')) enrolRightPaneElement(node, "section");
    for (const node of scope.querySelectorAll('.local-ui-right-pane-header')) enrolRightPaneElement(node, "header");
    for (const node of scope.querySelectorAll('.local-ui-right-pane-title,.local-ui-right-pane-header>:is(h1,h2,h3,[data-slot="dialog-title"])')) enrolRightPaneElement(node, "title");
    for (const node of scope.querySelectorAll('[data-local-ui-right-pane-scroll="true"]')) enrolRightPaneElement(node, "scroll");
    for (const [selector, part] of [
      ['[data-slot="radio-group-item"]', "mira-choice--pane-radio"],
      ['[data-slot="radio-group-indicator"] svg', "mira-choice__pane-indicator"],
      ['[data-slot="button"]', "mira-button--pane"],
      ['[data-slot="collapsible-trigger"]', "mira-button--pane-disclosure"]
    ]) {
      for (const element of scope.querySelectorAll(".mira-page__scroll " + selector)) element.classList.add(part);
    }
    for (const label of scope.querySelectorAll('[data-local-ui-right-pane-scroll="true"] :is(label,[data-slot="label"])')) label.classList.add("mira-field__caption");
    for (const node of scope.querySelectorAll('[data-local-ui-right-pane-footer="true"]')) enrolRightPaneElement(node, "footer");
    for (const node of scope.querySelectorAll('.local-ui-right-pane-subheading')) enrolRightPaneElement(node, "subheading");
    for (const node of scope.querySelectorAll('[data-local-ui-card]')) enrolRightPaneElement(node, "line-item", rightPaneModifiersFor(node));
    for (const node of scope.querySelectorAll('.local-ui-right-pane-empty-state')) enrolRightPaneElement(node, "empty-state");
    for (const node of scope.querySelectorAll('[data-local-ui-field],[data-local-ui-right-pane-role="field"],input:not([type="checkbox"]):not([type="radio"]),textarea')) enrolRightPaneElement(node, "field", rightPaneModifiersFor(node));
    for (const node of scope.querySelectorAll('select')) {
      enrolRightPaneElement(node, "select", rightPaneModifiersFor(node));
      const adapter = createHouseSelect(node);
      enrolRightPaneElement(adapter?.trigger, "select", rightPaneModifiersFor(node));
    }
    for (const node of scope.querySelectorAll('[data-slot="select-trigger"]')) enrolRightPaneElement(node, "select", rightPaneModifiersFor(node));
    for (const node of scope.querySelectorAll('input[type="checkbox"],input[type="radio"],[role="checkbox"],[role="radio"],[role="switch"]')) enrolRightPaneElement(node, "choice", rightPaneModifiersFor(node));
    for (const node of scope.querySelectorAll('.local-ui-right-pane-inline-form,.local-ui-create-actions')) enrolRightPaneElement(node, "inline-form");
    for (const node of scope.querySelectorAll('button:not([data-slot="select-trigger"]):not([role="checkbox"]):not([role="radio"]):not([role="switch"]),a[href]')) enrolRightPaneElement(node, "action", rightPaneModifiersFor(node));
  }
  return scopes;
}
function auditRightPanes(root = document) {
  const violations = [];
  for (const scope of rightPaneScopes(root)) {
    if (scope.matches('[data-local-ui-right-pane-layout="true"]')) {
      if (scope.querySelectorAll(':scope>[data-local-ui-right-pane-page="true"]').length !== 1) violations.push("layout-page-count");
      if (scope.querySelectorAll('[data-local-ui-right-pane-role="header"]').length !== 1) violations.push("layout-header-count");
      if (scope.querySelectorAll('[data-local-ui-right-pane-role="title"]').length !== 1) violations.push("layout-title-count");
      if (scope.querySelectorAll('[data-local-ui-right-pane-role="scroll"]').length !== 1) violations.push("layout-scroll-count");
      if (scope.querySelectorAll(':scope>[data-local-ui-right-pane-role="footer"]').length !== 1) violations.push("layout-footer-count");
    }
    for (const node of scope.querySelectorAll(':is(button,a[href],input,select,textarea,[role="checkbox"],[role="radio"],[role="switch"])')) {
      if (!node.dataset.localUiRightPaneRole) violations.push(`unmanaged-interactive:${node.tagName.toLowerCase()}.${[...node.classList].join(".")}`);
      const expectedRole = node.matches('select,[data-slot="select-trigger"]') ? "select" : node.matches('input[type="checkbox"],input[type="radio"],[role="checkbox"],[role="radio"],[role="switch"]') ? "choice" : node.matches('input,textarea') ? "field" : "action";
      if (node.dataset.localUiRightPaneRole && node.dataset.localUiRightPaneRole !== expectedRole) violations.push(`invalid-interactive-role:${expectedRole}:${node.dataset.localUiRightPaneRole}`);
      if (node.matches("select") && node.dataset.localUiHouseSelectSource !== "true") violations.push("unadapted-select");
    }
    for (const node of scope.querySelectorAll('[data-local-ui-right-pane-modifiers]')) {
      for (const modifier of node.dataset.localUiRightPaneModifiers.split(/\s+/).filter(Boolean)) if (!Object.hasOwn(rightPaneModifierClasses, modifier)) violations.push(`unknown-modifier:${modifier}`);
    }
  }
  return violations;
}
function applySharedControlClasses(root = document) {
  const selector = 'input:not([type]),input[type="text"],input[type="search"],input[type="number"],input[type="email"],input[type="url"],input[type="password"],textarea';
  for (const field of root.querySelectorAll(selector)) {
    if (field.closest("form.conversation-chat-form,.local-ui-project-search")) continue;
    field.classList.add(textFieldClass);
  }
  for (const input of root.querySelectorAll('input[type="checkbox"],input[type="radio"]')) styleChoice(input);
}
window.__localUiEnrolRightPanes = enrolRightPane;
window.__localUiAuditRightPanes = auditRightPanes;
  return Object.freeze({ rightPaneRoleClasses, rightPaneModifierClasses, enrolRightPaneElement, createRightPaneElement, setRightPaneModifier, createRightPaneAction, createRightPaneField, attachSecretToggle, createRightPaneLayout, rightPaneModifiersFor, rightPaneScopes, enrolRightPane, auditRightPanes, applySharedControlClasses });
}

// Apply the same frame and navigation contract to mounted stock and injected pages.
export function styleSettingsHost(host, compact) {
  host.classList.add("mira-page__host");
  host.dataset.localUiRightPaneHost = "true";
  host.dataset.localUiSettingsHost = "true";
  host.classList.add("mira-page--settings");
  if (compact !== undefined) host.classList.toggle("mira-page--compact",compact);
  if (compact !== undefined) host.dataset.localUiSettingsCompact = String(compact);
}

export function styleSettingsFrame(host, shell, page, section, content, frame) {
  const siblings = [...host.children].filter(child => child !== shell);
  const desktop = siblings.find(child => child.querySelector(":scope > nav"));
  const mobile = siblings.find(child => child !== desktop);
  for (const navigation of [desktop,mobile]) {
    for (const link of navigation?.querySelectorAll("a") ?? []) {
      link.classList.add("mira-nav-row--link");
      link.classList.toggle("mira-nav-row--section",link.hash.startsWith("#/settings/"));
    }
  }
  if (desktop) {
    desktop.dataset.localUiSettingsDesktopNavigation = "true";
    desktop.classList.add("mira-nav-section--desktop");
    for (const control of desktop.querySelectorAll("nav a, nav button")) control.classList.add("mira-nav-row--compactable");
  }
  if (mobile) {
    mobile.dataset.localUiSettingsMobileNavigation = "true";
    mobile.classList.add("mira-nav-section--mobile");
  }
  for (let layer = host.parentElement; layer && layer !== frame; layer = layer.parentElement) {
    layer.classList.add("mira-page__layer");
    layer.dataset.localUiRightPaneFrameLayer = "true";
  }
  shell.classList.add("mira-page__layout");
  shell.dataset.localUiRightPaneLayout = "true";
  page.classList.add("mira-page__content");
  page.dataset.localUiRightPanePage = "true";
  section.classList.add("mira-page__section");
  section.dataset.localUiRightPaneSection = "true";
  content.classList.add("mira-page__scroll");
  content.dataset.localUiRightPaneScroll = "true";
  const header = section.firstElementChild;
  header?.classList.add("mira-page__heading", "local-ui-right-pane-header");
  header?.querySelector("svg")?.classList.add("mira-icon--heading");
}

// Scroll lists reserve their scrollbar outside the content column; the width is platform-specific.
export function measureListGutter() {
  const probe = document.createElement("div");
  probe.className = "mira-list__measure";
  document.documentElement.append(probe);
  document.documentElement.style.setProperty("--mira-scrollbar-size", `${probe.offsetWidth - probe.clientWidth}px`);
  probe.remove();
}
