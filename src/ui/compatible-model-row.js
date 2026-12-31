import { markSettingsTooltip } from "./control-tooltip.js";
import { endpointModels, admitModel, byModelName } from "./endpoint-models.js";

const usable = model => model.contextWindow > 0 && model.maxTokens > 0;

export function createConnectedEndpointRow({ api, ui, buildPicker, providerRow, providerAction, providerActionColumn,
  chooseHostedModel, refreshModelProviders, showAppMessage, editEndpoint, disconnect, mountGear },
  { profile, label, preferred }) {
  const models = profile.models.filter(usable).sort(byModelName);
  const admitted = new Set();
  const picker = buildPicker({ label: label + " model", options: [
    ...models.map(model => [model.name || model.id, model.id]),
    [ui("common.edit") + "…", ""]
  ] });
  const { select } = picker;
  markSettingsTooltip(picker.trigger, ui("modelProviders.switchHint"));
  let selectedId = models.find(model => preferred?.provider === profile.id && model.id === preferred.model)?.id ?? models[0]?.id ?? "";
  let discovered, loading, gear = null, gearId = "";
  const known = id => admitted.has(id) || models.some(model => model.id === id);
  const nameOf = id => discovered?.get(id)?.name || models.find(model => model.id === id)?.name || id;

  function showSelection() {
    select.value = selectedId;
    picker.sync();
  }
  function placeGear() {
    if (gearId === selectedId) return;
    gearId = selectedId;
    const next = selectedId ? mountGear(profile.id, selectedId, nameOf(selectedId)) : null;
    if (gear && next) gear.replaceWith(next);
    else if (gear) gear.remove();
    else if (next) picker.control.after(next);
    gear = next;
  }
  function setBusy(busy) {
    select.disabled = busy;
    if (gear) gear.inert = busy;
    picker.sync();
  }

  picker.menu.addEventListener("toggle", async () => {
    if (!picker.menu.matches(":popover-open") || loading || discovered) return;
    loading = true;
    try {
      const found = await endpointModels(api, profile.id);
      if (!picker.control.isConnected || select.disabled) return;
      discovered = new Map(found.map(row => [row.id, row]));
      const combined = new Map(discovered);
      for (const model of models) combined.set(model.id, model);
      const edit = select.lastElementChild;
      select.replaceChildren(...Array.from(combined.values()).sort(byModelName).map(row => new Option(row.name || row.id, row.id)), edit);
      showSelection();
      picker.position();
    } catch (error) { if (picker.menu.matches(":popover-open")) showAppMessage(error.message); }
    finally { loading = false; }
  });

  select.addEventListener("change", async () => {
    const id = select.value;
    if (!id) { showSelection(); editEndpoint(profile); return; }
    const pending = new Option(ui("modelProviders.connecting"), "", true, true);
    pending.disabled = true;
    select.prepend(pending);
    pending.selected = true;
    setBusy(true);
    try {
      if (!known(id)) { await admitModel(api, profile.id, id); admitted.add(id); }
      await chooseHostedModel(profile.id, id);
      selectedId = id;
    } catch (error) { await refreshModelProviders(); showAppMessage(error.message); }
    finally {
      pending.remove();
      showSelection();
      placeGear();
      setBusy(false);
    }
  });

  const { heading, actions } = providerRow(label, { nested: true });
  heading.classList.add("local-ui-provider-child");
  actions.append(picker.control, providerActionColumn(providerAction(ui("modelProviders.logout"), disconnect, "text")));
  showSelection();
  placeGear();

  return {
    heading,
    sync(target) {
      if (select.disabled || target?.provider !== profile.id || target.model === selectedId || !known(target.model)) return;
      selectedId = target.model;
      showSelection();
      placeGear();
    }
  };
}
