import { hideInlineDescription } from "./control-tooltip.js";
import { styleCompactNumber, styleParameterWidths } from "./control-field.js";
import { styleChoiceSection } from "./control-list.js";
import { styleChoiceTableHeader, styleScalarRow } from "./control-card.js";
import { buildCountHeading } from "./control-heading.js";
import { styleSettingChoice, styleSettingChoiceRow } from "./control-choice.js";
import { buildButton, enrolStockListRow } from "./style-central.js";
// The interface's own Import/Export rows (D16); Import settings goes once "From a backup file" reads its file (S8, M1).
const REPLACED_STOCK_ROWS = ["Import conversations", "Export conversations", "Delete all conversations", "Export settings", "Import settings"];

export function settingsControlRow(settingsContent, control) {
  if (!control) return null;
  const wrappedLabel = control.closest("label");
  if (wrappedLabel) return wrappedLabel;
  const id = control.id || "";
  const label = id ? settingsContent.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
  if (!label) return control.parentElement;
  let row = label;
  while (row && !row.contains(control)) row = row.parentElement;
  return row === settingsContent ? control.parentElement : row;
}

export function createLineEnroller(settingsContent) {
  return (row) => {
    if (!row || row === settingsContent || row.matches("h1,h2,h3,h4,legend")) return;
    enrolStockListRow(row, "setting");
    if (!row.closest("#local-ui-hover-tip-settings,#local-ui-context-budget-settings")) {
      let container = row;
      while (container.parentElement && container.parentElement !== settingsContent) container = container.parentElement;
      if (container.parentElement === settingsContent) container.classList.add("mira-list__section","local-ui-settings-line-container");
    }
  };
}

export function suppressStockControls(settingsContent, settingsRoute) {
  // R3.3 permits only finite, explicitly mapped completion controls. The
  // stock Custom JSON field is an arbitrary request-body bag, so keep it
  // out of the completed MIRA settings surface without altering MIRA UI.
  const stockCustomJson = settingsContent.querySelector("#customJson");
  const stockCustomJsonRow = settingsControlRow(settingsContent, stockCustomJson);
  if (stockCustomJsonRow) {
    stockCustomJsonRow.hidden = true;
    stockCustomJsonRow.dataset.localUiSuppressedStockCustomJson = "true";
  }
  const unusedGeneral = settingsRoute === "general" ? ["apiKey", "autoMicOnEmpty", "enableContinueGeneration"] : [];
  // HACCU replaces the vendor model selector, badges and tab strip.
  const replacedDisplay = settingsRoute === "display" ? ["showRawModelNames", "showModelQuantization", "showModelTags", "showModelOrgName", "showModelOrgNameOnMobile", "showModelCapabilitiesInSelector", "groupModelsByFamily", "conversationTabs"] : [];
  // Pi publishes reasoning on persistence, not while pending. The stock
  // file glob service is unavailable; existing file mention labels still work.
  const unavailable = settingsRoute === "display" ? ["showThoughtInProgress"]
    : settingsRoute === "agentic" ? ["mentionSearchMaxDepth"] : [];
  for (const id of [...unusedGeneral, ...replacedDisplay, ...unavailable, "preEncodeConversation", "disableReasoningParsing", "excludeReasoningFromContext", "jsSandboxEnabled", "symbolicMathEnabled"]) {
    const stockControlRow = settingsControlRow(settingsContent, settingsContent.querySelector(`#${id}`));
    if (!stockControlRow) continue;
    stockControlRow.hidden = true;
    stockControlRow.dataset.localUiSuppressedStockControl = id;
  }
}

