import { createModelSelector } from "./model-selector.js";
// Keeps a mounted conversation's model and capabilities in sync with its stored messages.
export function createConversationModelView({modelSelectorUi, threadsUi, setReasoningResolution, requestLayout}) {
  let modelSnapshotConversationId = "";
  let pickerConversationId = "";
  let modelSnapshotRequest = 0;
  function reconcile(activeId, settingsRoute) {
    if (!settingsRoute) {
      const conversation = location.hash.match(/^#\/chat\/([0-9a-f-]{36})$/i)?.[1] || activeId;
      if (conversation !== pickerConversationId) {
        pickerConversationId = conversation;
        if (conversation) sessionStorage.setItem("mira.settingsChat", conversation);
        else sessionStorage.removeItem("mira.settingsChat");
      }
    } else pickerConversationId = sessionStorage.getItem("mira.settingsChat") || "";
    const modelResolution = modelSelectorUi.reconcile({ activeId: pickerConversationId, messages: null });
    const modelChatId = pickerConversationId;
    if (modelChatId && modelChatId !== modelSnapshotConversationId) {
      modelSnapshotConversationId = modelChatId;
      const request = ++modelSnapshotRequest;
      void threadsUi.readConversationMessages(modelChatId).then(messages => {
        if (request !== modelSnapshotRequest || pickerConversationId !== modelChatId) return;
        const freshResolution = modelSelectorUi.reconcile({activeId:modelChatId, messages});
        setReasoningResolution(freshResolution);
        requestLayout();
      });
    } else if (!modelChatId) {
      modelSnapshotConversationId = "";
      modelSnapshotRequest += 1;
    }
    setReasoningResolution(modelResolution);
    const mediaCapabilityBridge = globalThis.__miraMediaCapabilities;
    if (mediaCapabilityBridge) {
      const mediaReady = modelResolution.state === "ready";
      mediaCapabilityBridge.setTarget(mediaReady
        ? { identity: modelResolution.identity, stockIds: [...new Set([modelResolution.identity, modelResolution.target?.model, modelSelectorUi.activeModelName()].filter((value) => typeof value === "string" && value !== ""))] }
        : { identity: null, stockIds: [] });
    }
    return modelResolution;
  }
  function bindDraftNavigation() {
    document.addEventListener("click", (event) => {
      const row = event.target?.closest?.("button[data-conversation-row]");
      if (row?.dataset?.conversationRow && row.dataset.conversationRow !== threadsUi.activeId()) modelSelectorUi?.clearDraftModelLease();
    }, true);
    window.addEventListener("hashchange", () => {
      if (!(location.hash === "" || location.hash === "#/" || /^#\/chat(?:\/|$)/.test(location.hash))) modelSelectorUi?.clearDraftModelLease();
    });
  }
  return {
    bindDraftNavigation,
    reconcile,
    invalidateSnapshot() { modelSnapshotConversationId = ""; }
  };
}

export function createPromptModelSelector({
  api, ui, uiHtml, productName, createHouseSelect, createAppModal, configureMenuSurface,
  providers, clearPersonaSelection, openModelProvidersSettings, showModelSetupRequiredMessage, showAppMessage,
  setReasoningResolution, invalidateSnapshot, requestLayout, onBootstrapProgress
}) {
  let renderedModelState = "";
  const selector = createModelSelector({
    api, ui, uiHtml, productName, createHouseSelect, createAppModal, configureMenuSurface,
    openModelProvidersSettings, showModelSetupRequiredMessage, showAppMessage, onBootstrapProgress,
    clearPersonaSelection,
    chooseHostedModel: (...args) => providers().chooseHostedModel(...args),
    fixedProviderMenuLabels: () => providers().fixedProviderMenuLabels,
    onLocalSelectionReady: () => providers()?.refresh(),
    onModelReady() { invalidateSnapshot(); requestLayout(); },
    onModelStateChanged() {
      const resolution = selector.currentResolution();
      setReasoningResolution(resolution);
      globalThis.__miraBrowserSourceBridge.notifyComposer();
      const state = JSON.stringify([resolution.state, resolution.identity]);
      if (state !== renderedModelState) {
        renderedModelState = state;
        queueMicrotask(requestLayout);
      }
    }
  });
  return selector;
}
