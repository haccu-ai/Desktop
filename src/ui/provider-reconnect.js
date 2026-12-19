import { cardActionColumn } from "./control-card.js";
import { buildDialogActions } from "./control-button.js";
import { setDialogSize } from "./control-dialog.js";
import { buildStatus } from "./control-status.js";
import { showProviderEditor } from "./dialogs.js";
import { modelChoices } from "./conference-models.js";
import { replacementPicker } from "./replacement-picker.js";

// Share the settings credentials flow. Only the persona owner may apply a
// chosen identity; never route a click through the main model selector.
export function createProviderReconnect({api, ui, createHouseSelect, createRightPaneElement,
  providerAction, providerRow, renderFixedProvider, compatibleRows}) {
  return async function reconnect({original, selector, current}) {
    const expected = selector.bindingInfo(original);
    const controls = document.createElement("div");
    controls.className = "mira-stack";
    const error = buildStatus({tone:"error",collapse:true});
    const report = message => { error.textContent = message; };
    const {row:actions, cancel} = buildDialogActions(ui("common.cancel"), undefined, {surface:"message"});
    const local = providerAction(ui("modelProviders.chooseLocal"), () => run(async () => {
      const chosen = await selector.choosePersonaLocal();
      if (chosen) finish(chosen);
    }));
    actions.append(local);
    cancel.onclick = () => finish(false);
    let result = false;
    function finish(value) {
      result = value;
      dialog.close();
    }
    async function run(task) {
      if (cancel.disabled || !dialog.open || !current()) return;
      local.disabled = cancel.disabled = true;
      report("");
      try { await task(); }
      catch (reason) { report(reason.message); }
      finally { local.disabled = cancel.disabled = false; }
    }
    const providers = await api("/_runtime/models/providers");
    if (!current()) return false;
    const dialog = showProviderEditor(document.body, ui("modelProviders.settings"), [controls,error,actions], createRightPaneElement);
    setDialogSize(dialog, "setup");
    const done = new Promise(resolve => dialog.addEventListener("close", () => resolve(result), {once:true}));
    dialog.addEventListener("cancel", event => { if (cancel.disabled) event.preventDefault(); });
    const connected = async id => {
      try {
        await selector.refreshTargets();
        if (!dialog.open || !current()) return finish(false);
        if (id === expected.provider && modelChoices().some(row => row.identity === original)) return finish(true);
        const state = await api("/_runtime/models/providers");
        if (dialog.open && current()) draw(state);
      } catch (reason) { report(reason.message); }
    };
    function readyRow(id, label, compatible) {
      const row = providerRow(label);
      const ok = providerAction(ui("common.ok"), () => run(async () => {
        picker.setBusy(true);
        try { finish({identity:await picker.resolve()}); }
        finally { picker.setBusy(false); }
      }), "text");
      ok.disabled = true;
      const picker = replacementPicker({api,selector,createHouseSelect,ok,report,failure:{},source:{id,label,compatible}});
      row.actions.append(picker.control,cardActionColumn(ok));
      return row.heading;
    }
    function endpoint(profile, profiles) {
      const label = profile ? selector.bindingInfoForProvider(profile.id, profiles) : ui("modelProviders.compatible");
      if (profile?.available && (profile.authMode === "none" || profile.auth.configured))
        return readyRow(profile.id,label,true);
      const row = providerRow(label);
      const button = providerAction(ui(profile ? "modelProviders.login" : "modelProviders.addProvider"), () => run(async () => {
        const model = profile?.id === expected.provider ? expected.model : null;
        const choice = await compatibleRows.connectPersona(profile,model,controls);
        if (choice) finish(choice);
      }), "text");
      row.actions.append(cardActionColumn(button));
      return row.heading;
    }
    function draw(state) {
      controls.replaceChildren();
      for (const provider of state.fixed) {
        if (!provider.auth.configured) controls.append(renderFixedProvider(provider,null,{run,connected}));
        if (provider.auth.configured || modelChoices().some(row => row.provider === provider.id))
          controls.append(readyRow(provider.id,selector.bindingInfoForProvider(provider.id),false));
      }
      for (const profile of state.compatible) controls.append(endpoint(profile,state.compatible));
      controls.append(endpoint(null));
      for (const choice of modelChoices().filter(row => row.provider === "local-runtime")) {
        const row = providerRow(choice.name);
        row.status.textContent = ui("modelProviders.connected");
        const connect = providerAction(ui("common.ok"), () => run(async () => finish({identity:choice.identity})), "text");
        row.actions.append(cardActionColumn(connect));
        controls.append(row.heading);
      }
    }
    try { draw(providers); }
    catch (reason) { dialog.close(); throw reason; }
    return done;
  };
}
