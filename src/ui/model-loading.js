import { buttonMarkup } from "./style-central.js";

// Only activities supplied by the selection owner have a label. Durable
// journal checkpoints and gaps between activities are not progress signals.
export const phaseKeys = Object.freeze({
  UNLOADING: "model.phase.unloadingPrevious",
  FITTING: "model.phase.configuring",
  LOADING: "model.phase.loading",
  CONNECTING: "model.phase.connecting",
  ACCELERATION: "model.phase.acceleration",
  SAVING: "model.phase.saving"
});

export function createModelLoadingDialog({ api, ui, uiHtml, createAppModal, modelFullName, activeModelName, onLoadReady }) {
  const modelLoading = createAppModal("local-ui-model-loading", {size:"loading"});
  modelLoading.hidden = true;
  let modelLoadingState = null;
  modelLoading.setAttribute("aria-labelledby", "local-ui-model-progress-heading");
  modelLoading.setAttribute("aria-live", "polite");
  modelLoading.innerHTML = `<span class="mira-spinner mira-spinner--md local-ui-model-spinner" aria-hidden="true"></span><div><span id="local-ui-model-progress-heading" class="mira-pulse--during-load local-ui-model-progress-title">${uiHtml("model.loading")}</span><small class="local-ui-model-loading-name"></small><p class="local-ui-model-loading-message"></p></div>${buttonMarkup(uiHtml("common.dismiss"), {className:"mira-button--loading-dismiss",attributes:{"hidden":""}})}`;

  function showLoadingDialog() {
    if (!modelLoading.hidden && modelLoading.isConnected && !modelLoading.open) modelLoading.showModal();
  }
  function hideLoadingDialog() {
    if (modelLoading.open) modelLoading.close();
    modelLoading.hidden = true;
  }
  modelLoading.addEventListener("cancel", event => {
    if (modelLoadingState === "loading") event.preventDefault();
    else hideLoadingDialog();
  });
  // Identical polls must not replace text nodes in the live region.
  function setText(selector, text) {
    const node = modelLoading.querySelector(selector);
    if (node.textContent !== text) node.textContent = text;
  }
  function renderModelLoading(model) {
    const state = model?.state || "loading";
    modelLoadingState = state;
    if (modelLoading.dataset.state !== state) modelLoading.dataset.state = state;
    const key = Object.hasOwn(phaseKeys, model?.phase) && phaseKeys[model.phase];
    const phase = model?.message === ui("model.restoringPrevious") ? model.message : key ? ui(key) : "";
    setText(".local-ui-model-progress-title", state === "error" ? ui("model.unavailable") : state === "ready" ? ui("model.ready") : ui("model.loading"));
    setText(".local-ui-model-loading-name", modelFullName(model?.file || activeModelName()));
    setText(".local-ui-model-loading-message", model?.error || (state === "loading" ? phase : ""));
    const spinner = modelLoading.querySelector(".local-ui-model-spinner"), dismiss = modelLoading.querySelector("button");
    const hideDismiss = state === "loading" || (state === "ready" && !model?.error);
    if (spinner.hidden !== (state !== "loading")) spinner.hidden = state !== "loading";
    if (dismiss.hidden !== hideDismiss) dismiss.hidden = hideDismiss;
    if (modelLoading.hidden) modelLoading.hidden = false;
    showLoadingDialog();
  }
  let modelLoadPoll = null;
  async function monitorModelLoad({ startup = false, onUnconfigured } = {}) {
    if (modelLoadPoll) return modelLoadPoll;
    modelLoadPoll = (async () => {
      const deadline = Date.now() + 20 * 60_000;
      if (modelLoading.hidden) renderModelLoading({ state: "loading" });
      while (!modelLoading.hidden && Date.now() < deadline) {
        let current;
        try {
          const health = await api("/_runtime/health");
          current = health.model || { state: "error", error: ui("model.statusUnavailable") };
        } catch {
          // A missed sample is not a new load. Preserve the last model name.
          setText(".local-ui-model-loading-message", ui("model.waiting"));
        }
        if (current?.state === "ready") {
          // Applying a selection can have side effects. Never replay it as a poll retry.
          try { await onLoadReady(current); }
          catch {
            renderModelLoading({ state: "error", file: current.file, error: ui("model.statusUnavailable") });
            return;
          }
          renderModelLoading(current);
          if (!current.error) setTimeout(() => { if (modelLoadingState === "ready") hideLoadingDialog(); }, 650);
          return;
        }
        if (current?.state === "unconfigured" && onUnconfigured) {
          hideLoadingDialog();
          onUnconfigured(current);
          return;
        }
        if (startup && (current?.state === "error" || current?.state === "unconfigured")) {
          hideLoadingDialog();
          return "restore-failed";
        }
        if (current) renderModelLoading(current);
        if (current?.state === "error") return;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (Date.now() >= deadline) renderModelLoading({ state: "error", error: ui("model.timeout"), file: activeModelName() });
    })().finally(() => { modelLoadPoll = null; });
    return modelLoadPoll;
  }
  modelLoading.querySelector("button").addEventListener("click", hideLoadingDialog);
  return { modelLoading, hideLoadingDialog, showLoadingDialog, renderModelLoading, monitorModelLoad };
}
