import { addSvg, iconMarkup } from "./icons.js";

const buttonClasses = {
  row: "mira-button--row",
  dismiss: "mira-button--dismiss",
  action: "mira-button--action",
  primary: "mira-button--action mira-button--primary",
  roundel: "mira-button--roundel",
  icon: "mira-button--icon",
  destination: "mira-button--icon mira-button--destination",
  info: "mira-button--header local-ui-info-toggle",
  knowledgeInfo: "mira-button--header local-ui-info-toggle local-ui-knowledge-info",
  projectInfo: "mira-button--header local-ui-info-toggle local-ui-project-info",
  closeModel: "mira-button--header local-ui-model-close",
  closeExport: "mira-button--header local-ui-export-format-close",
  closeArchive: "mira-button--header local-ui-archive-close",
  closeTab: "mira-tab__close local-ui-chat-tab-close",
  fileMenu: "mira-button--menu-label local-ui-file-button",
  googleSignIn: "local-ui-google-signin",
  exit: "local-ui-exit",

  portfolioSave: "mira-button--action local-ui-portfolio-membership-save",
  learnMore: "mira-button--action local-ui-notice-more",
  acknowledge: "mira-button--action mira-button--primary local-ui-notice-accept",
  exportFile: "mira-button--action mira-button--primary local-ui-export-create",
  archiveCancel: "mira-button--action local-ui-archive-cancel",
  archiveSave: "mira-button--action mira-button--primary local-ui-archive-create local-ui-save",
  exportCancel: "mira-button--action local-ui-export-cancel",
  exportSelection: "mira-button--action mira-button--primary local-ui-export-selected",
  modelCancel: "mira-button--action local-ui-model-cancel",
  loadModel: "mira-button--action mira-button--primary mira-pulse--busy local-ui-model-use",
  membershipCancel: "mira-button--action local-ui-thread-manager-cancel",
  membershipAdd: "mira-button--action local-ui-thread-manager-save",
  threadSettingsSave: "mira-button--action mira-button--commit local-ui-thread-settings-save",
  tabTitle: "mira-tab__title local-ui-chat-tab-title",

  cancel: "mira-button--action local-ui-create-cancel",
  save: "mira-button--action mira-button--primary local-ui-save",
  newServer: "mira-button--action mira-button--primary local-ui-mcp-new-button",
  copyDeviceCode: "mira-button--field-icon local-ui-settings-secret-toggle",
  sidebarRecord: "local-ui-sidebar-record-open mira-nav-row__label local-ui-sidebar-suboption-label",
  sidebarLink: "local-ui-sidebar-item mira-nav-row__link local-ui-sidebar-link mira-nav-row--flush mira-nav-row--primary local-ui-sidebar-primary-row mira-nav-row--single local-ui-sidebar-primary-row--single",
  speakerDot: "mira-button--dot",
  swatch: "mira-button--swatch",
  detail: "mira-button--disclosure local-ui-persona-detail",
  conferenceDetail: "mira-button--disclosure mira-pulse--during-turn local-ui-persona-detail local-ui-conference-toggle",
  thread: "mira-button--entry",
  secretToggle: "mira-button--field-icon local-ui-settings-secret-toggle",
  threadOverview: "mira-button--entry mira-button--columns",
};

// The owning form decides what each action does and which action submits it.
export function buildButton(label, {type = "button", variant, className} = {}) {
  const button = document.createElement("button");
  if (type !== null) button.type = type;
  button.className = ["mira-button", buttonClasses[variant], className].filter(Boolean).join(" ");
  button.textContent = label;
  return button;
}

// Page templates supply only escaped UI copy or fixed, trusted icon markup here.
export function buttonMarkup(labelHtml, {attributes = {}, ...options} = {}) {
  const button = buildButton("", options);
  for (const [name, value] of Object.entries(attributes)) button.setAttribute(name, value);
  button.innerHTML = labelHtml;
  return button.outerHTML;
}

export function infoButtonMarkup(label, controls, variant = "info") {
  return buttonMarkup("i", {variant, attributes:{"aria-label":label, "aria-expanded":"false", "aria-controls":controls}});
}

export function buildHistoryArrow(direction, label) {
  const button = buildButton("", {className:"mira-button--direction"});
  button.dataset.direction = direction;
  if (direction === "home") button.innerHTML = iconMarkup("home",{size:"md",bold:true});
  button.setAttribute("aria-label", label);
  button.dataset.localUiTooltip = label;
  return button;
}

export function buildDialogActions(cancelLabel, confirmLabel, {surface = "dialog", submit = false} = {}) {
  if (surface !== "dialog" && surface !== "message") throw new TypeError("Unknown dialog action surface");
  const row = document.createElement("div");
  row.className = "mira-dialog-actions " + (surface === "message" ? "mira-dialog-actions--center local-ui-message-dialog-actions" : "local-ui-dialog-actions");
  const cancel = buildButton(cancelLabel, {variant:"action"});
  row.append(cancel);
  if (confirmLabel === undefined) return {row, cancel};
  const confirm = buildButton(confirmLabel, {variant:"primary", type:submit ? "submit" : "button"});
  confirm.dataset.localUiAction = "primary";
  row.append(confirm);
  return {row, cancel, confirm};
}

export function styleActionButton(button, surface) {
  if (surface === "text") {
    button.dataset.localUiTextAction = "true";
    button.classList.add("mira-button--text");
  } else if (surface === "primary") {
    button.classList.add("mira-button--action", "mira-button--primary", "local-ui-save");
  } else if (surface === "default") {
    button.classList.add("mira-button--action");
  } else {
    throw new TypeError("Unknown right pane action surface");
  }
  return button;
}

// Stock Add owns the mounted target and hover; replace, never stack, size variants.
export function adoptComposerRoundel(button, stockAdd, pulse = false) {
  const classes = stockAdd.className + (pulse ? " animate-pulse" : "");
  if (button.className !== classes) button.className = classes;
}

export function enrolSendRoundel(element) {
  element.classList.add("local-ui-composer-send", "mira-button--send");
  element.dataset.localUiRoundel = "true";
  return element;
}

export function enrolAddRoundel(element) {
  element.dataset.localUiAddControl = "true";
  element.classList.add("mira-button--add");
  return element;
}

export function buildAddRoundel({label, tooltip, href, square = false}) {
  const element = href === undefined
    ? buildButton("", {className:"local-ui-projects-new"})
    : document.createElement("a");
  if (href !== undefined) {
    element.href = href;
    element.title = label;
  } else {
    element.dataset.localUiTooltip = tooltip;
  }
  enrolAddRoundel(element);
  element.classList.toggle("mira-button--square",square);
  if (square) element.classList.add("mira-tooltip--below-end");
  element.setAttribute("aria-label", label);
  element.innerHTML = addSvg();
  return element;
}