export function reconcileToolsSurface(settingsContent) {
  settingsContent.classList.remove("space-y-2");
  settingsContent.classList.add("mira-list", "local-ui-pane-list", "mira-stack", "mira-stack--sections");
  for (const group of settingsContent.querySelectorAll(':scope>[data-slot="collapsible"]')) {
    group.classList.add("mira-list__section","mira-list--group","local-ui-settings-line-container", "local-ui-settings-tool-group");
    const trigger = group.querySelector(':scope>[data-slot="collapsible-trigger"]');
    if (!trigger) continue;
    if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
    trigger.tabIndex = -1;
    trigger.setAttribute("aria-hidden", "true");
    let subhead = group.querySelector(":scope>.local-ui-settings-tool-subhead");
    if (!subhead) {
      subhead = buildCountHeading();
      group.prepend(subhead);
    }
    const countNode = [...trigger.querySelectorAll("span")].find((span) => /^\d+ tools?$/.test(span.textContent.trim()));
    const labelNode = trigger.querySelector(".font-medium");
    const stockLabel = labelNode?.textContent.trim() || trigger.textContent.replace(countNode?.textContent || "", "").trim();
    subhead.firstElementChild.textContent = stockLabel;
    subhead.lastElementChild.textContent = countNode?.textContent.trim() || "";
    const collapsibleContent = group.querySelector(':scope>[data-slot="collapsible-content"]');
    collapsibleContent?.classList.add("mira-list--disclosed");
    const content = collapsibleContent?.querySelector(":scope>div");
    if (!content) continue;
    const rows = [...content.children];
    rows[0]?.classList.add("local-ui-tool-header");
    styleChoiceTableHeader(rows[0]);
    const toolColumnHeading = rows[0]?.firstElementChild;
    if (toolColumnHeading) {
      toolColumnHeading.textContent = "";
      toolColumnHeading.setAttribute("aria-hidden", "true");
    }
    for (const row of rows.slice(1)) {
      if (row.querySelectorAll('[role="checkbox"]').length < 2) continue;
      enrolStockListRow(row, "tool");
      for (const choice of row.querySelectorAll('[role="checkbox"]')) choice.parentElement?.classList.add("mira-row__choice","local-ui-tool-choice");
    }
  }
}

