import { buildDialog, setDialogSize } from "./control-dialog.js";
import { buildHeading, headingMarkup } from "./control-heading.js";
import { buildStatus, buildButton, buildChoice, buildDialogActions } from "./style-central.js";
import { replacementPicker } from "./replacement-picker.js";
function modelPanel(id, title, copy, proceed) {
  const dialog = createAppModal(id);
  const panel = document.createElement("div");
  panel.className = "mira-dialog__body local-ui-model-panel";
  const heading = buildHeading("panel");
  heading.textContent = copy(title);
  const {row, cancel, confirm} = buildDialogActions(copy("common.cancel"), proceed);
  cancel.classList.add("local-ui-model-cancel");
  confirm?.classList.add("local-ui-model-use");
  panel.append(heading, row);
  dialog.append(panel);
  return {dialog, row, cancel, confirm, heading};
}

export function buildPlanningDialog(copy) {
  const {dialog, row, cancel} = modelPanel("local-ui-model-planning-dialog", "modelPlanning.title", copy);
  setDialogSize(dialog, "compact");
  dialog.classList.add("mira-dialog--checking");
  const heading = dialog.querySelector("h2");
  const spinner = document.createElement("span");
  spinner.className = "mira-spinner mira-spinner--sm";
  spinner.setAttribute("aria-hidden", "true");
  heading.classList.add("mira-spinner--group");
  heading.prepend(spinner);
  const stage = buildStatus();
  stage.setAttribute("aria-live", "polite");
  row.before(stage);
  return {dialog, stage, cancel};
}

export function buildGpuDialog(copy, action) {
  const {dialog, row, cancel, confirm, heading} = modelPanel("local-ui-gpu-dialog", "startup.chooseGraphicsCards", copy, copy("common.continue"));
  setDialogSize(dialog, "setup");
  dialog.classList.add("mira-dialog--equipment");
  heading.classList.add("mira-heading--strong");
  row.classList.add("mira-dialog-actions--end");
  const gib = bytes => (bytes / 2 ** 30).toFixed(1);
  const help = document.createElement("p");
  help.textContent = copy("startup.gpuHelp");
  const rows = document.createElement("div");
  // CUDA enumeration can differ from the PCI-correlated GPU numbers shown to the user.
  const ordinal = device => Number(/^GPU (\d+)\b/.exec(device.label)?.[1] ?? Infinity);
  for (const device of [...action.devices].sort((a,b) => ordinal(a) - ordinal(b))) {
    const label = buildChoice({row:"option", flush:true, attributes:{value:device.id}});
    label.querySelector("input").checked = action.selectedDeviceIds.includes(device.id);
    const name = document.createElement("span");
    name.className = "mira-choice-name";
    name.textContent = device.label || device.name;
    const memory = document.createElement("span");
    memory.className = "mira-choice-detail";
    memory.textContent = ` (${gib(device.availableBytes)} / ${gib(device.totalBytes)} GiB)`;
    label.append(name, memory);
    rows.append(label);
  }
  const rememberLabel = buildChoice({row:"option", flush:true});
  rememberLabel.querySelector("input").checked = !!action.remember;
  rememberLabel.append(copy("startup.rememberChoice"));
  const choices = document.createElement("div");
  choices.className = "mira-stack mira-stack--editor";
  choices.append(rows, rememberLabel);
  row.before(help, choices);
  return {dialog, rows, remember:rememberLabel.querySelector("input"), cancel, proceed:confirm};
}

export function showProviderEditor(host, title, contents, createRightPaneElement, onClose) {
  const dialog = buildDialog({surface:"provider", label:title});
  dialog.dataset.localUiProviderEditor = "";
  const panel = createRightPaneElement("section", { className: "mira-dialog__body local-ui-model-panel mira-stack" });
  const heading = buildHeading("section");
  heading.textContent = title;
  panel.append(heading, ...contents);
  dialog.append(panel);
  host.append(dialog);
  dialog.addEventListener("close", () => {
    if (dialog.isConnected) onClose?.();
    dialog.remove();
  }, { once: true });
  dialog.showModal();
  dialog.querySelector("input")?.focus();
  return dialog;
}

export function createAppModal(id, {size = "standard"} = {}) {
  return buildDialog({id, size});
}

