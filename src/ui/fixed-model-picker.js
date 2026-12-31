import { markSettingsTooltip } from "./control-tooltip.js";
import { byModelName } from "./endpoint-models.js";

// Main conversational model choice for the four fixed providers. Models come
// from the target catalogue; the choice goes through the caller's existing
// selection path, and the main model is read back through currentIdentity.
export function createFixedModelPicker({ ui, buildDropdown, createHouseSelect, currentIdentity, choose, fail }) {
  const mounted = new Set();
  let refocus = null;

  function show(entry) {
    const { select, trigger } = entry.picker;
    const main = entry.models.find(model => model.identity === currentIdentity());
    select.value = (main ?? entry.models[0]).id;
    if (main) trigger.setAttribute("aria-current", "true");
    else trigger.removeAttribute("aria-current");
    entry.picker.sync();
  }

  function build(provider, name, targets) {
    const models = targets.filter(row => row.target?.provider === provider.id)
      .map(row => ({ id: row.target.model, name: row.metadata?.name || row.target.model, identity: row.identity }))
      .sort(byModelName);
    if (!models.length) return null;
    const picker = buildDropdown(createHouseSelect, {
      label: `${name} ${ui("model.generic")}`,
      options: models.map(model => [model.name, model.id])
    });
    picker.control.dataset.localUiFixedModel = provider.id;
    markSettingsTooltip(picker.trigger, ui("modelProviders.switchHint"));
    const entry = { picker, models };
    for (const previous of mounted) if (!previous.picker.control.isConnected) mounted.delete(previous);
    mounted.add(entry);
    show(entry);
    picker.select.addEventListener("change", async () => {
      const id = picker.select.value;
      if (!id) return;
      picker.select.disabled = true;
      picker.sync();
      refocus = provider.id;
      try { await choose(provider.id, id); }
      catch (error) { await fail(error); }
      finally {
        refocus = null;
        picker.select.disabled = false;
        show(entry);
      }
    });
    if (refocus === provider.id) {
      refocus = null;
      queueMicrotask(() => { if (picker.control.isConnected) picker.trigger.focus(); });
    }
    return picker.control;
  }

  function sync() {
    for (const entry of mounted) {
      if (!entry.picker.control.isConnected) mounted.delete(entry);
      else if (!entry.picker.select.disabled) show(entry);
    }
  }

  return Object.freeze({ build, sync });
}