export function reconcileImportExportSurface(settingsContent, chatImport) {
  settingsContent.classList.remove("space-y-12");
  settingsContent.classList.add("mira-stack", "mira-stack--sections");
  for (const group of settingsContent.children) {
    const heading = group.querySelector(':scope>h3');
    const list = heading?.nextElementSibling;
    if (!heading || !list) continue;
    group.classList.add("mira-stack");
    heading.classList.add("local-ui-right-pane-subheading");
    list.classList.remove("space-y-8");
    list.classList.add("mira-stack");
    for (const row of list.children) {
      const title = row.querySelector(':scope>h4');
      const description = row.querySelector(':scope>p');
      const action = row.querySelector(':scope>button');
      if (!title || !action) continue;
      enrolStockListRow(row, "action");
      // D1, D16: the page's Import and Back up everything rows replace these rows of the interface's own.
      const replaced = REPLACED_STOCK_ROWS.find((name) => row.textContent.includes(name));
      if (replaced) { row.hidden = true; row.dataset.localUiSuppressedStockControl = replaced.toLowerCase().replaceAll(" ", "-"); continue; }
      if (row.dataset.localUiActionLabelsSwapped !== "true") {
        const actionLabel = [...action.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
        const titleLabel = title.textContent.trim();
        if (actionLabel && titleLabel) {
          title.textContent = actionLabel.textContent.trim();
          actionLabel.textContent = titleLabel;
          row.dataset.localUiActionLabelsSwapped = "true";
        }
      }
      if (description?.textContent.trim()) {
        title.classList.add("mira-tooltip--below");
        title.dataset.localUiTooltip = description.textContent.trim();
        title.dataset.localUiSettingsTooltip = "true";
        title.setAttribute("aria-description", description.textContent.trim());
        title.tabIndex = 0;
      }
    }
  }
  chatImport?.mount(settingsContent);
}

export function decorateSettingsIcons(settingsContent) {
  for (const icon of settingsContent.querySelectorAll("svg")) {
    if (icon.closest('.local-ui-settings-secret-toggle,[data-slot="select-trigger"],[role="checkbox"],[role="radio"],button')) continue;
    icon.dataset.localUiSettingsDecorativeIcon = "true";
    icon.setAttribute("aria-hidden", "true");
  }
}

export function reconcileChoiceControls(settingsContent, { toolsSettings, enrolSettingsLineItem, ui }) {
  for (const checkbox of settingsContent.querySelectorAll('input[type="checkbox"],[role="checkbox"]')) {
    styleSettingChoice(checkbox, "checkbox");
    const choiceRow = checkbox.parentElement;
    if (toolsSettings && checkbox.closest(".local-ui-tool-row")) continue;
    const multilineGroup = choiceRow.parentElement;
    if (multilineGroup?.parentElement === settingsContent && multilineGroup.querySelector("textarea")) multilineGroup.after(choiceRow);
    styleSettingChoiceRow(choiceRow);
    enrolSettingsLineItem(choiceRow);
  }
  for (const radio of settingsContent.querySelectorAll('[role="radio"]')) {
    styleSettingChoice(radio, "radio");
    const choiceRow = radio.parentElement;
    styleSettingChoiceRow(choiceRow);
    const copyWalker = document.createTreeWalker(choiceRow, NodeFilter.SHOW_TEXT);
    let copyNode;
    while ((copyNode = copyWalker.nextNode())) {
      if (copyNode.textContent.trim() !== "Generate title with LLM") continue;
      copyNode.textContent = copyNode.textContent.replace("Generate title with LLM", ui("preferences.generateConversationTitleWithLlm"));
      break;
    }
    enrolSettingsLineItem(choiceRow);
    const choiceList = radio.closest('[role="radiogroup"]');
    const subsection = choiceList?.parentElement;
    if (choiceList && subsection?.parentElement === settingsContent) {
      styleChoiceSection(choiceList, subsection);
      const heading = [...subsection.children].find((child) => child.matches('[data-slot="label"],h1,h2,h3,h4'));
      if (heading) heading.hidden = true;
    }
  }
}

export function reconcileScalarControls(settingsContent, { enrolSettingsLineItem, attachSecretToggle }) {
  const textMeasureCanvas = document.createElement("canvas");
  const textMeasureContext = textMeasureCanvas.getContext("2d");
  const measuredControlWidth = (control, values, { min = 56, max = 220, adornment = 0 } = {}) => {
    const style = getComputedStyle(control);
    textMeasureContext.font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const widest = Math.max(0, ...values.filter(Boolean).map((value) => textMeasureContext.measureText(String(value).trim()).width));
    const borders = (Number.parseFloat(style.borderLeftWidth) || 0) + (Number.parseFloat(style.borderRightWidth) || 0);
    return `${Math.ceil(Math.min(max, Math.max(min, widest + (2 * 8) + adornment + borders)))}px`;
  };
  const sizeTextControl = (input, control, row, { min = 56, max = 220, responsiveWidth = "" } = {}) => {
    const sync = () => styleScalarRow(control, row, responsiveWidth || measuredControlWidth(input, [input.value, input.placeholder], { min, max }));
    sync();
    if (input.dataset.localUiContentWidthBound === "true") return;
    input.dataset.localUiContentWidthBound = "true";
    input.addEventListener("input", sync);
    input.addEventListener("change", sync);
  };
  const selectText = (trigger) => trigger.querySelector(":scope > :first-child")?.textContent.trim() || trigger.textContent.trim();
  const sizeSelectControl = (trigger, control, row, optionLabels = []) => {
    const cached = JSON.parse(trigger.dataset.localUiOptionLabels || "[]");
    const labels = [...new Set([...cached, ...optionLabels, selectText(trigger)].filter(Boolean))];
    trigger.dataset.localUiOptionLabels = JSON.stringify(labels);
    styleScalarRow(control, row, measuredControlWidth(trigger, labels, { min: 58, max: 220, adornment: 14 }));
  };
  for (const input of settingsContent.querySelectorAll('input[data-slot="input"]:not([type="checkbox"])')) {
    const identity = `${input.id || ""} ${input.name || ""}`;
    const valueIsNumeric = input.value.trim() !== "" && Number.isFinite(Number(input.value));
    const compact = input.type === "number" || valueIsNumeric || /(?:len|length|max|min|limit|token|size|count|timeout|temp|penalty|top.?[pk]|seed)/i.test(identity);
    const secret = /api.?key/i.test(identity);
    const control = input.parentElement;
    const row = control?.parentElement;
    if (!row?.querySelector(`label[for="${CSS.escape(input.id)}"]`)) continue;
    enrolSettingsLineItem(row);
    input.dataset.localUiSettingsScalarInput = "true";
    if (compact) styleCompactNumber(input);
    sizeTextControl(input, control, row, secret ? { min: 440, max: 440, responsiveWidth: "min(440px,70%)" } : compact ? { min: 44, max: 112 } : { min: 72, max: 220 });
    if (secret) attachSecretToggle(input, control);
  }
  for (const trigger of settingsContent.querySelectorAll('[data-slot="select-trigger"]')) {
    const control = trigger.parentElement;
    const row = control?.parentElement;
    const source = control.querySelector(":scope > select[data-local-ui-house-select-source]");
    if (!row?.matches("[data-local-ui-settings-preference]") && !row?.querySelector('label[data-slot="label"]')) continue;
    enrolSettingsLineItem(row);
    trigger.dataset.localUiSettingsScalarSelect = "true";
    const openListbox = trigger.getAttribute("aria-expanded") === "true" ? document.querySelector('[role="listbox"][data-state="open"],[data-slot="select-content"][data-state="open"]') : null;
    const options = openListbox ? [...openListbox.querySelectorAll('[role="option"],[data-slot="select-item"]')].map((option) => option.textContent.trim()) : [];
    sizeSelectControl(trigger, control, row, source ? Array.from(source.options, option => option.text) : options);
  }
  for (const select of settingsContent.querySelectorAll("select:not([data-local-ui-house-select-source])")) {
    const row = settingsControlRow(settingsContent, select);
    if (!row) continue;
    enrolSettingsLineItem(row);
    select.dataset.localUiSettingsScalarSelect = "true";
    const width = measuredControlWidth(select, [...select.options].map((option) => option.textContent), { min: 58, max: 220 });
    select.style.setProperty("width", width, "important");
    select.style.setProperty("margin-left", "auto", "important");
  }
  for (const control of settingsContent.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]),textarea,select')) {
    enrolSettingsLineItem(settingsControlRow(settingsContent, control));
  }
  for (const input of settingsContent.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([data-local-ui-settings-scalar-input="true"])')) {
    const measureOptions = input.type === "number" ? { min: 44, max: 112 } : { min: 56, max: 220 };
    const width = measuredControlWidth(input, [input.value, input.placeholder], measureOptions);
    input.style.setProperty("width", width, "important");
    input.style.setProperty("margin-left", "auto", "important");
    input.style.setProperty("justify-self", "end", "important");
    if (input.dataset.localUiContentWidthBound === "true") continue;
    input.dataset.localUiContentWidthBound = "true";
    const sync = () => input.style.setProperty("width", measuredControlWidth(input, [input.value, input.placeholder], measureOptions), "important");
    input.addEventListener("input", sync);
    input.addEventListener("change", sync);
  }
}