export function createDialogs({ messageDialog, ui, sourceFiletypeList, sourceRemoveConfirmationStorageKey, openModelProvidersPage, needsInitialModel, browseForModel }) {
  // The stock chat component owns each error's lifetime. Never replace a
  // pending confirmation or notify stock when its own view is torn down.
  globalThis.__miraChatError = (message, contextInfo, isTimeout, dismiss) => {
    if (message === "Tool invocation identity conflict" || message === "Error: Tool invocation identity conflict") {
      dismiss();
      return;
    }
    const title = isTimeout ? "TCP Timeout" : "Server Error";
    const dialog = buildDialog({label:title, size:"compact"});
    dialog.classList.add("mira-dialog--recovery");
    const panel = document.createElement("div");
    panel.className = "mira-dialog__body mira-dialog__body--message";
    const heading = buildHeading("panel");
    heading.textContent = title;
    const detail = document.createElement("p");
    detail.className = "mira-prose--warning";
    detail.textContent = message;
    panel.append(heading, detail);
    for (const [label, count] of [["Prompt tokens:", contextInfo?.n_prompt_tokens], ["Context size:", contextInfo?.n_ctx]]) {
      if (!Number.isSafeInteger(count)) continue;
      const line = document.createElement("small");
      line.textContent = label + " " + count.toLocaleString();
      panel.append(line);
    }
    const {row, cancel, confirm} = buildDialogActions("", ui("common.close"), {surface:"message"});
    cancel.remove();
    confirm.addEventListener("click", () => dialog.close());
    panel.append(row);
    dialog.append(panel);
    const closed = () => { dialog.remove(); dismiss(); };
    dialog.addEventListener("close", closed, {once:true});
    document.body.append(dialog);
    dialog.showModal();
    return () => {
      dialog.removeEventListener("close", closed);
      dialog.close();
      dialog.remove();
    };
  };
  const actionRow = messageDialog.querySelector(".local-ui-message-dialog-actions");
  const cancelButton = actionRow.querySelector(".local-ui-message-dialog-cancel");
  const acceptButton = actionRow.querySelector(".local-ui-message-dialog-accept");
  let resolveDialog = null;
  const close = (result) => {
    const resolve = resolveDialog;
    resolveDialog = null;
    if (messageDialog.open) messageDialog.close();
    resolve?.(result);
  };
  cancelButton.addEventListener("click", () => close(false));
  acceptButton.addEventListener("click", () => {
    const openProviders = messageDialog.dataset.variant === "model-setup";
    close(true);
    if (openProviders) openModelProvidersPage();
  });
  messageDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    const setup = messageDialog.dataset.variant === "first-run-model-setup";
    close();
    if (setup) openModelProvidersPage();
  });
  const openMessageDialog = ({ content, confirmLabel = "", cancelLabel = "", rememberRemoval = false, rememberLabel, variant = "default", actions = true, signal, distinguishDismiss = false }) => {
    if (resolveDialog) close();
    messageDialog.dataset.variant = variant;
    setDialogSize(messageDialog, variant === "first-run-model-setup" || variant === "setup" ? "setup" : "compact");
    messageDialog.querySelector(".local-ui-message-dialog-message").replaceChildren(...content);
    const remember = messageDialog.querySelector(".local-ui-message-dialog-remember");
    remember.hidden = !rememberRemoval;
    remember.querySelector("label").lastChild.textContent = " " + (rememberLabel ?? (typeof rememberRemoval === "string" ? "Do not show this warning again" : ui("sources.rememberRemoval")));
    remember.querySelector("input").checked = false;
    actionRow.hidden = !actions;
    cancelButton.textContent = cancelLabel || ui("common.cancel");
    cancelButton.hidden = !confirmLabel;
    acceptButton.textContent = confirmLabel || ui("common.ok");
    messageDialog.showModal();
    let ownResolve;
    const outcome = new Promise((resolve) => { ownResolve = resolve; resolveDialog = resolve; });
    const abort = () => { if (resolveDialog === ownResolve) close(false); };
    signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) abort();
    return outcome.then((accepted) => {
      if (accepted && rememberRemoval && remember.querySelector("input").checked) {
        try { localStorage.setItem(typeof rememberRemoval === "string" ? rememberRemoval : sourceRemoveConfirmationStorageKey, "true"); }
        catch { /* The next action will ask again. */ }
      }
      return distinguishDismiss ? accepted : (accepted ?? false);
    }).finally(() => signal?.removeEventListener("abort", abort));
  };
  const showInvalidSourceDialog = () => {
    const heading = document.createElement("p");
    const strong = document.createElement("strong"); strong.textContent = ui("sources.invalidHeading"); heading.append(strong);
    const explanation = document.createElement("p"); explanation.textContent = ui("sources.invalidExplanation");
    const valid = document.createElement("p"); valid.textContent = ui("sources.validTypes", { filetypes: sourceFiletypeList });
    return openMessageDialog({ content: [heading, explanation, valid] });
  };
  const confirmSourceRemoval = (fileName) => {
    if (localStorage.getItem(sourceRemoveConfirmationStorageKey) === "true") return Promise.resolve(true);
    const message = document.createElement("p"); message.append(ui("sources.removeQuestion"));
    const strong = document.createElement("strong"); strong.textContent = fileName; message.append(strong, "?");
    return openMessageDialog({ content: [message], confirmLabel: ui("common.remove"), rememberRemoval: true });
  };
  const confirmManagedDeletion = (name) => {
    const question = document.createElement("p"); question.textContent = ui("messages.deleteQuestion");
    const item = document.createElement("p"); const strong = document.createElement("strong"); strong.textContent = name; item.append(strong, "?");
    return openMessageDialog({ content: [question, item], confirmLabel: ui("common.delete"), variant: "delete" });
  };
  const showAppMessage = (text, { confirmLabel = "", cancelLabel = "", variant = "default", signal, distinguishDismiss } = {}) => {
    const content = (Array.isArray(text) ? text : [text]).map(paragraph => {
      const message = document.createElement("p");
      message.textContent = String(paragraph);
      return message;
    });
    return openMessageDialog({ content, confirmLabel, cancelLabel, variant, signal, distinguishDismiss });
  };
  const confirmFullAccess = () => {
    const key = "mira.shield.fullWarningAcknowledged";
    try { if (localStorage.getItem(key) === "true") return Promise.resolve(true); }
    catch { /* No storage: always confirm. */ }
    const explanation = document.createElement("p"); explanation.textContent = ui("access.fullWarning");
    const question = document.createElement("p"); const strong = document.createElement("strong"); strong.textContent = ui("access.continueQuestion"); question.append(strong);
    return openMessageDialog({ content: [explanation, question], confirmLabel: ui("common.continue"), variant: "confirm",
      rememberRemoval:key, rememberLabel:ui("access.dismissWarning") });
  };
  async function promptForInitialModel(browse = browseForModel) {
    const heading = document.createElement("p");
    const title = document.createElement("strong");
    title.textContent = ui("model.firstRunTitle");
    heading.append(title);
    const hosted = document.createElement("p");
    hosted.textContent = ui("model.firstRunHosted");
    return modelChoice([heading, hosted], ui("model.firstRunLocal"), ui("model.firstRunConnect"), browse);
  }
  async function modelChoice(content, localLabel, providerLabel, browse, recovery = false) {
    const actions = document.createElement("div");
    actions.className = "mira-dialog-actions mira-dialog-actions--center local-ui-message-dialog-actions";
    if (recovery) actions.classList.add("mira-dialog-actions--stack");
    const prompt = new AbortController();
    const addAction = (label, action = () => {}) => {
      const button = buildButton(label, {variant:"action"});
      button.addEventListener("click", () => {
        prompt.abort();
        action();
      });
      actions.append(button);
      return button;
    };
    if (!recovery) addAction(ui("common.cancel"), openModelProvidersPage);
    const local = addAction(localLabel, () => void browse());
    const providers = addAction(providerLabel, openModelProvidersPage);
    if (recovery) addAction(ui("common.cancel"));
    const primary = recovery ? local : providers;
    primary.classList.add("mira-button--primary", "local-ui-message-dialog-accept");
    primary.dataset.localUiAction = "primary";
    primary.autofocus = true;
    await openMessageDialog({
      content: [...content, actions],
      variant: recovery ? "model-memory" : "first-run-model-setup",
      actions: false,
      signal: prompt.signal
    });
  }

  function requestModelConnection(reason) {
    if (reason === "LOCAL_MODEL_TOO_LARGE" || reason === "LOCAL_MODEL_MEMORY_INSUFFICIENT") {
      const message = document.createElement("p");
      const heading = reason === "LOCAL_MODEL_TOO_LARGE" && buildHeading("panel");
      if (heading) {
        heading.textContent = ui("model.wontFit");
        message.textContent = ui("model.wontFitReason");
      } else message.textContent = ui("model.insufficientMemory");
      return modelChoice(heading ? [heading, message] : [message], ui("model.chooseAnotherLocal"), ui("modelProviders.manage"), browseForModel, true);
    }
    if (needsInitialModel()) return promptForInitialModel();
    const message = document.createElement("p");
    message.textContent = ui("model.connectRequired");
    return openMessageDialog({ content: [message], confirmLabel: ui("model.connectAction"), variant: "model-setup" });
  }

  function offerInitialModel({openedFreshDraft, activeConversationRow, hasPrompt}) {
    const key = "mira-initial-model-prompt-shown";
    // llama can assign a fresh draft its ID before mounting the sidebar row.
    const row = activeConversationRow();
    const draftId = openedFreshDraft && location.hash.match(/^#\/chat\/([^/]+)$/)?.[1];
    const conversationId = row?.dataset.conversationRow || draftId;
    const emptyConversation = location.hash === "" || location.hash === "#/" ||
      (conversationId && !hasPrompt(conversationId));
    if (emptyConversation && needsInitialModel() && sessionStorage.getItem(key) !== "true") {
      sessionStorage.setItem(key, "true");
      void promptForInitialModel();
    }
  }
  return Object.freeze({ offerInitialModel, requestModelConnection, promptForInitialModel, openMessageDialog, showInvalidSourceDialog, confirmSourceRemoval, confirmManagedDeletion, showAppMessage, confirmFullAccess });
}

