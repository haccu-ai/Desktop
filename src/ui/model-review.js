import { buildStatus } from "./control-status.js";
import { buildHeading } from "./control-heading.js";
import { buttonMarkup, mountDropdowns } from "./style-central.js";

export function createModelReview({ createAppModal, ui, uiHtml, createHouseSelect, formatGiB }) {
  const modelDialog = createAppModal("local-ui-model-dialog");
  modelDialog.classList.add("mira-dialog--model-settings");
  modelDialog.innerHTML = `
    <div class="mira-dialog__body local-ui-model-panel">
      <div class="mira-dialog__header local-ui-model-heading"><div class="local-ui-model-summary"></div>${buttonMarkup("×", {variant:"closeModel", attributes:{"aria-label":ui("common.close")}})}</div>
      <label class="mira-field__label">${uiHtml("model.contextSize")}<template data-dropdown class="local-ui-model-context" aria-label="${uiHtml("model.contextSize")}"></template></label>
      ${buildStatus({className:"local-ui-model-context-note", collapse:true}).outerHTML}
      ${buildStatus({className:"local-ui-model-error", tone:"error", collapse:true}).outerHTML}
      <div class="mira-dialog-actions mira-form__actions--compact local-ui-dialog-actions">${buttonMarkup(uiHtml("common.cancel"), {variant:"modelCancel"})}${buttonMarkup(uiHtml("model.next"), {variant:"loadModel"})}</div>
    </div>`;
  mountDropdowns(modelDialog, createHouseSelect);
  const summary = modelDialog.querySelector(".local-ui-model-summary");
  const line = text => {
    const node = document.createElement("p");
    node.textContent = text;
    summary.append(node);
    return node;
  };
  function describe(model, context, name) {
    summary.replaceChildren();
    const cards = model.gpuNames || [];
    if (cards.length) {
      const header = buildHeading("panel");
      header.textContent = ui(cards.length === 1 ? "model.selectedGpu" : "model.selectedGpus");
      summary.append(header);
      for (const card of cards) line(card);
    }
    const title = buildHeading("panel");
    title.textContent = ui("model.settings");
    summary.append(title);
    line(name + " · " + formatGiB(model.bytes)).className = "local-ui-model-choice";
    const memory = model.memory;
    if (!memory || context !== memory.context) return;
    const amount = n => n < 1024 ? n + " MiB" : formatGiB(n * 1048576);
    if (cards.length) line(ui("model.vram") + " ≈ " + amount(memory.gpuMiB));
    line(ui("model.systemRam") + " ≈ " + amount(memory.hostMiB));
  }
  return { modelDialog, describe };
}
