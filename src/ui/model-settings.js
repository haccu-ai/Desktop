import { markSavedSettings } from "./control-menu-button.js";
import { buildButton, styleActionButton } from "./control-button.js";
import { buildDialogActions, buildHeading, buildMenuButton, buildStatus, buildTextField, updateStatus } from "./style-central.js";
import { showProviderEditor } from "./dialogs.js";

const LOCAL_RUNTIME = "local-runtime";
const ENDPOINT = "/_runtime/models/providers/sampling";

const groups = Object.freeze([
  { title: "sampling.groupSampling", fields: [
    { key: "temperature", label: "sampling.temperature", min: 0, max: 2 },
    { key: "top_k", label: "sampling.topK", min: 0, max: 200, integer: true, local: true },
    { key: "top_p", label: "sampling.topP", min: 0, max: 1 },
    { key: "min_p", label: "sampling.minP", min: 0, max: 1, local: true }
  ] },
  { title: "sampling.groupRepetition", fields: [
    { key: "repeat_penalty", label: "sampling.repeatPenalty", min: 0, max: 2, local: true },
    { key: "repeat_last_n", label: "sampling.repeatWindow", min: -1, max: 65536, integer: true, local: true },
    { key: "frequency_penalty", label: "sampling.frequencyPenalty", min: -2, max: 2 },
    { key: "presence_penalty", label: "sampling.presencePenalty", min: -2, max: 2 }
  ] }
]);

// llama.cpp reports float32 defaults as doubles (0.8000000119); show the shortest value that is the same float32.
function readableDefault(value) {
  for (let digits = 1; digits <= 9; digits++) {
    const short = Number(value.toPrecision(digits));
    if (Math.fround(short) === Math.fround(value)) return String(short);
  }
  return String(value);
}

export function modelSettingsGear({ api, ui, host, createRightPaneElement, provider, model, name, profiles, showAppMessage, alias }) {
  const gear = buildMenuButton({ surface: "editor", label: ui("sampling.changeDefaults") });
  gear.classList.add("mira-model-gear", "mira-tooltip--below");
  gear.setAttribute("aria-haspopup", "dialog");
  gear.removeAttribute("aria-expanded");
  gear.dataset.localUiSettingsTooltip = "true";

  if (!Array.isArray(profiles)) {
    gear.disabled = true;
    gear.dataset.localUiFloatingItem = profiles?.message || ui("sampling.title");
    return gear;
  }
  const matches = entry => entry.provider === provider && entry.model === model;
  const savedValues = () => profiles.find(matches)?.values ?? {};
  const hasValues = values => Object.keys(values ?? {}).length > 0;

  function sync() {
    const saved = hasValues(savedValues());
    const tip = ui(saved ? "sampling.updateSaved" : "sampling.changeDefaults");
    markSavedSettings(gear, saved);
    gear.dataset.localUiFloatingItem = tip;
    gear.setAttribute("aria-label", ui("sampling.gearLabel", { tip, name }));
  }

  function store(result) {
    const at = profiles.findIndex(matches);
    if (!hasValues(result.values)) {
      if (at >= 0) profiles.splice(at, 1);
    } else if (at >= 0) profiles[at] = result;
    else profiles.push(result);
    sync();
  }

  function open() {
    const stored = savedValues();
    const local = provider === LOCAL_RUNTIME;
    const form = document.createElement("div");
    form.className = "mira-stack mira-stack--editor";
    form.append(createRightPaneElement("meta", { tag: "p", text: name }));

    const inputs = [];
    for (const group of groups) {
      const heading = buildHeading("subsection");
      heading.textContent = ui(group.title);
      form.append(heading);
      for (const field of group.fields) {
        if (field.local && !local) continue;
        const row = createRightPaneElement("line-item", { tag: "label", className: "mira-card--line local-ui-settings-line-item" });
        const caption = document.createElement("span");
        caption.textContent = ui(field.label);
        const input = buildTextField({ variant: "decimal", type: "number", placeholder: ui("sampling.default") });
        input.min = String(field.min);
        input.max = String(field.max);
        input.step = field.integer ? "1" : "any";
        if (typeof stored[field.key] === "number") input.value = String(stored[field.key]);
        row.append(caption, input);
        form.append(row);
        inputs.push({ field, input });
      }
    }

    const status = buildStatus({ collapse: true });
    const { row: actions, cancel, confirm: submit } = buildDialogActions(ui("common.cancel"), ui("common.save"));
    actions.classList.add("mira-dialog-actions--spread");
    const reset = styleActionButton(buildButton(ui("sampling.reset")), "text");
    const pair = document.createElement("div");
    pair.className = "mira-dialog__optional-actions";
    pair.append(cancel,submit);
    actions.append(reset,pair);

    let busy = false;
    const setBusy = value => {
      busy = value;
      for (const control of [...inputs.map(item => item.input), reset, cancel, submit]) control.disabled = value;
    };
    const dialog = showProviderEditor(host, ui("sampling.title"), [form, status, actions], createRightPaneElement);
    dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
    // The GPU chooser has its own confirmation. Never switch the active model
    // or discard unsaved sampling edits while changing a future load.
    if (local) api("/_runtime/gpu/startup", {headers:{"x-mira-gpu-settings":"1"}}).then(state => {
      if (!dialog.isConnected || !(state.deviceCount > 1)) return;
      const cards = styleActionButton(buildButton(ui("startup.chooseGraphicsCards")), "text");
      cards.addEventListener("click", async () => {
        if (busy) return;
        setBusy(true);
        try {
          await api("/_runtime/models/browse", {method:"POST",
            headers:{"x-mira-remembered-model":model, "x-mira-gpu-settings":"1"}});
        } catch (error) {
          updateStatus(status, error.message, true);
        } finally { setBusy(false); }
      });
      form.before(cards);
    }, () => {});
    if (!local || alias) {
      const defaults = local
        ? api("/props?model=" + encodeURIComponent(alias) + "&autoload=false")
          .then(props => props?.model_alias === alias ? props.default_generation_settings?.params : null)
        : api("/_runtime/models/providers/" + encodeURIComponent(provider) + "/sampling-defaults",
          {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({model})});
      defaults.then(params => {
        if (!dialog.open || !params || typeof params !== "object") return;
        for (const { field, input } of inputs) {
          const value = params[field.key];
          if (typeof value === "number" && Number.isFinite(value) && value >= field.min && value <= field.max &&
              (!field.integer || Number.isInteger(value))) input.placeholder = readableDefault(value);
        }
      }, () => {});
    }
    cancel.addEventListener("click", () => dialog.close());
    reset.addEventListener("click", () => {
      for (const { input } of inputs) input.value = "";
      updateStatus(status, "");
      inputs[0]?.input.focus();
    });
    submit.addEventListener("click", async () => {
      if (busy) return;
      const values = {};
      for (const { field, input } of inputs) {
        if (!input.checkValidity()) {
          updateStatus(status, ui(field.integer ? "sampling.invalidInteger" : "sampling.invalidNumber", { label: ui(field.label), min: field.min, max: field.max }), true);
          input.focus();
          return;
        }
        if (input.value !== "") values[field.key] = Number(input.value);
      }
      updateStatus(status, "");
      setBusy(true);
      try {
        store(await api(ENDPOINT, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider, model, values }) }));
        setBusy(false);
        dialog.close();
      } catch (error) {
        setBusy(false);
        await showAppMessage(error.message);
      }
    });
  }

  gear.addEventListener("click", open);
  sync();
  return gear;
}
