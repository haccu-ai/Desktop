import { createProviderReconnect } from "./provider-reconnect.js";
import { styleFieldGroup } from "./control-field.js";
import { buildStatus } from "./control-status.js";
import { buildForm } from "./control-form.js";
import { iconMarkup } from "./icons.js";
import { headingMarkup } from "./control-heading.js";
import { buildDropdown, buildDropdownChevron, buildButton, buildLineItemCard, cardActionColumn as providerActionColumn } from "./style-central.js";
import { createFixedModelPicker } from "./fixed-model-picker.js";
import { showProviderEditor } from "./dialogs.js";
import { cancelOtherLogin, providerConnectMenu, setProviderConnectionStatus } from "./provider-connect-menu.js";
import { createCompatibleRows } from "./compatible-providers.js";

export function createModelProvidersUi({
  api, ui, uiHtml, modelsSvg, createHouseSelect, createRightPaneElement, createRightPaneAction, createRightPaneField,
  attachSecretToggle, createRightPaneLayout, setRightPaneModifier, enrolRightPaneElement,
  positionRowMenu, chooseLocal, showAppMessage, isActive, onCatalogueChanged, onModelSelectionChanged, requestLayout,
  currentModelIdentity = () => localStorage.getItem("mira.draftModelIdentity.v1")
}) {
const modelsSettingsLayout = createRightPaneLayout({
  contentClass: "mira-stack",
  titleMarkup: `${modelsSvg("mira-icon--heading")}${headingMarkup("section", uiHtml("modelProviders.settings"))}`
});
const modelsSettingsShell = modelsSettingsLayout.layout;
modelsSettingsShell.hidden = true;
const modelsSettingsContent = document.createElement("div");
const advanced = document.createElement("details");
const summary = createRightPaneElement("subheading", {tag:"summary", className:"mira-heading--disclosure", text:ui("roleManager.advanced")});
summary.prepend(buildDropdownChevron());
advanced.classList.add("mira-card-group--separated");
advanced.append(summary);
modelsSettingsLayout.scroll.append(modelsSettingsContent, advanced);
modelsSettingsContent.classList.add("mira-stack", "local-ui-models-settings-content");

function providerDisplayName(provider) {
  return ui(provider.id === "openai-chatgpt" ? "modelProviders.chatGpt" : provider.id === "openai-codex" ? "modelProviders.codex" : provider.id === "openai" ? "modelProviders.openAi" : provider.id === "anthropic" ? "modelProviders.anthropic" : "modelProviders.providerName");
}
function providerAction(label, action, surface = "default") {
  const button = createRightPaneAction(label, {surface});
  button.addEventListener("click", (event) => {
    Promise.resolve(action(event)).catch((error) => void showAppMessage(error.message));
  });
  return button;
}
const scalarField = (placeholder, type = "text") => createRightPaneField(placeholder, type);
function secretField(placeholder) {
  const control = document.createElement("span");
  control.className = "local-ui-right-pane-secret-control";
  const input = scalarField(placeholder, "password");
  control.append(input);
  attachSecretToggle(input, control);
  return { control, input };
}
function deviceCodeField(code) {
  const control = document.createElement("span");
  control.className = "local-ui-right-pane-secret-control";
  styleFieldGroup(control, "code");
  const input = scalarField("");
  input.type = "text";
  input.value = String(code || "");
  input.readOnly = true;
  input.spellcheck = false;
  input.setAttribute("spellcheck", "false");
  input.autocomplete = "off";
  input.setAttribute("aria-label", ui("modelProviders.copyDeviceCode"));
  // Device codes are short public values.  Reserve room for the code,
  // the shared copy affordance and their insets—not the API-key width.
  const codeWidth = Math.min(192, Math.max(128, Math.ceil([...input.value].length * 7.5) + 48));
  control.style.setProperty("--mira-device-code-width", `${codeWidth}px`);
  control.append(input);
  const copy = buildButton("", {variant:"copyDeviceCode"});
  copy.dataset.copied = "false";
  copy.setAttribute("aria-label", ui("modelProviders.copyDeviceCode"));
  copy.dataset.localUiTooltip = ui("modelProviders.copyDeviceCode");
  const copyIcon = iconMarkup("copy", { className: "mira-icon--field" });
  const copiedIcon = iconMarkup("copied", { className: "mira-icon--field" });
  copy.innerHTML = copyIcon;
  let resetTimer = null;
  copy.addEventListener("click", async () => {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(input.value);
      else {
        input.select();
        document.execCommand("copy");
        input.setSelectionRange(0, 0);
      }
      copy.dataset.copied = "true";
      copy.setAttribute("aria-label", ui("modelProviders.deviceCodeCopied"));
      copy.dataset.localUiTooltip = ui("modelProviders.deviceCodeCopied");
      copy.innerHTML = copiedIcon;
      clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        if (!copy.isConnected) return;
        copy.dataset.copied = "fading";
        setTimeout(() => {
          if (!copy.isConnected) return;
          copy.innerHTML = copyIcon;
          copy.dataset.copied = "false";
          copy.setAttribute("aria-label", ui("modelProviders.copyDeviceCode"));
          copy.dataset.localUiTooltip = ui("modelProviders.copyDeviceCode");
        }, 180);
      }, 1_100);
    } catch {}
  });
  control.append(copy);
  return control;
}
async function chooseHostedModel(profileId, modelId) {
  // R01-E — delegate the hosted choice to the existing browser model-selector
  // owner: it refreshes the canonical target catalogue and arms (new draft)
  // or mounts (existing thread) the canonical target identity in browser state.
  // No hosted POST to UiHost and no health-derived selection state.
  await onModelSelectionChanged({ profileId, modelId });
  await refreshModelProviders();
  requestLayout();
}
async function providerConnected(profileId) {
  await onModelSelectionChanged({ connectedProvider: profileId });
}
const fixedModels = createFixedModelPicker({
  ui, buildDropdown, createHouseSelect, currentIdentity: currentModelIdentity,
  choose: chooseHostedModel,
  fail: async error => { await refreshModelProviders(); await showAppMessage(error.message); }
});
let loginRun = 0;
async function runChatGptLogin(status, actions, actionColumn, selectedMethod, lineItem, providerId, existingOperation = null, onConnected = providerConnected) {
  const run = ++loginRun, superseded = () => run !== loginRun;
  const restoreRow = () => {
    setProviderConnectionStatus(ui, showAppMessage, status);
    setRightPaneModifier(lineItem, "provider-code", false);
    actions.replaceChildren(actionColumn);
  };
  const loginPath = `/_runtime/models/providers/${providerId}/login`;
  let operationId = existingOperation?.id || null;
  let cancelRequested = false;
  const browserMode = providerId === "openai-chatgpt" || selectedMethod === "browser" || existingOperation?.events?.some((event) => event.type === "auth_url");
  let browserOpened = false;
  let browserLaunchUnconfirmed = false;
  let deviceBrowserOpened = false;
  let methodSubmitted = Boolean(existingOperation) || providerId === "openai-chatgpt";
  const loginRequestController = new AbortController();
  const loginApi = (path, options = {}) => api(path, { ...options, signal: loginRequestController.signal });
  let providerLoginPromptId = null;
  const cancel = providerAction(ui("common.cancel"), async () => {
    cancelRequested = true;
    cancel.disabled = true;
    setProviderConnectionStatus(ui, showAppMessage, status, { state: "connecting", message: ui("modelProviders.cancelling") });
    // The creation response supplies the ID needed to cancel the vendor operation.
    if (!operationId) return;
    loginRequestController.abort();
    await api(`${loginPath}/${encodeURIComponent(operationId)}`, { method: "DELETE" });
    await refreshModelProviders();
  }, "text");
  actionColumn.replaceWith(providerActionColumn(cancel));
  const showBrowserWaiting = () => setProviderConnectionStatus(ui, showAppMessage, status, {
    state: "connecting"
  });
  try {
    if (browserMode) showBrowserWaiting();
    if (!existingOperation) {
      await cancelOtherLogin(api, providerId).catch(error => { if (!cancelRequested) throw error; });
      if (cancelRequested) return void await refreshModelProviders();
      if (superseded()) return restoreRow();
    }
    const started = existingOperation || await loginApi(loginPath, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    operationId = started.id;
    if (cancelRequested) {
      await api(`${loginPath}/${encodeURIComponent(operationId)}`, { method: "DELETE" });
      await refreshModelProviders();
      return;
    }
    while (!cancelRequested) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (cancelRequested) break;
      const operation = await loginApi(`${loginPath}/${encodeURIComponent(started.id)}`).catch(error => { throw Object.assign(error, { poll: true }); });
      if (superseded()) return restoreRow();
      if (operation.status !== "running") {
        if (!cancelRequested && operation.status === "complete") {
          // Request focus once for a still-visible sign-in; the desktop can decline.
          if ((browserOpened || deviceBrowserOpened) && lineItem.getClientRects().length)
            try { window.focus(); } catch { /* Focus is optional, unlike completing sign-in. */ }
          await onConnected(providerId).catch(error => console.warn("Could not refresh subscription models", error));
        }
        await refreshModelProviders();
        if (!cancelRequested && operation.status === "failed" && !operation.revocationPending) await showAppMessage(ui("modelProviders.loginFailed"));
        return;
      }
      const device = operation.events.findLast?.((event) => event.type === "device_code");
      const authUrl = operation.events.findLast?.((event) => event.type === "auth_url");
      if (authUrl) {
        if (!browserOpened) {
          browserOpened = true;
          try {
            await loginApi(`${loginPath}/${encodeURIComponent(started.id)}/open`, { method: "POST" });
          } catch (error) {
            if (cancelRequested || ![409, 502].includes(error.status)) throw error;
            // A desktop handoff can report failure after the browser has opened.
            // Pi's operation still owns the outcome, so keep watching it.
            browserLaunchUnconfirmed = true;
          }
        }
        if (browserLaunchUnconfirmed) setProviderConnectionStatus(ui, showAppMessage, status, {
          state: "connecting",
          link: { open: () => loginApi(`${loginPath}/${encodeURIComponent(started.id)}/open`, {method:"POST"}).catch(error => { if (!cancelRequested && !superseded()) throw error; }), href: authUrl.url, label: ui("modelProviders.openSignInPage") },
        });
        else showBrowserWaiting();
      } else if (device) {
        setRightPaneModifier(lineItem, "provider-code", true);
        if (!deviceBrowserOpened && device.verificationUri) {
          await loginApi(`${loginPath}/${encodeURIComponent(started.id)}/open`, { method: "POST" });
          deviceBrowserOpened = true;
        }
        actions.replaceChildren(deviceCodeField(device.userCode), providerActionColumn(cancel));
      }
      if (operation.prompt && operation.prompt.id !== providerLoginPromptId) {
        providerLoginPromptId = operation.prompt.id;
        if (!methodSubmitted) {
          if (operation.prompt.type !== "select" || !operation.prompt.options?.some((option) => option.id === selectedMethod)) throw new Error("The selected login method is unavailable");
          await loginApi(`${loginPath}/${encodeURIComponent(started.id)}/respond`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: selectedMethod }) });
          methodSubmitted = true;
          continue;
        }
        if (providerId === "openai-codex" && browserMode && operation.prompt.type === "manual_code") {
          if (!authUrl) showBrowserWaiting();
          continue;
        }
        const choices = createRightPaneElement("inline-form", { tag: "span" });
        const respond = async (value) => {
          await loginApi(`${loginPath}/${encodeURIComponent(started.id)}/respond`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }) });
          choices.remove();
        };
        if (operation.prompt.options?.length) {
          for (const option of operation.prompt.options) choices.append(providerAction(option.label, () => respond(option.id)));
        } else {
          const value = scalarField(providerId === "openai-chatgpt" ? ui("modelProviders.pasteCallback") : operation.prompt.message || "", operation.prompt.type === "secret" ? "password" : "text");
          choices.append(value, providerAction(ui("common.continue"), () => respond(value.value)));
          queueMicrotask(() => value.focus());
        }
        actions.replaceChildren(choices, providerActionColumn(cancel));
      }
    }
  } catch (error) {
    if (superseded()) restoreRow();
    else if (cancelRequested && !operationId) await refreshModelProviders();
    else if (!cancelRequested) {
      setProviderConnectionStatus(ui, showAppMessage, status);
      if (operationId && !error.poll) {
        await api(`${loginPath}/${encodeURIComponent(operationId)}`, {method:"DELETE"}).catch(() => {});
      }
      await refreshModelProviders();
      await showAppMessage(error.message);
    }
  }
  finally { cancel.remove(); }
}
const fixedProviderMenuLabels = Object.freeze({
  "openai-chatgpt": "modelProviders.chatGptMenu",
  "openai-codex": "modelProviders.codex",
  openai: "modelProviders.openAiMenu",
  anthropic: "modelProviders.anthropicMenu"
});
function fixedProviderIdentity(name, status) {
  const identity = document.createElement("span");
  identity.className = "mira-card__identity mira-card__identity--columns local-ui-provider-identity";
  identity.append(name, status);
  return identity;
}
function fixedProviderError(message) {
  const error = buildStatus({tone:"error", className:"local-ui-provider-connection-error"});
  error.textContent = ui("modelProviders.connectionFailed", { error: message || ui("modelProviders.loginFailed") });
  return error;
}
function providerRow(label, options) {
  const name = document.createElement("strong");
  name.className = "mira-card__label local-ui-pane-list-item-label";
  name.textContent = label;
  const status = document.createElement("span");
  status.className = "mira-card__meta local-ui-pane-item-meta";
  const identity = fixedProviderIdentity(name, status);
  const { heading, actions } = buildLineItemCard(createRightPaneElement, identity, options);
  return { heading, name, status, identity, actions };
}
function renderFixedProvider(provider, activeLogin = null, flow, targets = []) {
  const connected = flow?.connected ?? providerConnected;
  const run = flow?.run ?? (task => task());
  const section = createRightPaneElement("section", { tag: "section", className: "mira-stack" });
  const { heading, name, status, identity, actions } = providerRow(providerDisplayName(provider));
  const renderDisconnected = () => {
    setRightPaneModifier(heading, "provider-code", false);
    status.replaceChildren();
    const connect = providerAction(ui("modelProviders.login"), () => run(async () => {
      await cancelOtherLogin(api, provider.id);
      if (!provider.environmentAvailable) return renderApiKeyEditor();
      try { await api(`/_runtime/models/providers/${provider.id}/environment`, {method:"POST"}); }
      catch (error) { renderApiKeyEditor(); await showAppMessage(error.message); return; }
      await connected(provider.id);
      await refreshModelProviders();
    }), "text");
    actions.replaceChildren(providerActionColumn(connect));
    heading.replaceChildren(identity, actions);
    section.replaceChildren(heading);
  };
  const renderApiKeyEditor = () => {
    const { control, input } = secretField(ui("modelProviders.apiKey"));
    input.required = true;
    input.setAttribute("aria-label", ui("modelProviders.apiKey"));
    const form = buildForm(), keyPage = new AbortController();
    form.classList.add("mira-form--credential");
    const actions = createRightPaneElement("inline-form");
    const cancel = providerAction(ui("common.cancel"), () => dialog.close());
    const ok = createRightPaneAction(ui("common.ok"), {type:"submit"});
    actions.append(cancel, ok);
    form.append(control);
    if (provider.id === "openai") form.append(providerAction(ui("modelProviders.createApiKey"),
      () => api("/_runtime/models/providers/openai/key-page", {method:"POST", signal:keyPage.signal}).catch(error => { if (!keyPage.signal.aborted) throw error; }), "text"));
    form.append(actions);
    const dialog = showProviderEditor(section, providerDisplayName(provider), [form], createRightPaneElement);
    dialog.addEventListener("close", () => { input.value = ""; keyPage.abort(); }, { once: true });
    dialog.addEventListener("cancel", event => { if (ok.disabled) event.preventDefault(); });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (ok.disabled) return;
      const value = input.value;
      input.value = "";
      ok.disabled = cancel.disabled = true;
      try {
        await api(`/_runtime/models/providers/${provider.id}/credential`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ apiKey: value }) });
        dialog.close();
        await connected(provider.id);
        await refreshModelProviders();
      } catch (error) {
        if (dialog.open) {
          form.querySelector('[role="alert"]')?.remove();
          actions.before(fixedProviderError(error.message));
          ok.disabled = cancel.disabled = false;
          input.focus();
        } else await showAppMessage(error.message);
      }
    });
  };
  const renderConnected = () => {
    setRightPaneModifier(heading, "provider-code", false);
    name.textContent = providerDisplayName(provider);
    status.replaceChildren();
    const signOut = providerAction(ui("modelProviders.logout"), async () => {
      await api(`/_runtime/models/providers/${provider.id}/credential`, { method: "DELETE" });
      await onModelSelectionChanged({ disconnectedProvider: provider.id });
      await refreshModelProviders();
    }, "text");
    const modelPicker = flow ? null : fixedModels.build(provider, providerDisplayName(provider), targets);
    actions.replaceChildren(...(modelPicker ? [modelPicker] : []), providerActionColumn(signOut));
    if (provider.id === "openai-chatgpt") {
      identity.classList.add("mira-card__identity--flow");
      status.append(providerAction(ui("roleManager.refresh"), async () => {
        try { await api("/_runtime/models/providers/openai-chatgpt/refresh", {method:"POST"}); }
        finally { await Promise.all([onModelSelectionChanged({catalogueChanged:true}), refreshModelProviders()]); }
      }, "text"));
    }
    heading.replaceChildren(identity, actions);
    section.replaceChildren(heading);
  };
  if (provider.auth.configured) renderConnected();
  else if (["openai-chatgpt", "openai-codex"].includes(provider.id)) {
    status.replaceChildren();
    const login = (column, method) => run(async () => {
      await runChatGptLogin(status, actions, column, method, heading, provider.id, null, connected);
      if (flow && section.isConnected) section.replaceWith(renderFixedProvider(provider, null, flow));
    });
    const actionColumn = provider.id === "openai-chatgpt"
      ? providerActionColumn(providerAction(ui("modelProviders.login"), () => login(actionColumn, "browser"), "text"))
      : connectMenu(["browser","device_code"].map((key, index) => ({
      label:ui(index === 0 ? "modelProviders.browserLogin" : "modelProviders.deviceLogin"),
      run:(_trigger, column) => login(column, key)
    }))).column;
    actions.replaceChildren(actionColumn);
    heading.replaceChildren(identity, actions);
    section.replaceChildren(heading);
    if (activeLogin?.status === "running") void runChatGptLogin(status, actions, actionColumn, null, heading, provider.id, activeLogin);
  } else renderDisconnected();
  if (provider.notice) status.prepend(ui("modelProviders." + provider.notice) + " ");
  return section;
}
const connectMenu = (entries,label=ui("modelProviders.login")) => providerConnectMenu({label, entries, createRightPaneAction, providerActionColumn, positionRowMenu, showAppMessage});
const compatibleRows = createCompatibleRows({isActive,connectMenu,
  api, ui, content:modelsSettingsContent, showAppMessage, chooseLocal, requestLayout, createRightPaneElement, enrolRightPaneElement,
  providerAction, providerActionColumn, providerRow, scalarField, secretField, createHouseSelect, chooseHostedModel,
  providerConnected, refreshModelProviders, onModelSelectionChanged
});
let refreshGeneration = 0;
async function refreshModelProviders() {
  if (!isActive()) return;
  const generation = ++refreshGeneration;
  const status = createRightPaneElement("empty-state", { tag: "p", text: ui("common.loading") });
  if (!modelsSettingsContent.childElementCount) modelsSettingsContent.append(status);
  try {
    const [state, login, directLogin, catalogue, remembered, sampling] = await Promise.all([
      api("/_runtime/models/providers"),
      api("/_runtime/models/providers/openai-codex/login"),
      api("/_runtime/models/providers/openai-chatgpt/login"),
      api("/_runtime/models"),
      api("/_runtime/models/remembered"),
      api("/_runtime/models/providers/sampling").catch(error => error)
    ]);
    if (generation !== refreshGeneration || !isActive()) return;
    modelsSettingsContent.replaceChildren();
    globalThis.__miraMediaCapabilities.invalidate();
    for (const provider of state.fixed) modelsSettingsContent.append(renderFixedProvider(provider, provider.id === "openai-codex" ? login.operation : provider.id === "openai-chatgpt" ? directLogin.operation : null, undefined, catalogue.modelTargets?.items));
    const targets = catalogue.modelTargets?.items ?? [];
    if (sampling instanceof Error) modelsSettingsContent.append(buildStatus({tone:"error",tag:"p"}));
    if (sampling instanceof Error) modelsSettingsContent.lastElementChild.textContent = sampling.message;
    compatibleRows.render(state.compatible, remembered, targets.find(row => row.identity === currentModelIdentity())?.target,
      sampling, targets.find(item => item.target.provider === "local-runtime"));
    if (advanced.open) onCatalogueChanged();
    return remembered;
  } catch (error) {
    if (generation !== refreshGeneration || !isActive()) return;
    modelsSettingsContent.replaceChildren(status);
    status.textContent = error.message;
  }
}
  const refreshButton = providerAction(ui("roleManager.refresh"), refreshModelProviders);
  modelsSettingsLayout.footer.append(refreshButton);
  return Object.freeze({
    shell: modelsSettingsShell, advanced, refreshButton,
    reconnect: createProviderReconnect({api, ui, createHouseSelect, createRightPaneElement, providerRow, providerAction, renderFixedProvider, compatibleRows}),
    refresh: refreshModelProviders,
    chooseHostedModel,
    syncModels(target) { fixedModels.sync(); compatibleRows.syncPreferred(target); },
    fixedProviderMenuLabels
  });
}
