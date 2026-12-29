import { enrolSendRoundel } from "./control-button.js";
import { enrolModelTrigger, stylePickerGroup } from "./control-dropdown.js";
import { iconMarkup } from "./icons.js";
import { buildButton, adoptComposerRoundel, enrolAddRoundel, enrolMenuTriggers, dropdownTrigger } from "./style-central.js";
import { conferenceTurn, turnRoster } from "./conference-models.js";
// llama.cpp audio-recording.ts emits this exact 44-byte PCM16 WAV layout.
// Only discard digital silence (one quantisation step either side of zero).
// Unknown encodings, including the vendor conversion fallback, go to ASR.
async function silentRecording(file, signal) {
  if (!file.size) return true;
  if (file.type !== "audio/wav" || file.size < 44 || file.size % 2) return false;
  const header = new DataView(await file.slice(0,44).arrayBuffer());
  const tag = offset => String.fromCharCode(...new Uint8Array(header.buffer,offset,4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE" || tag(12) !== "fmt " || tag(36) !== "data" ||
      header.getUint32(4,true) !== file.size - 8 || header.getUint32(16,true) !== 16 ||
      header.getUint16(20,true) !== 1 || header.getUint16(34,true) !== 16 ||
      header.getUint32(40,true) !== file.size - 44) return false;
  // Inspect the whole recording, not just a quiet lead-in. Bound memory even
  // for a long silent recording that would exceed the transcription limit.
  const chunk = 512 * 1024;
  for (let start = 44; start < file.size; start += chunk) {
    signal.throwIfAborted();
    const samples = new Int16Array(await file.slice(start,start + chunk).arrayBuffer());
    for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > 1) return false;
  }
  return true;
}

