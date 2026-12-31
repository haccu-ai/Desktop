import { reflectBulkChoice } from "./control-list.js";
import { styleActionButton } from "./control-button.js";
import { headingMarkup } from "./control-heading.js";
import { buildButton, enrolStockListRow, buildStatus, styleForm, textFieldMarkup, buildChoice } from "./style-central.js";
import { mountDropdowns } from "./style-central.js";
const themeModes = new Set(["system", "light", "dark"]);

export function applyInitialTheme({ storageKey = "LlamaUi.config" } = {}) {
  let theme = "system";
  try {
    const candidate = JSON.parse(localStorage.getItem(storageKey) || "{}").theme;
    if (themeModes.has(candidate)) theme = candidate;
  } catch {}
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  return theme;
}

export function createPreferences({ googleSignin, api, ui, uiHtml, createHouseSelect, sidebarTooltip, onDateFormatChanged, getTargetIdentity = () => null }) {
  const keys = Object.freeze({
    hover: "local-ui-hover-tips-enabled-v1", controlHover: "local-ui-control-hover-tips-enabled-v1",
    itemHover: "local-ui-item-hover-tips-enabled-v1", ellipsisHover: "local-ui-ellipsis-hover-tips-enabled-v1",
    settingsHover: "local-ui-settings-hover-tips-enabled-v1", sidebarMainHover: "local-ui-sidebar-main-hover-tips-enabled-v1",
    sidebarChildHover: "local-ui-sidebar-child-hover-tips-enabled-v1", spellCheck: "local-ui-spell-check-enabled-v1",
    dateFormat: "local-ui-date-format-v1", stockConfig: "LlamaUi.config"
  });
  let themeMode = applyInitialTheme({ storageKey: keys.stockConfig });
  let hoverTipsEnabled = localStorage.getItem(keys.hover) !== "false";
  let controlHoverTipsEnabled = localStorage.getItem(keys.controlHover) !== "false";
  let itemHoverTipsEnabled = localStorage.getItem(keys.itemHover) !== "false";
  let ellipsisHoverTipsEnabled = localStorage.getItem(keys.ellipsisHover) === "true";
  let settingsHoverTipsEnabled = localStorage.getItem(keys.settingsHover) !== "false";
  let sidebarMainHoverTipsEnabled = localStorage.getItem(keys.sidebarMainHover) !== "false";
  let sidebarChildHoverTipsEnabled = localStorage.getItem(keys.sidebarChildHover) !== "false";
  let spellCheckEnabled = localStorage.getItem(keys.spellCheck) !== "false";
  let dateFormat = new Set(["system", "dmy", "mdy", "ymd"]).has(localStorage.getItem(keys.dateFormat)) ? localStorage.getItem(keys.dateFormat) : "system";

  const generalTemplate = document.createElement("template");
  generalTemplate.innerHTML = `<label>${buildChoice({surface:"native", attributes:{"data-spell-check-setting":"enabled"}}).outerHTML} <span>${uiHtml("preferences.spellChecking")}</span></label><label><span>${uiHtml("preferences.dateFormat")}</span><template data-dropdown data-date-format-setting><option value="system">${uiHtml("preferences.dateSystem")}</option><option value="dmy">${uiHtml("preferences.dateDayFirst")}</option><option value="mdy">${uiHtml("preferences.dateMonthFirst")}</option><option value="ymd">${uiHtml("preferences.dateIso")}</option></template></label>`;
  mountDropdowns(generalTemplate.content, createHouseSelect);
  const generalControls = [...generalTemplate.content.children];
  for (const control of generalControls) { control.dataset.localUiSettingsPreference = "true"; control.classList.add("mira-choice-row--setting"); }
  const spellCheckSetting = generalControls[0].querySelector('[data-spell-check-setting="enabled"]');
  const dateFormatSetting = generalControls[1].querySelector("[data-date-format-setting]");
  const googleSearchRow = document.createElement("div");
  enrolStockListRow(googleSearchRow, "setting");
  googleSearchRow.classList.add("mira-card--split-action");
  const searchLabel = document.createElement("span");
  searchLabel.textContent = ui("preferences.searchSignin");
  const searchLogin = styleActionButton(buildButton(ui("preferences.signIn")), "text");
  if (googleSignin) searchLogin.addEventListener("click", googleSignin);
  googleSearchRow.append(searchLabel,searchLogin);
  generalControls.unshift(googleSearchRow);
  const costingKey = "local-ui-show-turn-costings-v1";
  const costingRow = buildChoice({row:true, surface:"native"});
  costingRow.dataset.localUiSettingsPreference = "true";
  const costingLabel = document.createElement("span");
  costingLabel.textContent = ui("preferences.showTurnCostings");
  costingRow.append(costingLabel);
  const costingSetting = costingRow.querySelector("input");
  costingSetting.checked = localStorage.getItem(costingKey) === "true";
  costingSetting.addEventListener("change", () => localStorage.setItem(costingKey, String(costingSetting.checked)));
  const themePreference = document.createElement("label");
  themePreference.className = "mira-choice-row--setting";
  themePreference.dataset.localUiSettingsPreference = "true";
  themePreference.innerHTML = `<span>${uiHtml("preferences.theme")}</span><template data-dropdown data-theme-setting><option value="system">${uiHtml("preferences.themeSystem")}</option><option value="light">${uiHtml("preferences.themeLight")}</option><option value="dark">${uiHtml("preferences.themeDark")}</option></template>`;
  mountDropdowns(themePreference, createHouseSelect);
  const themeSetting = themePreference.querySelector("[data-theme-setting]");
  themeSetting.value = themeMode;
  const hoverTipSettings = document.createElement("section");
  hoverTipSettings.id = "local-ui-hover-tip-settings";
  hoverTipSettings.className = "mira-choice-list mira-divider mira-stack--offset local-ui-right-pane-subsection";
  hoverTipSettings.innerHTML = `${headingMarkup("section", uiHtml("preferences.hoverTipsHeading"), {className:"local-ui-right-pane-subheading"})}<label>${buildChoice({surface:"native", attributes:{"data-hover-tip-setting":"all"}}).outerHTML} <span>${uiHtml("preferences.hoverTips")}</span></label><label>${buildChoice({surface:"native", attributes:{"data-hover-tip-setting":"controls"}}).outerHTML} <span>${uiHtml("preferences.controlHoverTips")}</span></label><label>${buildChoice({surface:"native", attributes:{"data-hover-tip-setting":"items"}}).outerHTML} <span>${uiHtml("preferences.itemHoverTips")}</span></label><label>${buildChoice({surface:"native", attributes:{"data-hover-tip-setting":"ellipsis"}}).outerHTML} <span>${uiHtml("preferences.ellipsisHoverTips")}</span></label><label>${buildChoice({surface:"native", attributes:{"data-hover-tip-setting":"settings"}}).outerHTML} <span>${uiHtml("preferences.settingsHoverTips")}</span></label><label>${buildChoice({surface:"native", attributes:{"data-hover-tip-setting":"sidebar-main"}}).outerHTML} <span>${uiHtml("preferences.sidebarMainHoverTips")}</span></label><label>${buildChoice({surface:"native", attributes:{"data-hover-tip-setting":"sidebar-child"}}).outerHTML} <span>${uiHtml("preferences.sidebarChildHoverTips")}</span></label>`;
  const contextBudgetSettings = document.createElement("form");
  contextBudgetSettings.className = "mira-form--packed";
  contextBudgetSettings.id = "local-ui-context-budget-settings";
  contextBudgetSettings.innerHTML = `${buildChoice({surface:"native", row:true, attributes:{"name":"automatic", "checked":""}}).outerHTML}<fieldset><label><span>${uiHtml("preferences.maximumOutputTokens")}</span>${textFieldMarkup({type:"number"}, {"name":"maximumOutputTokens","min":"1","step":"1","required":""})}</label><label><span>${uiHtml("preferences.compactionHeadroomTokens")}</span>${textFieldMarkup({type:"number"}, {"name":"compactionHeadroomTokens","min":"1","step":"1","required":""})}</label></fieldset><div>${buildStatus({tag:"span",collapse:true}).outerHTML}</div>`;
  styleForm(contextBudgetSettings);
  const budgetLabel = document.createElement("span");
  budgetLabel.className = "mira-card__label";
  budgetLabel.innerHTML = `${uiHtml("preferences.automaticContextBudgeting")} <span class="local-ui-context-estimate" hidden>${uiHtml("preferences.hostedContextEstimate")}</span>`;
  contextBudgetSettings.querySelector(".mira-choice-row").append(budgetLabel);
  let budgetTimer = null, budgetVersion = 0, budgetEditVersion = 0, budgetRequest = null, budgetTarget;
  let budgetSaving = false, budgetDirty = false, budgetSavePending = false;
  const applyTheme = () => {
    const dark = themeMode === "dark" || (themeMode === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  };
  const persistTheme = () => {
    try { const config = JSON.parse(localStorage.getItem(keys.stockConfig) || "{}"); config.theme = themeMode; localStorage.setItem(keys.stockConfig, JSON.stringify(config)); } catch {}
    applyTheme();
  };
  // An empty title prevents inherited browser tooltips and lets us distinguish
  // suppression from a later explicit removal by the owner of the control.
  const nativeSelector = "[title],[data-local-ui-stored-title]";
  const syncNativeTip = element => {
    const data = element.dataset;
    const title = element.getAttribute("title");
    if (title === null) {
      if (data.localUiStoredTitle !== undefined) delete data.localUiStoredTitle;
      return;
    }
    const sidebar = element.closest("aside");
    const child = sidebar && element.closest(".mira-nav-section__children");
    const enabled = data.localUiEllipsisTrigger === "true" ? ellipsisHoverTipsEnabled
      : data.localUiSettingsTooltip === "true" ? settingsHoverTipsEnabled
      : child ? sidebarChildHoverTipsEnabled
      : sidebar ? sidebarMainHoverTipsEnabled
      : data.localUiItemTooltip === "true" ? itemHoverTipsEnabled : controlHoverTipsEnabled;
    const hide = !hoverTipsEnabled || !enabled;
    if (hide && title) {
      data.localUiStoredTitle = title;
      element.setAttribute("title", "");
    } else if (!hide && data.localUiStoredTitle !== undefined) {
      if (!title) element.setAttribute("title", data.localUiStoredTitle);
      delete data.localUiStoredTitle;
    }
  };
  const syncNativeTree = root => {
    if (root.matches(nativeSelector)) syncNativeTip(root);
    if (root.childElementCount) for (const element of root.querySelectorAll(nativeSelector)) syncNativeTip(element);
  };
  let appliedTips, visibleTarget;
  const hideSidebarTooltip = () => {
    visibleTarget = null;
    if (sidebarTooltip.matches(":popover-open")) sidebarTooltip.hidePopover();
    sidebarTooltip.removeAttribute("popover");
    sidebarTooltip.hidden = true;
  };
  const tooltipText = target => target.text || target.element.dataset.localUiFloatingItem ||
    target.element.dataset.localUiTooltip || target.element.getAttribute("aria-label");
  const nativeTips = new MutationObserver(changes => {
    const activeTip = visibleTarget && sidebarTooltipTarget(visibleTarget);
    if (visibleTarget && (!visibleTarget.isConnected || sidebarTooltip.hidden ||
        activeTip?.element !== visibleTarget ||
        sidebarTooltip.textContent !== tooltipText(activeTip))) {
      hideSidebarTooltip();
    }
    const changed = new Map();
    const added = new Set();
    for (const change of changes) {
      if (change.type === "attributes") {
        if (change.attributeName === "title" || !changed.has(change.target)) changed.set(change.target, change);
      } else {
        for (const node of change.addedNodes) if (node.nodeType === 1 && node.isConnected) added.add(node);
      }
    }
    for (const [element, last] of changed) {
      // Our suppression always changes a nonempty title. An owner writing
      // an empty string over our blank sentinel has cleared its old text.
      if (last.attributeName === "title" && last.oldValue === "" && element.getAttribute("title") === "") {
        delete element.dataset.localUiStoredTitle;
      } else if (element.matches(nativeSelector)) syncNativeTip(element);
    }
    for (const node of added) if (!added.has(node.parentElement)) syncNativeTree(node);
  });
  nativeTips.observe(document.body, { subtree:true, childList:true, attributeOldValue:true, attributeFilter:[
    "title", "aria-label", "data-local-ui-floating-item", "data-local-ui-tooltip", "data-local-ui-expanded", "data-local-ui-item-tooltip", "data-local-ui-settings-tooltip", "data-local-ui-ellipsis-trigger"
  ] });
  const master = hoverTipSettings.querySelector('[data-hover-tip-setting="all"]');
  const sections = [...hoverTipSettings.querySelectorAll('[data-hover-tip-setting]:not([data-hover-tip-setting="all"])')];
  const applyHoverTips = () => {
    Object.assign(document.body.dataset, { localUiHoverTips: String(hoverTipsEnabled), localUiControlHoverTips: String(controlHoverTipsEnabled), localUiItemHoverTips: String(itemHoverTipsEnabled), localUiEllipsisHoverTips: String(ellipsisHoverTipsEnabled), localUiSettingsHoverTips: String(settingsHoverTipsEnabled), localUiSidebarMainHoverTips: String(sidebarMainHoverTipsEnabled), localUiSidebarChildHoverTips: String(sidebarChildHoverTipsEnabled) });
    const values = { all: hoverTipsEnabled, controls: controlHoverTipsEnabled, items: itemHoverTipsEnabled, ellipsis: ellipsisHoverTipsEnabled, settings: settingsHoverTipsEnabled, "sidebar-main": sidebarMainHoverTipsEnabled, "sidebar-child": sidebarChildHoverTipsEnabled };
    for (const [name, value] of Object.entries(values)) hoverTipSettings.querySelector(`[data-hover-tip-setting="${name}"]`).checked = value;
    reflectBulkChoice(master, sections.filter(box => box.checked).length, sections.length);
    if (!hoverTipsEnabled || tipDisabled(sidebarTooltip.dataset.localUiTooltipCategory)) hideSidebarTooltip();
    // Reconciliation calls this frequently. Only a preference transition
    // (including initial load) needs a document-wide pass.
    const state = Object.values(values).join(",");
    if (state !== appliedTips) {
      appliedTips = state;
      syncNativeTree(document.body);
    }
  };
  const setBudgetManualState = () => { contextBudgetSettings.querySelector("fieldset").disabled = contextBudgetSettings.elements.automatic.checked; };
  async function refreshBudget() {
    if (budgetDirty || budgetSaving) return;
    const target = getTargetIdentity(), version = ++budgetVersion;
    budgetTarget = target; budgetRequest?.abort();
    const request = budgetRequest = new AbortController();
    try {
      const path = "/_runtime/context-budget" + (target === null ? "" : "?model=" + encodeURIComponent(target));
      const budget = await api(path, { signal: request.signal });
      if (request.signal.aborted || version !== budgetVersion || target !== getTargetIdentity() || budgetDirty || budgetSaving) return;
      contextBudgetSettings.elements.automatic.checked = budget.automatic !== false;
      contextBudgetSettings.elements.maximumOutputTokens.value = String(budget.maximumOutputTokens || "");
      contextBudgetSettings.elements.compactionHeadroomTokens.value = String(budget.compactionHeadroomTokens || "");
      contextBudgetSettings.querySelector(".local-ui-context-estimate").hidden = budget.estimate !== "conservative";
      setBudgetManualState();
    } catch {} finally { if (budgetRequest === request) budgetRequest = null; }
  }
  function budgetTargetChanged() {
    const target = getTargetIdentity(); if (target === budgetTarget) return;
    budgetTarget = target; budgetVersion++; budgetRequest?.abort();
    contextBudgetSettings.querySelector(".local-ui-context-estimate").hidden = true;
    if (contextBudgetSettings.elements.automatic.checked) {
      contextBudgetSettings.elements.maximumOutputTokens.value = "";
      contextBudgetSettings.elements.compactionHeadroomTokens.value = "";
    }
    void refreshBudget();
  }
  async function saveBudget() {
    if (budgetSaving) { budgetSavePending = true; return; }
    const status = contextBudgetSettings.querySelector('[role="status"]');
    const maximumOutputTokens = Number(contextBudgetSettings.elements.maximumOutputTokens.value);
    const compactionHeadroomTokens = Number(contextBudgetSettings.elements.compactionHeadroomTokens.value);
    if (!contextBudgetSettings.elements.automatic.checked && (!Number.isInteger(maximumOutputTokens) || maximumOutputTokens < 1 || !Number.isInteger(compactionHeadroomTokens) || compactionHeadroomTokens < 1)) return;
    const editVersion = budgetEditVersion;
    budgetSaving = true; budgetRequest?.abort(); status.textContent = "";
    try {
      await api("/_runtime/context-budget", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ automatic: contextBudgetSettings.elements.automatic.checked, maximumOutputTokens, compactionHeadroomTokens }) });
      if (editVersion === budgetEditVersion) budgetDirty = false;
      status.textContent = ui("preferences.contextBudgetSaved");
    } catch (error) { status.textContent = ui("preferences.contextBudgetError", { error: error.message }); }
    finally {
      budgetSaving = false;
      if (budgetSavePending) { budgetSavePending = false; clearTimeout(budgetTimer); budgetTimer = setTimeout(() => { budgetTimer = null; void saveBudget(); }, 0); }
      else if (!budgetDirty) void refreshBudget();
    }
  }
  const scheduleBudgetSave = (delay = 0) => {
    budgetDirty = true; budgetEditVersion++; budgetVersion++; budgetRequest?.abort();
    clearTimeout(budgetTimer); budgetTimer = setTimeout(() => { budgetTimer = null; void saveBudget(); }, delay);
  };
  spellCheckSetting.addEventListener("change", (event) => { spellCheckEnabled = event.currentTarget.checked; localStorage.setItem(keys.spellCheck, String(spellCheckEnabled)); applySpellCheck(); });
  dateFormatSetting.addEventListener("change", (event) => { dateFormat = event.currentTarget.value; localStorage.setItem(keys.dateFormat, dateFormat); onDateFormatChanged?.(); });
  themeSetting.addEventListener("change", (event) => {
    const next = event.currentTarget.value;
    if (!themeModes.has(next) || themeMode === next) return;
    themeMode = next;
    persistTheme();
    window.dispatchEvent(new Event("mira-theme-reset"));
  });
  window.addEventListener("mira-theme-set", (event) => {
    const next = event.detail?.mode;
    if (!themeModes.has(next) || themeMode === next) return;
    themeSetting.value = next;
    themeSetting.dispatchEvent(new Event("change"));
    themeSetting.localUiHouseSelectAdapter?.sync();
  });
  const hoverStorage = { all: [keys.hover, (value) => { hoverTipsEnabled = value; }], controls: [keys.controlHover, (value) => { controlHoverTipsEnabled = value; }], items: [keys.itemHover, (value) => { itemHoverTipsEnabled = value; }], ellipsis: [keys.ellipsisHover, (value) => { ellipsisHoverTipsEnabled = value; }], settings: [keys.settingsHover, (value) => { settingsHoverTipsEnabled = value; }], "sidebar-main": [keys.sidebarMainHover, (value) => { sidebarMainHoverTipsEnabled = value; }], "sidebar-child": [keys.sidebarChildHover, (value) => { sidebarChildHoverTipsEnabled = value; }] };
  function storeTip(name,value) {
    const [key,set] = hoverStorage[name];
    set(value);
    localStorage.setItem(key,String(value));
  }
  // A saved global off state must not resurrect enabled categories.
  if (!hoverTipsEnabled) for (const field of sections) hoverStorage[field.dataset.hoverTipSetting][1](false);
  master.addEventListener("change", () => {
    const next = !sections.some(field => field.checked);
    for (const name of Object.keys(hoverStorage)) storeTip(name,next);
    applyHoverTips();
  });
  for (const field of sections) field.addEventListener("change", () => {
    for (const option of sections) storeTip(option.dataset.hoverTipSetting,option.checked);
    storeTip("all",sections.some(option => option.checked));
    applyHoverTips();
  });
  contextBudgetSettings.elements.automatic.addEventListener("change", () => { setBudgetManualState(); scheduleBudgetSave(); });
  for (const input of contextBudgetSettings.querySelectorAll('input[type="number"]')) input.addEventListener("input", () => scheduleBudgetSave(300));
  contextBudgetSettings.addEventListener("submit", (event) => { event.preventDefault(); scheduleBudgetSave(); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (themeMode === "system") applyTheme(); });
  function resetGeneral() {
    const previousTheme = themeMode;
    themeMode = applyInitialTheme({ storageKey: keys.stockConfig });
    if (previousTheme !== themeMode) window.dispatchEvent(new Event("mira-theme-reset"));
    spellCheckEnabled = true;
    dateFormat = "system";
    if (costingSetting.checked) {
      costingSetting.checked = false;
      costingSetting.dispatchEvent(new Event("change"));
    }
    localStorage.removeItem(keys.spellCheck);
    localStorage.removeItem(keys.dateFormat);
    dateFormatSetting.value = dateFormat;
    dateFormatSetting.localUiHouseSelectAdapter?.sync();
    onDateFormatChanged?.();
    applySpellCheck();
    contextBudgetSettings.elements.automatic.checked = true;
    setBudgetManualState();
    scheduleBudgetSave();
  }
  function applySpellCheck() {
    spellCheckSetting.checked = spellCheckEnabled;
    for (const field of document.querySelectorAll('textarea,input:not([type]),input[type="text"],input[type="search"],[contenteditable="true"],[contenteditable="plaintext-only"]')) {
      const prose = !field.readOnly && !field.closest('[data-local-ui-settings-secret-control],.local-ui-right-pane-secret-control') && !field.hasAttribute("data-local-ui-settings-numeric");
      const value = String(prose && spellCheckEnabled);
      if (field.getAttribute("spellcheck") !== value) field.setAttribute("spellcheck", value);
    }
  }
  function tipDisabled(category) {
    if (category === "control") return !controlHoverTipsEnabled;
    if (category === "settings") return !settingsHoverTipsEnabled;
    if (category === "item") return !itemHoverTipsEnabled;
    return category === "child" ? !sidebarChildHoverTipsEnabled : !sidebarMainHoverTipsEnabled;
  }
  const sidebarTooltipTarget = (target) => {
    if (target?.closest?.('[data-local-ui-ellipsis-trigger="true"]')) return null;
    const floating = target?.closest?.("[data-local-ui-floating-item]");
    if (floating?.closest(".mira-menubar__pane-controls,.mira-menubar__leading")) return {element:floating,category:"control"};
    if (floating) return { element: floating, category: floating.dataset.localUiSettingsTooltip === "true" ? "settings" : "item" };
    const clipped = target?.closest?.(".mira-card--line .mira-card__label,.mira-card--line .mira-card__meta");
    if (clipped && clipped.scrollWidth > clipped.clientWidth) return {element:clipped, category:"item", text:clipped.textContent};
    const primary = target?.closest?.("aside[data-local-ui-expanded='true'] [data-local-ui-sidebar-hint]");
    if (primary) return { element: primary, category: "main", text: ui(primary.dataset.localUiSidebarHint) };
    const control = target?.closest?.("aside[data-local-ui-expanded='false'] [data-local-ui-sidebar-main-tooltip='true']");
    if (control?.dataset.localUiTooltip) return { element: control, category: "main" };
    const item = target?.closest?.("aside[data-local-ui-expanded='true'] [data-local-ui-sidebar-floating-tooltip='true']");
    if (item?.dataset.localUiTooltip) return { element: item, category: "child" };
    const label = target?.closest?.("aside[data-local-ui-expanded='true'] .mira-nav-section__children .mira-nav-row__label[aria-label]");
    return label ? { element: label, category: "child" } : null;
  };
  const showSidebarTooltip = (target, pointer) => {
    if (!target || !hoverTipsEnabled || tipDisabled(target.category)) return;
    const bounds = target.element.getBoundingClientRect();
    sidebarTooltip.textContent = tooltipText(target);
    sidebarTooltip.dataset.localUiTooltipCategory = target.category;
    visibleTarget = target.element;
    sidebarTooltip.hidden = false;
    // A body-level tooltip cannot paint above a modal, regardless of z-index.
    if (target.element.closest("dialog:modal") && !sidebarTooltip.matches(":popover-open")) {
      sidebarTooltip.popover = "manual";
      sidebarTooltip.showPopover();
    }
    const tooltipBounds = sidebarTooltip.getBoundingClientRect();
    const left = target.category !== "main" ? bounds.left : bounds.right + 8;
    const above = bounds.top - tooltipBounds.height - 4;
    if (pointer && target.category === "item" && target.element.closest(".mira-card") &&
        !target.element.closest("aside,.mira-tooltip--below-end,.mira-tooltip--beside,.mira-tooltip--below")) {
      const below = pointer.clientY + 16;
      sidebarTooltip.style.left = `${Math.round(Math.max(8, Math.min(pointer.clientX + 12, innerWidth - tooltipBounds.width - 8)))}px`;
      sidebarTooltip.style.top = `${Math.round(below + tooltipBounds.height + 8 <= innerHeight ? below : Math.max(8, pointer.clientY - tooltipBounds.height - 8))}px`;
      return;
    }
    sidebarTooltip.style.left = `${Math.round(Math.min(left, innerWidth - tooltipBounds.width - 8))}px`;
    sidebarTooltip.style.top = `${Math.round(target.category === "control" ? bounds.bottom + 6 : target.category !== "main" ? (above >= 32 ? above : bounds.bottom + 4) : Math.max(8, bounds.top - 6))}px`;
  };
  document.addEventListener("scroll", hideSidebarTooltip, true);
  window.addEventListener("resize", hideSidebarTooltip);
  document.addEventListener("pointerover", (event) => {
    // A state change can replace the hovered icon before pointerout bubbles.
    if (visibleTarget && !visibleTarget.contains(event.target) &&
        !visibleTarget.matches(":focus-visible, :has(:focus-visible)")) hideSidebarTooltip();
    showSidebarTooltip(sidebarTooltipTarget(event.target), event);
  });
  document.addEventListener("pointerout", (event) => { const target = sidebarTooltipTarget(event.target); if (target && !target.element.contains(event.relatedTarget)) hideSidebarTooltip(); });
  document.addEventListener("focusin", (event) => showSidebarTooltip(sidebarTooltipTarget(event.target)));
  document.addEventListener("focusout", (event) => { if (sidebarTooltipTarget(event.target)) hideSidebarTooltip(); });
  applyTheme(); applyHoverTips(); applySpellCheck(); void refreshBudget();
  return Object.freeze({ costingRow, costingSetting, generalControls, themePreference, hoverTipSettings, contextBudgetSettings, budgetTargetChanged, applyHoverTips, applySpellCheck, dateFormat: () => dateFormat, spellCheckEnabled: () => spellCheckEnabled, syncTheme() { themeSetting.value = themeMode; themeSetting.localUiHouseSelectAdapter?.sync(); }, persistTheme, syncDateFormat() { dateFormatSetting.value = dateFormat; dateFormatSetting.localUiHouseSelectAdapter?.sync(); }, resetGeneral, hoverTipState: () => Object.freeze({ hoverTipsEnabled, controlHoverTipsEnabled, itemHoverTipsEnabled, ellipsisHoverTipsEnabled, settingsHoverTipsEnabled, sidebarMainHoverTipsEnabled, sidebarChildHoverTipsEnabled }), controls: () => [themePreference, ...generalControls] });
}