export function reconcileControlDescriptions(settingsContent) {
  const describedControlSelector = 'input,textarea,[role="checkbox"],[role="radiogroup"],[data-slot="select-trigger"],[data-slot="button"]';
  for (const description of settingsContent.querySelectorAll("p.text-muted-foreground")) {
    let group = description.parentElement;
    while (group && group !== settingsContent && !group.querySelector(describedControlSelector)) group = group.parentElement;
    if (!group || group === settingsContent) continue;
    const label = description.parentElement.querySelector("label") || group.querySelector("label");
    const copy = description.textContent.trim();
    if (!label || !copy) continue;
    label.classList.add("mira-tooltip--below");
    label.dataset.localUiTooltip = copy;
    label.dataset.localUiSettingsTooltip = "true";
    label.setAttribute("aria-description", copy);
    if (!label.hasAttribute("tabindex")) label.tabIndex = 0;
    hideInlineDescription(description);
  }
}

export function reconcileParameterDefaults(settingsContent, settingsRoute, modelSelector) {
  const uniformParameterInputs = settingsRoute === "sampling" || settingsRoute === "penalties";
  styleParameterWidths(settingsContent, uniformParameterInputs);
  if (!uniformParameterInputs) return;
  const serverParameterKey = (input) => input.id === "typ_p" ? "typical_p" : input.id;
  const displayParameterValue = (value) => {
    if (Array.isArray(value)) return value.join(",");
    if (typeof value === "number" && Number.isFinite(value)) return String(Number(value.toFixed(6)));
    return value == null ? "" : String(value);
  };
  for (const input of settingsContent.querySelectorAll('input[data-slot="input"]:not([type="checkbox"]):not([type="radio"])')) {
    const placeholderDefault = input.placeholder.match(/^Default:\s*(.+)$/i)?.[1]?.trim() || "";
    const serverDefault = displayParameterValue(modelSelector.generationDefaults()[serverParameterKey(input)]);
    const defaultValue = placeholderDefault || serverDefault;
    if (!defaultValue) continue;
    if (!input.value.trim()) input.value = defaultValue;
    input.placeholder = "";
    const control = input.closest('[data-local-ui-settings-scalar-control="true"]') || input.parentElement;
    control.classList.add("mira-tooltip--below");
    control.dataset.localUiTooltip = `Default: ${defaultValue}`;
    control.dataset.localUiSettingsTooltip = "true";
    control.setAttribute("aria-description", `Default: ${defaultValue}`);
  }
}