// Composer recognition and submission guards. Model state remains with the
// model selector and response anchoring remains with response-view.
export function createComposer({ coding, ui, openSpeechSettings, getModelIdentity, hasConfiguredModel, showModelSetupRequired, closeManagementPages, beginResponseAnchor, syncResponse, showAppMessage }) {
  let footerObserver = null;
  let observedFooter = null;
  let dictation = null;
  let speechSetup;
  const currentDraft = () => document.querySelector("form.conversation-chat-form textarea");
  const routeIdentity = () => location.pathname + location.search + location.hash;
  const dictationCurrent = (operation) => operation.textarea.isConnected && currentDraft() === operation.textarea && routeIdentity() === operation.route;
  let codeButton;
  const codingHere = () => (document.documentElement.dataset.localUiProjectComposer !== "true" || document.querySelector('[data-seam-kind="tasks"]:not([hidden])')) && coding?.active();
  const composerPlaceholder = () => codingHere() ? "Start coding" : document.documentElement.dataset.localUiProjectComposer === "true" ? ui("project.startThread") : ui("composer.placeholder");
  function finishDictation(operation) {
    if (operation !== dictation) return;
    dictation = null;
    operation.textarea.placeholder = composerPlaceholder();
    const button = operation.textarea.closest("form")?.querySelector('[data-local-ui-dictating="true"]');
    if (!button) return;
    delete button.dataset.localUiDictating;
    delete button.dataset.localUiTooltip;
    button.removeAttribute("aria-busy");
    button.removeAttribute("aria-label");
    button.querySelector("[data-local-ui-transcribing-spinner]")?.remove();
    button.querySelector("svg")?.style.removeProperty("display");
  }
  const cancelDictation = () => {
    const operation = dictation;
    if (!operation) return;
    operation.controller.abort();
    finishDictation(operation);
  };
  Object.defineProperty(globalThis, "__miraDictation", { value: Object.freeze({
    async transcribe(stop, { read, write, retain }) {
      const operation = { textarea: currentDraft(), route: routeIdentity(), controller: new AbortController() };
      if (!operation.textarea || dictation) { await stop(); return; }
      dictation = operation;
      const current = () => dictation === operation && !operation.controller.signal.aborted && dictationCurrent(operation);
      let file;
      try {
        file = await stop();
        if (!current()) return;
        if (await silentRecording(file,operation.controller.signal)) {
          if (current()) {
            finishDictation(operation);
            await showAppMessage(ui("composer.silent"));
          }
          return;
        }
        if (!current()) return;
        const page = globalThis.__miraPlanningPage;
        const response = await fetch("/_runtime/dictation", { method: "POST", body: file,
          signal: operation.controller.signal, headers: { "content-type": "application/octet-stream",
            ...(getModelIdentity?.() ? {"x-mira-model-identity": getModelIdentity()} : {}),
            "x-mira-incarnation": page.incarnationId, "x-mira-ui-revision": page.uiRevision } });
        if (!response.ok) throw new Error("DICTATION_FAILED");
        const result = await response.json();
        if (typeof result.text !== "string" || !result.text.trim()) throw new Error("DICTATION_EMPTY");
        if (current()) {
          const draft = read();
          write(draft + (draft && !/\s$/.test(draft) ? " " : "") + result.text.trim());
        }
      } catch {
        if (current()) {
          finishDictation(operation);
          if (file) retain(file);
          await showAppMessage(file ? "Could not transcribe the recording. Your draft is unchanged and the recording is attached so you can send it or record again." : ui("composer.silent"));
        }
      } finally {
        finishDictation(operation);
      }
    }
  }), configurable: false, writable: false });
  window.addEventListener("pagehide", cancelDictation);
  // A deliberate microphone click keeps typing focus/caret in this composer.
  document.addEventListener("pointerdown", (event) => {
    if (event.button === 0 && event.target.closest?.('[data-local-ui-recorder="true"]')) {
      event.preventDefault(); currentDraft()?.focus({ preventScroll: true });
    }
  }, true);
  document.addEventListener("click", (event) => {
    if (!dictation || !event.target.closest?.('form.conversation-chat-form :is([data-local-ui-recorder="true"],button:has(svg.lucide-mic))')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cancelDictation();
  }, true);

  function composerRequiresModel(form) {
    return Boolean(form?.matches?.("form.conversation-chat-form") && !hasConfiguredModel() && !conferenceTurn(null).modelIdentity);
  }
  function findComposerFooter(form) {
    if (!form) return null;
    let candidate = form;
    while (candidate.parentElement && !candidate.parentElement.classList.contains("chat-screen")) { candidate = candidate.parentElement; if (candidate === document.body) return form.parentElement; }
    return candidate;
  }
  function configureComposerFooter(form) {
    if (dictation && !dictationCurrent(dictation)) cancelDictation();
    const footer = findComposerFooter(form); if (!footer) return null;
    const submit = form?.querySelector('button[type="submit"]');
    if (submit) {
      if (composerRequiresModel(form)) submit.dataset.localUiModelSetupRequired = "true";
      else if (submit.dataset.localUiModelSetupRequired === "true") delete submit.dataset.localUiModelSetupRequired;
      enrolSendRoundel(submit);
    }
    const textarea = form?.querySelector("textarea");
    // The stock submit owner includes ready attachments and recording state.
    // Reflect its decision for house styling; never replace it with text-only admission.
    const syncSend = () => { if (submit) submit.dataset.localUiEmpty = String(submit.disabled); };
    if (submit && !submit.dataset.localUiSendStateBound) {
      submit.dataset.localUiSendStateBound = "true";
      new MutationObserver(syncSend).observe(submit, { attributes: true, attributeFilter: ["disabled"] });
    }
    syncSend(); footer.classList.add("mira-toolbar--composer","local-ui-composer-footer");
    if (observedFooter !== footer) { footerObserver?.disconnect(); observedFooter = footer; footerObserver = new ResizeObserver(() => document.documentElement.style.setProperty("--mira-composer-footer-height", `${Math.ceil(footer.getBoundingClientRect().height)}px`)); footerObserver.observe(footer); }
    document.documentElement.style.setProperty("--mira-composer-footer-height", `${Math.ceil(footer.getBoundingClientRect().height)}px`);
    return footer;
  }
  // The pinned stock model control is a nested dropdown + tooltip trigger.  Once
  // adopted, it remains only as the visible button: this controller owns every
  // interaction and the injected model selector owns the only menu/tooltip.
  function adoptStockModelPicker(button, { modelMenu, openModelMenu, ui }) {
    if (!button || button.dataset.localUiModelPicker === "true") return;
    const vendorTrigger = button.hasAttribute("data-dropdown-menu-trigger") || button.dataset.slot === "tooltip-trigger";
    enrolModelTrigger(button, vendorTrigger);
    button.setAttribute("aria-label", ui("model.change"));
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", modelMenu.id);
    button.removeAttribute("title");

    const suppressVendorTrigger = (event) => event.stopImmediatePropagation();
    for (const type of ["pointerdown", "pointerenter", "pointerleave", "pointermove", "focus", "blur", "focusin", "focusout"]) {
      button.addEventListener(type, suppressVendorTrigger, true);
    }
    button.addEventListener("keydown", (event) => {
      if (!["Enter", " ", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      openModelMenu(button);
    }, true);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      openModelMenu(button);
    }, true);
  }
  function reconcileStockToolbar({
    vendorDom,
    ui,
    resolution,
    controls,
    exportButton,
    accessButton,
    modelMenu,
    modelSelector,
    attachments,
    openModelMenu
  }) {
    enrolMenuTriggers(document);
    const textarea = document.querySelector("form.conversation-chat-form textarea");
    if (textarea && !textarea.dataset.localUiDefaultPlaceholder) textarea.dataset.localUiDefaultPlaceholder = ui("composer.placeholder");
    if (textarea) textarea.setAttribute("placeholder", dictation && dictationCurrent(dictation) ? "Transcribing…" : composerPlaceholder());
    const conversationForm = textarea?.closest("form.conversation-chat-form");
    configureComposerFooter(conversationForm);
    const composer = textarea?.parentElement?.parentElement;
    const toolbar = composer?.querySelector('div[style*="container-type"]');
    if (!toolbar) return { textarea, composer, toolbar: null };
    const rightActionSlot = vendorDom.composerRightActionSlot(toolbar, conversationForm);
    let stockModelButton = vendorDom.stockModelButton(toolbar);
    // A mounted MIRA trigger is the permanent slot.  Stock can render a late
    // package fallback after that slot exists; it is not a second selector.
    if (stockModelButton?.dataset.localUiModelPicker === "true") {
      for (const packageIcon of toolbar.querySelectorAll("button svg.lucide-package")) {
        const fallbackButton = packageIcon.closest("button");
        if (fallbackButton && fallbackButton !== stockModelButton) fallbackButton.remove();
      }
      for (const packageIcon of toolbar.querySelectorAll("svg.lucide-package")) {
        if (packageIcon.closest("button")) continue;
        const fallback = packageIcon.closest("span");
        if (fallback) fallback.remove();
        else packageIcon.remove();
      }
      for (const fallback of toolbar.querySelectorAll("p,span")) {
        if (/^No models available\.?$/i.test(fallback.textContent.trim())) fallback.remove();
      }
    }
    if (!stockModelButton) {
      const emptyModelText = [...toolbar.querySelectorAll("p,span")].find((element) => /^No models available\.?$/i.test(element.textContent.trim()));
      emptyModelText?.remove();
      stockModelButton = dropdownTrigger({surface:"prompt"});
      stockModelButton.dataset.localUiModelTrigger = "true";
      stockModelButton.textContent = ui("model.notConfigured");
      (rightActionSlot || toolbar).insertBefore(stockModelButton, rightActionSlot?.firstChild || (controls?.parentElement === toolbar ? controls : toolbar.firstChild));
    }
    if (stockModelButton) {
      const selectorGroup = rightActionSlot || stockModelButton.parentElement;
      if (selectorGroup && stockModelButton.parentElement !== selectorGroup) selectorGroup.insertBefore(stockModelButton, selectorGroup.firstChild);
      const contextGauge = vendorDom.stockContextGauge(toolbar);
      let contextGaugeHost = contextGauge;
      while (contextGaugeHost?.parentElement && contextGaugeHost.parentElement !== selectorGroup) contextGaugeHost = contextGaugeHost.parentElement;
      if (contextGaugeHost && contextGaugeHost.parentElement === selectorGroup) {
        contextGaugeHost.hidden = resolution?.state !== "ready";
        if (contextGaugeHost.nextElementSibling !== stockModelButton) selectorGroup.insertBefore(contextGaugeHost, stockModelButton);
      }
      if (controls.parentElement !== selectorGroup || controls.previousElementSibling !== stockModelButton) stockModelButton.insertAdjacentElement("afterend", controls);
    } else if (controls.parentElement !== toolbar) toolbar.insertBefore(controls, toolbar.children[1] || null);
    const stockAddButton = [...toolbar.querySelectorAll("button")].find((button) => button !== exportButton && button !== accessButton && !controls.contains(button) && (/add|attach|upload/i.test(`${button.getAttribute("aria-label") || ""} ${button.title || ""}`) || button.querySelector("svg.lucide-plus")));
    const stockFileInput = textarea.closest("form")?.parentElement?.querySelector(':scope > input[type="file"]')
      || [...document.querySelectorAll('input[type="file"]')].find((input) => !input.closest("dialog,#local-ui-project-dialog,#local-ui-knowledge-dialog,.chat-message-user"));
    attachments.prepareChatFileInput(stockFileInput);
    if (stockAddButton?.parentElement) {
      stockAddButton.dataset.localUiRoundel = "true";
      enrolAddRoundel(stockAddButton);
      // Adopt the vendor recorder in place; its handler and lifecycle stay stock-owned.
      const recordButton = [...toolbar.querySelectorAll('button[data-slot="button"]')].find((button) => button.querySelector("svg.lucide-mic") || button.textContent.trim() === "Stop recording");
      if (recordButton || !toolbar.querySelector('button[type="submit"]')) speechSetup?.remove();
      else {
        if (!speechSetup) {
          // Stock mounts Record only for an audio-capable target. Otherwise offer
          // configuration, never recording or an implicit model download.
          speechSetup = buildButton("");
          speechSetup.innerHTML = iconMarkup("microphone", {size:"md", bold:true});
          speechSetup.querySelector("svg").classList.add("mira-icon--muted");
          speechSetup.dataset.localUiTooltip = ui("composer.speechSetup");
          speechSetup.setAttribute("aria-label", speechSetup.dataset.localUiTooltip);
          speechSetup.dataset.localUiRoundel = "true";
          speechSetup.addEventListener("click", openSpeechSettings);
        }
        adoptComposerRoundel(speechSetup, stockAddButton);
        if (controls.nextElementSibling !== speechSetup) controls.after(speechSetup);
      }
      if (recordButton) {
        const recording = recordButton.textContent.trim() === "Stop recording";
        const busy = Boolean(dictation && dictationCurrent(dictation));
        adoptComposerRoundel(recordButton, stockAddButton, recording || busy);
        recordButton.dataset.localUiRoundel = "true";
        recordButton.dataset.localUiRecorder = "true";
        if (busy && recordButton.dataset.localUiDictating !== "true") {
          recordButton.dataset.localUiTooltip = ui("composer.cancelDictation");
          recordButton.dataset.localUiDictating = "true"; recordButton.setAttribute("aria-busy", "true"); recordButton.setAttribute("aria-label", ui("composer.cancelDictation"));
          const spinner = document.createElement("span"); spinner.className = "mira-spinner mira-spinner--md local-ui-model-spinner"; spinner.dataset.localUiTranscribingSpinner = "true"; spinner.setAttribute("aria-hidden", "true");
          recordButton.querySelector("svg")?.style.setProperty("display", "none"); recordButton.append(spinner);
        }
      }
      adoptComposerRoundel(exportButton, stockAddButton);
      if (exportButton.parentElement !== stockAddButton.parentElement || exportButton.previousElementSibling !== stockAddButton) stockAddButton.insertAdjacentElement("afterend", exportButton);
      adoptComposerRoundel(accessButton, stockAddButton);
      if (accessButton.parentElement !== stockAddButton.parentElement || accessButton.previousElementSibling !== exportButton) exportButton.insertAdjacentElement("afterend", accessButton);
    } else {
      if (exportButton.parentElement !== toolbar) toolbar.insertBefore(exportButton, controls);
      if (accessButton.parentElement !== toolbar || accessButton.previousElementSibling !== exportButton) exportButton.insertAdjacentElement("afterend", accessButton);
    }
    if (codingHere()) {
      if (!codeButton) {
        codeButton = buildButton("", {variant:"roundel"});
        codeButton.id = "local-ui-view-code";
        codeButton.dataset.localUiTooltip = "View code";
        codeButton.setAttribute("aria-label","View code");
        codeButton.innerHTML = iconMarkup("viewCode",{size:"toolbar",bold:true});
        codeButton.addEventListener("click", () => { if (codingHere()) coding.open(); });
      }
      if (stockAddButton) adoptComposerRoundel(codeButton, stockAddButton);
      codeButton.disabled = coding.canViewCode?.() === false;
      if (accessButton.nextElementSibling !== codeButton) accessButton.after(codeButton);
    } else codeButton?.remove();
    adoptStockModelPicker(stockModelButton, { modelMenu, openModelMenu, ui });
    if (stockModelButton) {
      const selectorGroup = stockModelButton.parentElement;
      if (selectorGroup) {
        selectorGroup.style.flexDirection = "row";
        selectorGroup.style.alignItems = "center";
        selectorGroup.style.flexWrap = "nowrap";
        selectorGroup.style.gap = "5px";
      }
      const configured = modelSelector.hasConfiguredModel();
      const displayName = modelSelector.activeModelName() || [...modelSelector.responseModelNames()][0] || stockModelButton.textContent;
      const conference = turnRoster().length > 0;
      const compact = conference ? "Persona models in use" : configured ? modelSelector.compactModelName(displayName) : ui("model.notConfigured");
      stockModelButton.setAttribute("aria-label", conference ? compact : configured ? ui("model.change") : ui("model.setup"));
      const status = conference ? "conference" : modelSelector.pickerStatus();
      stockModelButton.classList.remove("bg-red-400/10", "!text-red-400", "text-red-400!", "hover:bg-red-400/20", "hover:text-red-400");
      stockModelButton.dataset.modelStatus = status;
      stockModelButton.dataset.localUiTooltip = conference ? compact : status === "loading" ? ui("model.loading") : status === "unavailable" ? ui("model.unavailable") + " — " + ui("model.change") : configured ? modelSelector.modelFullName(displayName) : ui("model.setup");
      stockModelButton.querySelector("svg.lucide-package")?.setAttribute("hidden", "");
      const label = [...stockModelButton.querySelectorAll("span")].find((element) => element.textContent?.trim());
      if (label && label.textContent.trim() !== compact) label.textContent = compact;
      else {
        const textNode = [...stockModelButton.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
        if (textNode && textNode.textContent.trim() !== compact) textNode.textContent = compact;
      }
      dropdownTrigger({button:stockModelButton, surface:"prompt"});
    }
    return { textarea, composer, toolbar };
  }
  const isRecording = (form) => Boolean(form?.querySelector('[data-local-ui-recorder="true"]')?.textContent.includes("Stop recording"));
  document.addEventListener("submit", (event) => { if (isRecording(event.target)) { event.preventDefault(); event.stopImmediatePropagation(); return; } cancelDictation(); const edited = Boolean(event.target?.querySelector?.('textarea[placeholder="Edit your message..."]')); const ordinary = event.target?.matches?.("form.conversation-chat-form") && !edited; if (!edited && !ordinary) return; if (ordinary && composerRequiresModel(event.target)) { event.preventDefault(); event.stopImmediatePropagation(); void showModelSetupRequired(); return; } if (ordinary && document.documentElement.dataset.localUiProjectComposer === "true") closeManagementPages(); beginResponseAnchor(edited); setTimeout(syncResponse, 0); }, true);
  const preventWhenMissing = (event, form) => { if (isRecording(form)) { event.preventDefault(); event.stopImmediatePropagation(); return; } if (form && dictation) cancelDictation(); if (!form || !composerRequiresModel(form)) return; event.preventDefault(); event.stopImmediatePropagation(); void showModelSetupRequired(); };
  document.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing) preventWhenMissing(event, event.target?.closest?.("form.conversation-chat-form textarea")?.closest("form.conversation-chat-form")); }, true);
  document.addEventListener("click", (event) => preventWhenMissing(event, event.target?.closest?.("form.conversation-chat-form button[type=submit]")?.closest("form.conversation-chat-form")), true);
  return Object.freeze({ reconcile: configureComposerFooter, reconcileStockToolbar, composerRequiresModel });
}