export function installProviderFailureDialog({api, personas, selector, createHouseSelect}) {
  const queue = [];
  let active = false;
  const chat = () => location.hash.match(/^#\/chat\/([^/]+)$/)?.[1];
  async function present() {
    if (active) return;
    const index = queue.findIndex(item => item.conversationId === chat());
    if (index < 0) return;
    active = true;
    const [failure] = queue.splice(index, 1);
    const dialog = createAppModal("local-ui-provider-failure", {size:"large"});
    dialog.classList.add("mira-dialog--recovery");
    dialog.setAttribute("aria-labelledby", "local-ui-failure-title");
    dialog.innerHTML = `<div class="mira-dialog__body mira-dialog__body--message local-ui-message-dialog-panel">${headingMarkup("panel", '<span aria-hidden="true">⚠</span> Your request could not be completed', {id:"local-ui-failure-title"})}<p class="mira-prose--warning">The remote service provider said:<br><span></span></p></div>`;
    if (failure.source === "connection") dialog.querySelector("p").firstChild.textContent = "Connection error:";
    if (failure.source === "admission") dialog.querySelector("p").firstChild.textContent = "Model settings:";
    if (failure.source === "unknown") dialog.querySelector("p").firstChild.textContent = "Request error:";
    if (failure.source === "status") dialog.querySelector("p").firstChild.textContent = "Provider response:";
    dialog.querySelector("p span").textContent = failure.source ? failure.message : "“" + failure.message + "”";
    const {row:footer, cancel, confirm:ok} = buildDialogActions("Cancel", "OK", {surface:"message"});
    ok.dataset.ok = "";
    ok.disabled = true;
    cancel.dataset.cancel = "";
    dialog.firstElementChild.append(footer);
    const report = text => {
      let status = dialog.querySelector("[role=alert]");
      if (!status) { status = buildStatus({tone:"error", collapse:true}); footer.before(status); }
      status.textContent = text; status.hidden = !text;
    };
    const picker = replacementPicker({api,selector,createHouseSelect,ok,failure,report});
    footer.before(picker.control);
    let saving = false;
    cancel.onclick = () => dialog.close();
    dialog.oncancel = event => { if (saving) event.preventDefault(); };
    ok.onclick = async () => {
      if (saving || ok.disabled) return;
      saving = true; picker.setBusy(true); ok.disabled = cancel.disabled = true;
      try {
        const identity = await picker.resolve();
        if (!identity) return;
        if (failure.personaId === null) selector.replaceChatModel(failure.conversationId, identity);
        else {
          const result = await api("/_runtime/personas/" + encodeURIComponent(failure.personaId), {
            method:"PUT", headers:{"content-type":"application/json"}, body:JSON.stringify({modelBinding:identity})
          });
          personas.updateRecord(result.persona);
        }
        dialog.close();
      } catch (error) {
        report(error.message);
      } finally { saving = false; picker.setBusy(false); ok.disabled = cancel.disabled = false; }
    };
    dialog.onclose = () => { dialog.remove(); active = false; void present(); };
    document.body.append(dialog);
    dialog.showModal();
    void picker.load().catch(error => report(error.message));
  }
  window.addEventListener("mira-provider-failure", ({detail}) => { queue.push(detail); void present(); });
  window.addEventListener("hashchange", present);
}

function capitaliseTitleValue(value) {
  return String(value || "").replace(/(^|\s)([^\p{L}\p{N}]*)(\p{Ll})/gu, (_match, boundary, punctuation, letter) => `${boundary}${punctuation}${letter.toLocaleUpperCase()}`);
}

const wireCapitalisation = convert => (...inputs) => {
  for (const input of inputs) input.addEventListener("input", () => {
    const next = convert(input.value);
    if (next === input.value) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    input.value = next;
    if (start !== null && end !== null) input.setSelectionRange(start, end);
  });
};
const wireTitleCapitalisation = wireCapitalisation(capitaliseTitleValue);

function capitaliseSentenceValue(value) {
  return String(value || "").replace(/(^|[.!?](?:["'’”)]*)\s+|\n+\s*)(["'“‘([]*)(\p{Ll})/gu, (_match, boundary, punctuation, letter) => `${boundary}${punctuation}${letter.toLocaleUpperCase()}`);
}

const wireSentenceCapitalisation = wireCapitalisation(capitaliseSentenceValue);

function replaceInfoExpandersWithHoverHelp(root) {
  for (const infoButton of root.querySelectorAll(".local-ui-info-toggle")) {
    const helpId = infoButton.getAttribute("aria-controls") || "";
    const help = helpId ? root.querySelector(`#${CSS.escape(helpId)}`) : null;
    const line = infoButton.closest(".local-ui-title-line,.local-ui-option-line,.local-ui-project-tab");
    const label = [...(line?.children || [])].find((element) => element !== infoButton && element.matches("h1,h2,h3,label,button,span"));
    const copy = help?.textContent.trim() || "";
    if (label) {
      // Footer help opens above the label so its hidden box cannot extend the dialog.
      if (!label.closest(".mira-dialog-actions--spread")) label.classList.add("mira-tooltip--below");
      if (copy) {
        label.dataset.localUiTooltip = copy;
        label.setAttribute("aria-description", copy);
      }
    }
    infoButton.remove();
    help?.remove();
  }
}

export { wireTitleCapitalisation, wireSentenceCapitalisation, replaceInfoExpandersWithHoverHelp };

export function createMessageDialog(ui) {
  const messageDialog = createAppModal("local-ui-message-dialog", {size:"compact"});
  messageDialog.innerHTML = `
    <div class="mira-dialog__body mira-dialog__body--message local-ui-message-dialog-panel">
      <div class="mira-dialog__message local-ui-message-dialog-message"></div>
      <div class="local-ui-message-dialog-remember" hidden><label class="mira-choice-row mira-choice-row--center"></label></div>
    </div>
  `;
  const remember = messageDialog.querySelector(".local-ui-message-dialog-remember");
  remember.querySelector("label").append(buildChoice({surface:"native"}), " " + ui("sources.rememberRemoval"));
  const {row, cancel, confirm} = buildDialogActions(ui("common.cancel"), ui("common.ok"), {surface:"message"});
  cancel.classList.add("local-ui-message-dialog-cancel");
  confirm.classList.add("local-ui-message-dialog-accept");
  remember.after(row);
  return messageDialog;
}

export function wireEditorSurfaces({
  personaManageDialog, knowledgeDialog, projectCreateForm, projectDetailsPage, sidebarProjects,
  projectDialog, modelDialog, exportFormatDialog, configureMenuSurface
}) {
  const personaForm = personaManageDialog.querySelector(".local-ui-persona-form");
  const knowledgeForm = knowledgeDialog.querySelector(".local-ui-knowledge-form");

  wireTitleCapitalisation(projectCreateForm.elements.name, personaForm.elements.title, knowledgeForm.elements.name);

  wireSentenceCapitalisation(projectCreateForm.elements.summary, projectDetailsPage.querySelector('textarea[name="summary"]'), personaForm.elements.instructions, knowledgeForm.elements.description);

  for (const root of [sidebarProjects, projectDialog, personaManageDialog, knowledgeDialog]) {
    for (const menu of root.querySelectorAll('[role="menu"]')) configureMenuSurface(menu);
  }

  for (const root of [modelDialog, projectDialog, personaManageDialog, knowledgeDialog, exportFormatDialog]) replaceInfoExpandersWithHoverHelp(root);
  return { personaForm, knowledgeForm };
}
