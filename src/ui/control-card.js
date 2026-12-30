import { buildButton } from "./control-button.js";
import { alignPickerLabel } from "./control-dropdown.js";
import { buildMenuButton } from "./control-menu-button.js";

const listRows = {
  projectChoice: ["label", "mira-row--management local-ui-management-row mira-row--selectable local-ui-selectable-row"],
  thread: ["div", "mira-row--management local-ui-management-row mira-row--entry local-ui-project-thread-row"],
  threadOverview: ["div", "mira-row--management local-ui-management-row mira-row--entry local-ui-project-thread-row local-ui-thread-overview-row"],
  source: ["div", "mira-row--trailing-action local-ui-source-row"],
  stagedSource: ["div", "mira-row--trailing-action local-ui-project-create-source-row"],
  review: ["div", "mira-row--columns mira-row--evidence"],
  addLocation: ["button", "local-ui-protected-location-add"],
  protectedLocation: ["div", "mira-card--line local-ui-settings-line-item mira-card--split-action"],
  managedTools: ["div", "mira-row--tools local-ui-tool-row mira-card--with-badge local-ui-managed-tool-row mira-tooltip--below"],
  archive: ["label", "mira-row--selectable mira-row--columns local-ui-archive-row"],
  singleArchive: ["label", "mira-row--selectable mira-row--columns local-ui-archive-row local-ui-archive-row--single"],
  area: ["article", "mira-card--area local-ui-project-card"]
};

export function buildListRow(variant) {
  const [tag, classes] = listRows[variant];
  const row = tag === "button" ? buildButton("", {variant:"row"}) : document.createElement(tag);
  row.dataset.localUiCard = "true";
  row.classList.add("mira-card", ...classes.split(" "));
  return row;
}

// Stock rows retain their elements and listeners when adopting the shared style.
const stockRows = {
  setting: ["local-ui-settings-line-item"],
  action: ["mira-card--action", "local-ui-settings-action-row"],
  tool: ["mira-row--tools","local-ui-tool-row"],
  mcpTool: ["mira-row--tools","local-ui-tool-row", "mira-card--with-badge"]
};

export function enrolStockListRow(row, variant) {
  row.dataset.localUiCard = "true";
  row.classList.add("mira-card", ...stockRows[variant]);
  if (variant === "setting") {
    const multiline = Boolean(row.querySelector("textarea"));
    row.classList.toggle("mira-card--expanded", multiline);
    row.classList.toggle("mira-card--line", !multiline);
  }
}

export function buildLineItemCard(createElement, identity, options) {
  return columnCard(createElement, identity, false, options);
}

// Instructions are block content, never a modifier on a line item.
export function buildGuidedCard(createElement, identity) {
  return columnCard(createElement, identity, true);
}

function columnCard(createElement, identity, guided, {nested = false, layout, depth = 0} = {}) {
  const heading = createElement("line-item", {className:(guided ? "mira-card--expanded mira-card--guided" : "mira-card--line") + " local-ui-settings-line-item mira-row--management local-ui-management-row local-ui-line-item-split mira-card--columns"});
  if (nested) heading.classList.add("mira-card--nested");
  if (["balanced", "tally"].includes(layout)) heading.classList.add("mira-card--" + layout);
  if (layout === "choice-grid" || layout === "tree") {
    heading.classList.add("mira-card--" + layout);
    if (depth === 1 || depth === 2) heading.classList.add("mira-card--level-" + depth);
  }
  heading.dataset.localUiCardLayout = "columns";
  const actions = createElement("inline-form", {tag:"span", className:"mira-card__controls local-ui-card-controls"});
  heading.append(identity, actions);
  return {heading, actions};
}
export function cardActionColumn(...contents) {
  const column = document.createElement("span");
  column.className = "mira-card__action-column local-ui-card-action-column";
  for (const item of contents) {
    if (!item.matches(".mira-button--text")) continue;
    if (item.hasAttribute("data-local-ui-picker-trigger")) alignPickerLabel(item);
    else item.classList.add("mira-button--aligned-label");
  }
  column.append(...contents);
  return column;
}
export function buildAreaCard({name, date, optionsLabel, onOpen, items, closeMenus, configureMenuSurface}) {
  const card = buildListRow("area");
  const open = buildButton("", {className:"mira-button--card local-ui-project-card-open"});
  const title = document.createElement("strong");
  title.textContent = name;
  open.append(title);
  if (date !== undefined) {
    const stamp = document.createElement("small");
    stamp.textContent = date;
    open.append(stamp);
  }
  open.addEventListener("click", onOpen);
  const menuButton = buildMenuButton({surface:"card", label:optionsLabel});
  const menu = document.createElement("div");
  menu.className = "local-ui-sidebar-group-menu";
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  menu.append(...items);
  menuButton.addEventListener("click", event => {
    event.stopPropagation();
    const opening = menu.hidden;
    closeMenus(opening ? menu : null);
    menu.hidden = !opening;
    menuButton.setAttribute("aria-expanded", String(opening));
  });
  card.append(open, menuButton, menu);
  configureMenuSurface(menu);
  return card;
}

export function buildCardGroup() {
  const group = document.createElement("div");
  group.className = "mira-card-group";
  return group;
}

export function styleScalarRow(control, row, width) {
  if (!control || !row) return;
  control.dataset.localUiSettingsScalarControl = "true";
  row.classList.add("mira-row--scalar");
  row.dataset.localUiSettingsScalarRow = "true";
  row.style.setProperty("--mira-settings-control-width", width);
}

// Stock disclosures retain their keyboard and toggle behavior when enrolled.
export function styleDisclosureCard(card, header, body, {flat = false} = {}) {
  card.classList.add("mira-card--disclosure");
  card.classList.toggle("mira-card--flat-header", flat);
  header?.classList.add("mira-card__disclosure-heading");
  body?.classList.add("mira-card__disclosure-body");
  // Retain the stock disclosure bindings and the vendor's action names.
  for (const toggle of card.querySelectorAll('button[data-slot="switch"][role="switch"]'))
    toggle.classList.add("mira-choice--native");
  for (const trigger of card.querySelectorAll('button[data-slot="collapsible-trigger"]'))
    trigger.classList.add("mira-button--pane-disclosure");
  for (const action of card.querySelectorAll('button[data-slot="button"][aria-label]')) {
    if (action.textContent.trim() || !action.querySelector("svg")) continue;
    action.classList.add("mira-button--icon");
    const label = action.getAttribute("aria-label");
    if (label && action.dataset.localUiFloatingItem !== label) {
      action.dataset.localUiFloatingItem = label;
      action.dataset.localUiSettingsTooltip = "true";
    }
  }
}

export function styleChoiceTableHeader(header) {
  header?.classList.add("mira-row--choice-head");
}