export function createPromptSelectorSurfaces(ui) {
  const controls = document.createElement("div");
  controls.id = "local-ui-controls";
  controls.className = "mira-toolbar--compact";
  const reasoningSlot = document.createElement("span");
  reasoningSlot.className = "mira-toolbar__slot";
  reasoningSlot.dataset.localUiTooltip = ui("reasoning.change");
  const effort = dropdownTrigger({surface:"prompt", label:ui("reasoning.label"), menu:"local-ui-reasoning-menu"});
  effort.id = "local-ui-reasoning-button";
  reasoningSlot.append(effort);
  const personaSlot = document.createElement("span");
  stylePickerGroup(personaSlot);
  const participant = dropdownTrigger({surface:"prompt", label:ui("persona.change"), menu:"local-ui-persona-menu"});
  participant.classList.add("local-ui-persona");
  participant.dataset.localUiTooltip = ui("persona.change");
  participant.textContent = ui("persona.default");
  personaSlot.append(participant);
  controls.append(reasoningSlot, personaSlot);

  const reasoningMenu = document.createElement("div");
  reasoningMenu.id = "local-ui-reasoning-menu";
  reasoningMenu.setAttribute("popover", "auto");
  reasoningMenu.setAttribute("role", "menu");

  const personaMenu = document.createElement("div");
  personaMenu.id = "local-ui-persona-menu";
  personaMenu.setAttribute("popover", "auto");
  personaMenu.setAttribute("role", "menu");
  return {controls, effort, participant, reasoningMenu, personaMenu};
}


export function createMountedComposer({
  coding,
  vendorDom, ui, openSpeechSettings, modelSelectorUi, responseViewUi, hasConfiguredModel, showModelSetupRequired,
  closeManagementPages, showAppMessage, controls, exportButton, accessButton, modelMenu, attachmentsUi, openModelMenu
}) {
  const composer = createComposer({
    coding,
    ui, openSpeechSettings, getModelIdentity: () => modelSelectorUi.currentResolution().identity,
    hasConfiguredModel, showModelSetupRequired, closeManagementPages, showAppMessage,
    beginResponseAnchor: responseViewUi.beginResponseAnchor,
    syncResponse: responseViewUi.syncResponseAnchor
  });
  return resolution => composer.reconcileStockToolbar({
    vendorDom, ui, resolution, controls, exportButton, accessButton, modelMenu,
    modelSelector: modelSelectorUi, attachments: attachmentsUi, openModelMenu
  });
}