export function reconcileSettingsFooter(settingsPage, settingsShell, { alignFooter, ui, general }) {
  const stockStorageNote = [...settingsPage.querySelectorAll("p")].find((paragraph) => /settings are saved in browser(?:'s)? localstorage/i.test(paragraph.textContent.trim()));
  stockStorageNote?.parentElement?.setAttribute("hidden", "");
  const settingsFooter = settingsShell.children.length > 1 ? settingsShell.lastElementChild : null;
  settingsFooter?.setAttribute("data-local-ui-right-pane-footer", "true");
  settingsFooter?.classList.add("mira-dialog-actions");
  alignFooter();
  const resetSettings = settingsFooter?.firstElementChild?.querySelector("button") || null;
  const saveSettings = settingsFooter?.querySelector(":scope > button:last-of-type") || null;
  // Keep the Svelte reload control in its own tree. Delegate the footer
  // action to that control only while its General section is mounted.
  const reload = general && [...general.querySelectorAll(":scope > div > button")].find(button => button.textContent.trim() === "Reload app");
  const prior = settingsFooter?.querySelector("[data-local-ui-reload]");
  if (prior && (prior.reloadOwner !== reload || prior.previousElementSibling !== resetSettings)) {
    prior.reloadOwner.hidden = false;
    prior.remove();
  }
  if (reload && !resetSettings) reload.hidden = false;
  if (reload && resetSettings && !prior?.isConnected) {
    const action = buildButton(ui("preferences.reload"), {variant:"action"});
    action.dataset.localUiReload = "true";
    action.reloadOwner = reload;
    action.addEventListener("click", () => { if (reload.isConnected) reload.click(); });
    reload.hidden = true;
    resetSettings.after(action);
  }
  const reloadAction = settingsFooter?.querySelector("[data-local-ui-reload]") || null;
  resetSettings?.parentElement.classList.toggle("mira-dialog-actions--equal", Boolean(reloadAction));
  const setFooterAction = (button, label, tip) => {
    if (button.textContent !== label) button.textContent = label;
    button.dataset.localUiSettingsTooltip = "true";
    if (button.dataset.localUiFloatingItem !== tip) {
      button.dataset.localUiFloatingItem = tip;
      button.setAttribute("aria-description", tip);
    }
  };
  if (resetSettings) setFooterAction(resetSettings, ui("common.reset"), ui("preferences.resetTip"));
  if (reloadAction) setFooterAction(reloadAction, ui("preferences.reload"), ui("preferences.reloadTip"));
  if (saveSettings) {
    saveSettings.textContent = ui("common.save");
    saveSettings.dataset.localUiStockSettingsSave = "true";
    saveSettings.hidden = true;
    saveSettings.setAttribute("aria-hidden", "true");
    saveSettings.tabIndex = -1;
  }
  resetSettings?.classList.add("mira-button--action", "local-ui-create-cancel");
  saveSettings?.classList.add("local-ui-save");
  resetSettings?.setAttribute("data-local-ui-action", "secondary");
  saveSettings?.setAttribute("data-local-ui-action", "primary");
}
