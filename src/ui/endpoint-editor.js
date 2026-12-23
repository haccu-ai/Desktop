import { buildStatus } from "./control-status.js";
import { endpointModels, admitModel } from "./endpoint-models.js";
import { buildDialogActions, buildDropdown, buildFieldLabel } from "./style-central.js";
import { showProviderEditor } from "./dialogs.js";

export function openEndpointEditor({ profile, draft, selectedModel, api, host, ui, createRightPaneElement, scalarField, secretField,
  createHouseSelect, providerAction, chooseHostedModel, refreshModelProviders, removeEndpoint }) {
  const form = document.createElement("div");
  form.className = "mira-form--fields";
  const name = scalarField(ui("modelProviders.providerDisplayName"));
  const url = scalarField("https://…/v1", "url");
  const { control: secret, input: key } = secretField(ui("modelProviders.apiKey"));
  key.autocomplete = "off";
  const picker = label => buildDropdown(createHouseSelect, {label}).select;
  const auth = picker(ui("modelProviders.authentication")), model = picker("Model"), context = picker("Context size");
  auth.append(new Option(ui("modelProviders.apiKeyAuthentication"), "api-key"), new Option(ui("modelProviders.noAuthentication"), "none"));
  const seed = profile ?? draft;
  name.value = seed?.name || "";
  url.value = seed?.baseUrl || "";
  auth.value = seed?.authMode || "api-key";
  const field = (control, label, tip, visible = control) => {
    const row = document.createElement("div");
    control.id = "endpoint-" + crypto.randomUUID();
    const caption = buildFieldLabel(label, control);
    control.setAttribute("aria-label", label);
    row.append(caption, control.localUiHouseSelectAdapter?.control || visible);
    form.append(row);
    row.dataset.localUiTooltip = tip;
    return row;
  };
  field(name, ui("modelProviders.providerDisplayName"), "The name shown for this connection in HACCU Desktop.");
  field(url, ui("modelProviders.providerUrl"), "The OpenAI compatible base address supplied by your provider.");
  field(auth, ui("modelProviders.authentication"), "Choose whether the provider requires an API key.");
  const keyRow = field(key, ui("modelProviders.apiKey"), "Enter the provider’s API key. Leave blank to keep a saved key for this address.", secret);
  const modelRow = field(model, "Model", "Choose a model returned by this endpoint.");
  const contextRow = field(context, "Context size", "How much of the conversation to include, measured in tokens.");
  const status = buildStatus({tag:"span", collapse:true});
  const {row: actions, cancel, confirm: submit} = buildDialogActions(ui("common.cancel"), ui("common.save"), {surface:"message"});
  cancel.addEventListener("click", () => dialog.close());
  submit.addEventListener("click", run);
  cancel.dataset.localUiTooltip = "Return to Models.";
  let choices = [], busy = false, submittedAddress, stored = false;
  const keyHint = key.placeholder, reveal = secret.querySelector("button");
  function savedKey() {
    return profile?.auth.configured && profile.authMode === auth.value && profile.baseUrl === address();
  }
  if (profile && removeEndpoint) {
    const remove = providerAction(ui("common.remove"), async () => {
      if (busy) return;
      try { await removeEndpoint(profile.id); dialog.close(); }
      catch (error) { status.textContent = error.message; }
    });
    remove.dataset.localUiTooltip = "Remove this saved connection.";
    actions.prepend(remove);
  }
  form.append(status);
  const dialog = showProviderEditor(host, seed?.name || ui("modelProviders.compatible"), [form, actions], createRightPaneElement, refreshModelProviders);
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  function sync() {
    keyRow.hidden = auth.value !== "api-key";
    key.placeholder = savedKey() ? "••••••••" : keyHint;
    reveal.disabled = busy || !key.value;
    modelRow.hidden = contextRow.hidden = !choices.length;
    submit.textContent = choices.length ? ui("common.ok") : ui("common.save");
    submit.dataset.localUiTooltip = choices.length ? "Use this model in chat." : "Save the connection and retrieve its list of models.";
    for (const control of [name, url, auth, key, model, context, cancel, submit]) control.disabled = busy;
    submit.disabled = busy || !name.value.trim() || !url.value.trim() || !url.validity.valid ||
      (auth.value === "api-key" && !key.value.trim() && !savedKey());
    for (const control of [auth, model, context]) control.localUiHouseSelectAdapter.sync();
  }
  function address() { return url.value.trim().replace(/\/+$/, ""); }
  function reset() { choices = []; status.textContent = ""; sync(); }
  function autoLabel(choice) {
    return ui("model.autoContext") + (choice?.autoContext ? " (" + choice.autoContext + ")" : "");
  }
  function contexts() {
    const choice = choices.find(row => row.id === model.value);
    if (choice && !choice.autoContext) {
      request(profile.id + "/choices", "POST", {model:choice.id}).then(([found]) => {
        if (!dialog.open || !found?.autoContext || found.id !== choice.id || !choices.includes(choice)) return;
        Object.assign(choice,found);
        if (model.value !== choice.id) return;
        context.options[0].text = autoLabel(choice);
        context.localUiHouseSelectAdapter.sync();
      }).catch(() => {}); // Optional hint only; admission still rechecks the selected model.
    }
    const ceiling = choice?.contextWindow || 0;
    const prior = profile?.models.find(row => row.id === model.value)?.contextWindow;
    const sizes = [...new Set([16384, 65536, 131072, prior, ceiling].filter(v => v > 0 && (!ceiling || v <= ceiling)))].sort((a,b) => a-b);
    context.replaceChildren(new Option(autoLabel(choice), "auto"), ...sizes.map(n => new Option(n % 1024 ? n.toLocaleString() : n / 1024 + "K", String(n))));
    context.value = "auto";
    context.localUiHouseSelectAdapter.sync();
  }
  for (const input of [name, url]) input.addEventListener("input", reset);
  // A retry may reuse the submitted key, but a different destination must not.
  function forgetKey() {
    if (key.type === "text") { reveal.disabled = false; reveal.click(); }
    key.value = ""; submittedAddress = undefined; stored = false;
  }
  key.addEventListener("input", () => {
    stored = false;
    submittedAddress = key.value.trim() ? address() : undefined;
    reset();
  });
  url.addEventListener("change", () => {
    if (submittedAddress && submittedAddress !== address()) { forgetKey(); reset(); }
  });
  auth.addEventListener("change", () => { forgetKey(); reset(); });
  dialog.addEventListener("close", forgetKey, {once:true});
  model.addEventListener("change", contexts);
  const request = (path, method, body) => api("/_runtime/models/providers/" + path,
    { method, ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  async function run() {
    if (busy || submit.disabled) return;
    if (submittedAddress && submittedAddress !== address()) { forgetKey(); reset(); return; }
    if (key.value.trim()) submittedAddress = address();
    busy = true; sync();
    try {
      if (choices.length) {
        await admitModel(api, profile.id, model.value, context.value === "auto" ? "auto" : Number(context.value));
        await chooseHostedModel(profile.id, model.value);
        dialog.close();
        return;
      }
      status.textContent = "Finding models…";
      const fields = { name: name.value.trim(), baseUrl: address(), authMode: auth.value };
      if (!profile) profile = await request("compatible", "POST", fields);
      else if (Object.keys(fields).some(k => fields[k] !== profile[k])) profile = await request("compatible/" + profile.id, "PUT", fields);
      if (auth.value === "api-key" && key.value.trim() && !stored) {
        profile = await request(profile.id + "/credential", "PUT", { apiKey: key.value.trim() });
        stored = true;
      }
      choices = await endpointModels(api, profile.id);
      status.textContent = choices.length ? "" : "This endpoint returned no models. Check the address and account access, then try again.";
      model.replaceChildren(...choices.map(row => new Option(row.id, row.id)));
      if (choices.some(row => row.id === selectedModel)) model.value = selectedModel;
      if (choices.length) contexts();
    } catch (error) {
      choices = [];
      status.textContent = error.code === "PROVIDER_OPERATION_FAILED"
        ? "Could not connect to the provider. Check the credential, the endpoint address, and your account's model access, then try again."
        : error.message;
    } finally { busy = false; sync(); }
  }
  sync();
  if (profile && !submit.disabled) void run();
}
