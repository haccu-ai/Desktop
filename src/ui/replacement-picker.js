import { endpointModels, admitModel, byModelName } from "./endpoint-models.js";
import { buildDropdown } from "./style-central.js";
import { modelChoices } from "./conference-models.js";

// Discovery is read-only. Admit a newly discovered model only after OK;
// the caller owns applying its identity to the failed conversation or speaker.
export function replacementPicker({api, selector, createHouseSelect, ok, failure, report, source}) {
  let generation = 0, selection = null;
  const picker = buildDropdown(createHouseSelect,{label:source?.label || "Choose another model",variant:"bounded"});
  picker.control.dataset.localUiTooltip = source?.label || "Choose another model for " + (failure.speaker || "this conversation");
  let groups = [], profiles = [], rows = [];
  const ready = () => modelChoices().filter(row => row.identity !== failure.target);
  function fill(caption, options) {
    const first = new Option(caption,"");
    first.disabled = true;
    picker.select.replaceChildren(first,...options.map(([name,value]) => new Option(name,value)));
    picker.select.selectedIndex = 0;
    picker.sync();
    picker.position();
    if (picker.menu.matches(":popover-open")) picker.menu.querySelector("button:not(:disabled)")?.focus();
  }
  const root = () => fill("Choose another model",groups);
  const endpoints = () => fill("OpenAI compatible",[["‹ Back","root"],...profiles.map(p => [p.name,"provider:"+p.id])]);
  async function list(provider, ticket) {
    const compatible = profiles.some(p => p.id === provider);
    const back = source ? [] : [["‹ Back",compatible && profiles.length > 1 ? "compatible" : "root"]];
    fill("Finding models…",back);
    const admitted = ready().filter(row => row.provider === provider);
    const options = admitted.map(row => ({name:row.name,identity:row.identity,model:row.model,provider}));
    if (compatible) {
      try {
        const found = await endpointModels(api,provider);
        const known = new Set(options.map(row => row.model));
        const failed = modelChoices().find(row => row.identity === failure.target);
        for (const row of found) {
          if (!known.has(row.id) && !(failed?.provider === provider && failed.model === row.id))
            options.push({name:row.id,model:row.id,provider});
        }
      } catch (error) { if (generation === ticket) report(error.message); }
    }
    if (generation !== ticket || !picker.control.isConnected) return;
    rows = options.sort(byModelName);
    fill("Select model",[...back,...rows.map((row,index) => [row.name,String(index)])]);
    if (!rows.length) report("This connection has no other available models.");
  }
  picker.navigate = value => {
    if (value === "browse-local" || /^[0-9]+$/.test(value)) return false;
    selection = null; ok.disabled = true; report("");
    const ticket = ++generation;
    if (value === "root") root();
    else if (value === "compatible" && profiles.length > 1) endpoints();
    else void list(value === "compatible" ? profiles[0].id : value.slice("provider:".length),ticket);
    return true;
  };
  picker.select.onchange = () => { selection = picker.select.value === "browse-local" ? {browse:true} : rows[Number(picker.select.value)]; ok.disabled = !selection; };
  if (source) {
    profiles = source.compatible ? [source] : [];
    fill("Select model",[]);
    picker.menu.addEventListener("toggle", () => {
      if (picker.menu.matches(":popover-open") && !rows.length) void list(source.id, ++generation);
    });
  }
  async function load() {
    await selector.refreshTargets();
    const state = await api("/_runtime/models/providers");
    profiles = state.compatible.filter(p => p.available && (p.authMode === "none" || p.auth.configured));
    const sources = new Map(ready().filter(row => !row.provider.startsWith("mira-compatible-")).map(row =>
      [row.provider,row.provider === "local-runtime" ? "Local models" : row.connection]));
    groups = Array.from(sources,([id,label]) => [label,"provider:"+id]);
    if (profiles.length) groups.push(["OpenAI compatible","compatible"]);
    if (!sources.has("local-runtime")) groups.push(["Choose local model…","browse-local"]);
    root();
  }
  return {control:picker.control, load, setBusy(busy) { picker.select.disabled = busy; picker.sync(); }, async resolve() {
    const chosen = selection;
    if (!chosen) throw new Error("Choose a replacement model.");
    // The failed local target is not an alternative. Keep the file picker
    // available even when there is no other admitted local model.
    if (chosen.browse) return (await selector.choosePersonaLocal())?.identity ?? null;
    if (!chosen.identity) await admitModel(api,chosen.provider,chosen.model);
    await selector.refreshTargets();
    const target = ready().find(row => row.provider === chosen.provider && row.model === chosen.model);
    if (!target) throw new Error("That model is no longer available.");
    return target.identity;
  }};
}
