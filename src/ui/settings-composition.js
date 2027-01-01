import { assistanceSettings, assistanceOffer } from "./local-assistance.js";
import { createExtensionSettings } from "./extensions.js";
import { createPreferences } from "./preferences.js";
import { createStyleCentral } from "./style-central.js";
import { headingMarkup } from "./control-heading.js";
import { createDefaultAccessSetting, createProtectedLocationSettings } from "./access.js";
import { modelsSvg, shieldSvg } from "./icons.js";
import { createRoleManagerUi } from "./role-manager.js";
import { createModelProvidersUi } from "./model-providers.js";
import { createSettingsShell } from "./settings-shell.js";
import { createChatImport } from "./chat-import.js";
import { stockConfigStorageKey } from "./ui-constants.js";

export function createSettingsPages({
  seams,
  googleSignin, access, api, ui, uiHtml, productName, createHouseSelect, syncHouseSelectAdapters, configureMenuSurface, positionRowMenu,
  modelSelectorUi, sidebarTooltip, onDateFormatChanged, alignRightPaneFooter, showAppMessage, reconcileUi, createAppModal, openMessageDialog
}) {
  const preferencesUi = createPreferences({
    googleSignin,
    api, ui, uiHtml, createHouseSelect, sidebarTooltip, onDateFormatChanged,
    getTargetIdentity: () => {
      const resolution = modelSelectorUi.currentResolution();
      return resolution.state === "ready" ? resolution.identity : null;
    }
  });
  const styleCentral = createStyleCentral({ ui, createHouseSelect });
  const { createRightPaneElement, createRightPaneAction, createRightPaneField, attachSecretToggle,
    createRightPaneLayout, setRightPaneModifier, enrolRightPaneElement } = styleCentral;
  const chatImport = createChatImport({ seams, createHouseSelect, ui, attachSecretToggle, createAppModal, createRightPaneElement, createRightPaneField, createRightPaneAction, openMessageDialog, positionRowMenu,
    showAppMessage: (...args) => showAppMessage(...args) });
  let settingsShellUi, focusSpeech = false;
  const { section: protectedLocationSettings, refresh: refreshProtectedLocations } = createProtectedLocationSettings({ api, ui, uiHtml, enrolRightPaneElement });

  const extensions = createExtensionSettings({api, ui});
  const securitySettingsLayout = createRightPaneLayout({
    titleMarkup: `${shieldSvg("mira-icon--heading mira-icon--security mira-icon--shield-footprint")}${headingMarkup("section", uiHtml("protectedLocations.security"))}`
  });
  const securitySettingsShell = securitySettingsLayout.layout;
  securitySettingsShell.hidden = true;
  securitySettingsLayout.scroll.append(createDefaultAccessSetting({access, ui, createHouseSelect, createRightPaneElement}), protectedLocationSettings, extensions.section);

  const modelProvidersUi = createModelProvidersUi({ createHouseSelect,
    api, ui, uiHtml, modelsSvg, createRightPaneElement, createRightPaneAction, createRightPaneField,
    attachSecretToggle, createRightPaneLayout, setRightPaneModifier, enrolRightPaneElement,
    configureMenuSurface, positionRowMenu, chooseLocal: (button, id, reason) => reason ? modelSelectorUi.showModelSetupRequiredMessage(reason) : modelSelectorUi.browseForModel(button, id),
    showAppMessage: (...args) => showAppMessage(...args),
    isActive: () => settingsShellUi?.isActive("models") ?? false,
    onCatalogueChanged: async () => {
      await roleManager.refresh();
      if (!focusSpeech || !settingsShellUi.isActive("models")) return;
      focusSpeech = false;
      const row = roleManager.element.querySelector('[data-local-ui-role="transcription-asr"]');
      const trigger = row?.querySelector("[data-local-ui-picker-trigger]");
      trigger?.focus();
      if (trigger && row.querySelector("select")?.options.length > 1 && trigger.getAttribute("aria-expanded") === "false") trigger.click();
    },
    currentModelIdentity: () => modelSelectorUi.currentResolution()?.identity ?? modelSelectorUi.primaryIdentity(),
    onModelSelectionChanged: (target) => modelSelectorUi.onHostedSelectionChanged(target),
    requestLayout: reconcileUi
  });
  const { shell: modelsSettingsShell, refresh: refreshModelProviders } = modelProvidersUi;
  const roleManager = createRoleManagerUi({ createHouseSelect, refreshButton:modelProvidersUi.refreshButton,
    api, ui, createRightPaneElement, createRightPaneAction,
    onChoosePrimary: (trigger) => modelSelectorUi.openModelMenu(trigger),
    requestLayout: reconcileUi,
    getPrimaryIdentity: () => { const resolution = modelSelectorUi.currentResolution(); return resolution.state === "ready" ? resolution.identity : null; },
    onLocalExecutionChanged: () => modelSelectorUi.prepareLocalExecutionChange()
  });
  const assistance = assistanceSettings(ui, createRightPaneElement, createHouseSelect);
  const offerAssistance = assistanceOffer(ui,createRightPaneElement,createHouseSelect,assistance);
  modelProvidersUi.advanced.append(roleManager.element, assistance);
  modelProvidersUi.advanced.addEventListener("toggle", () => {
    if (modelProvidersUi.advanced.open) void roleManager.refresh();
  });
  settingsShellUi = createSettingsShell({
    preferences: preferencesUi,
    pages: [
      { key: "security", route: "#/settings/security", shell: securitySettingsShell, navigation: { icon: () => shieldSvg("mira-icon--security mira-icon--shield-footprint"), label: () => uiHtml("protectedLocations.security") }, onEnter: () => Promise.all([refreshProtectedLocations(), extensions.refresh()]) },
      { key: "models", route: "#/settings/models", shell: modelsSettingsShell, navigation: { icon: () => modelsSvg(), label: () => uiHtml("modelProviders.settings") }, onEnter: refreshModelProviders }
    ],
    alignFooter: alignRightPaneFooter,
    requestReconcile: reconcileUi,
    stockConfigStorageKey,
    productName,
    ui
  });
  function reconcileStockControls() {
    settingsShellUi.reconcile();
    styleCentral.applySharedControlClasses();
    syncHouseSelectAdapters();
    settingsShellUi.reconcile();
    settingsShellUi.reconcileStockPresentation({
      settingsCompactWidth: 720, attachSecretToggle, modelSelector: modelSelectorUi, chatImport
    });
  }
  let displayedIdentity;
  function refreshVisibleCapabilities() {
    const model = modelSelectorUi.currentResolution();
    if (settingsShellUi.isActive("models") && displayedIdentity !== model?.identity) {
      displayedIdentity = model?.identity;
      modelProvidersUi.syncModels(model?.target);
    }
    roleManager.targetChanged(modelSelectorUi.capabilityKey());
    offerAssistance(modelSelectorUi.currentCatalogue());
  }
  function openSpeechSettings() {
    focusSpeech = true;
    modelProvidersUi.advanced.open = true;
    settingsShellUi.open("models");
  }
  return { openSpeechSettings, styleCentral, preferencesUi, modelProvidersUi, settingsShellUi, reconcileStockControls, refreshVisibleCapabilities, openPageExport: chatImport.exportPage, openPageImport: chatImport.importPage, openCodingImport: chatImport.openCodingImport };
}
