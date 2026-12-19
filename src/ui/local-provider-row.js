import { buildCardGroup, buildDropdown } from "./style-central.js";
import { modelSettingsGear } from "./model-settings.js";

// Registration and editing never load a model. Connect or a live switch uses
// the existing fit/confirmation flow. Don't advertise a switch before commit.
export function localProviderGroup({localChoices, api, ui, providerRow, providerAction, providerActionColumn, connectMenu,
  createHouseSelect, createRightPaneElement, host, chooseLocal, refresh, onModelSelectionChanged, showAppMessage},
  remembered, active, profiles) {
  const group = buildCardGroup();
  const parent = providerRow(ui("modelProviders.local"));
  parent.heading.classList.add("local-ui-provider-group");
  function hint(control, key) {
    control.classList.add("mira-tooltip--below");
    control.dataset.localUiSettingsTooltip = "true";
    control.dataset.localUiFloatingItem = ui(key);
  }
  hint(parent.name,"modelProviders.localHint");
  const register = path => async () => {
    const result = await api("/_runtime/models/" + path, {method:"POST"});
    if (result.cancelled) return;
    if (result.id) localChoices.editor = result.id;
    await refresh();
  };
  const add = connectMenu([
    {label:ui("modelProviders.chooseFile"), run:register("register")},
    {label:ui("modelProviders.library"), run:register("library")}
  ], ui("modelProviders.addNew")).column;
  group.append(parent.heading);
  const connected = active && (remembered.find(item => item.identity === active.identity || item.id === active.metadata.rememberedId)
    ?? {id:active.metadata.rememberedId, name:active.metadata.name});
  if (connected && !remembered.includes(connected)) remembered = [connected, ...remembered];
  parent.actions.append(add);
  if (!remembered.length) return group;
  const find = id => remembered.find(row => row.id === id);
  const pickerFor = (label, initial) => {
    const picker = buildDropdown(createHouseSelect, {label, options:remembered.map(item => [item.name,item.id])});
    picker.select.value = initial.id;
    picker.sync();
    return picker;
  };
  const selected = picker => find(picker.select.value);
  const editor = pickerFor(ui("model.firstRunLocal"), find(localChoices.editor) || connected || remembered[0]);
  hint(editor.trigger,"modelProviders.configureHint");
  localChoices.editor = editor.select.value;
  function gear() {
    const item = selected(editor);
    const alias = active?.target?.model;
    const confirmed = typeof alias === "string" && alias !== "" && item.id === active.metadata?.rememberedId && alias === active.metadata?.id;
    return modelSettingsGear({api,ui,host,createRightPaneElement,provider:"local-runtime",
      model:item.id,name:item.name,profiles,showAppMessage,alias:confirmed ? alias : undefined});
  }
  let cog = gear();
  parent.actions.prepend(editor.control, cog);
  editor.select.addEventListener("change", () => {
    localChoices.editor = editor.select.value;
    const next = gear();
    cog.replaceWith(next);
    cog = next;
  });

  const label = ui(connected ? "modelProviders.loadedChoice" : "modelProviders.loadChoice");
  const row = providerRow(label, {nested:true});
  row.heading.classList.add("local-ui-provider-child");
  const picker = pickerFor(label, connected || find(localChoices.load) || remembered[0]);
  localChoices.load = picker.select.value;
  if (connected) {
    hint(picker.trigger,"modelProviders.switchHint");
    picker.select.selectedOptions[0].dataset.connectionState = "connected";
    picker.sync();
  }
  async function run(work) {
    picker.select.disabled = action.disabled = true;
    picker.sync();
    try { await work(); }
    finally {
      picker.select.disabled = action.disabled = false;
      picker.sync();
    }
  }
  const action = providerAction(ui(connected ? "modelProviders.logout" : "modelProviders.login"), () => run(async () => {
    if (!connected) return chooseLocal(action,localChoices.load);
    try {
      await api("/_runtime/models/local", {method:"DELETE", headers:{"x-mira-model-identity":active.identity}});
      await onModelSelectionChanged({catalogueChanged:true});
    } finally { await refresh(); }
  }), "text");
  picker.select.addEventListener("change", async () => {
    const id = picker.select.value;
    if (!connected) { localChoices.load = id; return; }
    // Keep the committed value visible through planning, cancellation and failure.
    picker.select.value = connected.id;
    picker.sync();
    if (id === connected.id) return;
    try { await run(() => chooseLocal(action,id)); }
    catch (error) { await showAppMessage(error.message); }
  });
  row.actions.append(picker.control, providerActionColumn(action));
  group.append(row.heading);
  return group;
}
