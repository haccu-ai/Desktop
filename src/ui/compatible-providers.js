import { watchLocalGroup } from "./local-provider-row.js";
import { buildCardGroup, buildDropdown } from "./style-central.js";
import { openEndpointEditor } from "./endpoint-editor.js";
import { arrangeEndpoints } from "./compatible-presets.js";
import { createConnectedEndpointRow } from "./compatible-model-row.js";
import { modelSettingsGear } from "./model-settings.js";

export function createCompatibleRows({
  isActive, connectMenu, api, ui, content, showAppMessage, chooseLocal, requestLayout, createRightPaneElement, enrolRightPaneElement,
  providerAction, providerActionColumn, providerRow, scalarField, secretField, createHouseSelect, chooseHostedModel,
  providerConnected, refreshModelProviders, onModelSelectionChanged
}) {
  const localChoices = {};
  let preferredTarget, endpointRows = [];
  const editEndpoint = (profile, draft) => openEndpointEditor({ profile, draft, selectedModel:profile?.id === preferredTarget?.provider ? preferredTarget?.model : null, api, host: content.parentElement, ui,
    createRightPaneElement, scalarField, secretField, createHouseSelect, providerAction, chooseHostedModel, refreshModelProviders,
    async removeEndpoint(id) {
      await api(`/_runtime/models/providers/compatible/${id}`, {method:"DELETE"});
      await onModelSelectionChanged({disconnectedProvider:id});
    } });
  let busy = false;
  const triggers = new Set();
  async function run(action) {
    if (busy) return;
    busy = true;
    for (const trigger of triggers) trigger.disabled = true;
    try { await action(); }
    finally {
      busy = false;
      for (const trigger of triggers) trigger.disabled = false;
    }
  }
  function providerGroup(label, addNew) {
    const group = providerRow(label);
    group.heading.classList.add("local-ui-provider-group");
    const add = providerAction(ui("modelProviders.addNew"), () => run(addNew), "text");
    triggers.add(add);
    group.actions.append(providerActionColumn(add));
    const container = buildCardGroup();
    container.append(group.heading);
    content.append(container);
    return container;
  }
  function disconnectedRow(label, connect) {
    const { heading, actions } = providerRow(label, {nested:true});
    heading.classList.add("local-ui-provider-child");
    const button = providerAction(ui("modelProviders.login"), () => run(connect), "text");
    triggers.add(button);
    actions.append(providerActionColumn(button));
    return heading;
  }
  function connection(id, connected) {
    return api(`/_runtime/models/providers/compatible/${id}/connection`, { method: "PUT",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ connected }) });
  }
  async function reconnect(id) {
    const profile = await connection(id, true);
    if ((profile.authMode === "api-key" && !profile.auth.configured) ||
        !profile.models.some(model => model.contextWindow > 0 && model.maxTokens > 0)) return editEndpoint(profile);
    await providerConnected(id);
    await refreshModelProviders();
  }
  function render(profiles, remembered, preferred, samplingProfiles, active) {
    preferredTarget = preferred;
    endpointRows = [];
    triggers.clear();
    const connected = profile => profile.available && (profile.authMode === "none" || profile.auth.configured);
    const rowDeps = { api, ui, providerRow, providerAction, providerActionColumn, chooseHostedModel, refreshModelProviders, showAppMessage, editEndpoint,
      buildPicker: options => buildDropdown(createHouseSelect, options),
      mountGear: (provider, model, name) => modelSettingsGear({api, ui, host:content.parentElement, createRightPaneElement,
        provider, model, name, profiles:samplingProfiles, showAppMessage}) };
    const compatibleGroup = providerGroup(ui("modelProviders.compatible"), () => editEndpoint(null));
    const arranged = arrangeEndpoints(profiles, connected);
    const entries = [...arranged.presets.map(({preset, profile}) => ({label:preset.name, profile, draft:preset})),
      ...arranged.custom.map(profile => ({label:profile.name, profile}))];
    for (const {label, profile, draft} of entries) {
      if (profile && connected(profile)) {
        const row = createConnectedEndpointRow({...rowDeps, disconnect: async () => {
          await connection(profile.id, false);
          await onModelSelectionChanged({ disconnectedProvider: profile.id });
          await refreshModelProviders();
        }}, {profile, label, preferred});
        endpointRows.push(row);
        compatibleGroup.append(row.heading);
      } else compatibleGroup.append(disconnectedRow(label, () => profile ? reconnect(profile.id) : editEndpoint(null, draft)));
    }
    content.append(watchLocalGroup({localChoices, api, ui, providerRow, providerAction, providerActionColumn, connectMenu,
      createHouseSelect, createRightPaneElement, host:content.parentElement, chooseLocal, refresh:refreshModelProviders,
      onModelSelectionChanged, showAppMessage}, remembered, active, samplingProfiles, isActive));
  }
  async function connectPersona(profile, selectedModel, host) {
    if (profile && !profile.available) profile = await connection(profile.id, true);
    if (profile && (profile.authMode === "none" || profile.auth.configured) &&
        profile.models.some(row => row.id === selectedModel && row.contextWindow > 0 && row.maxTokens > 0)) return true;
    return new Promise(resolve => {
      let selected = false;
      openEndpointEditor({ profile, selectedModel, api, host, ui, createRightPaneElement, scalarField, secretField,
        createHouseSelect, providerAction, chooseHostedModel:async (provider,model) => { selected = {provider,model}; },
        refreshModelProviders:() => resolve(selected) });
    });
  }
  function syncPreferred(target) {
    preferredTarget = target;
    for (const row of endpointRows) row.sync(target);
  }
  return {render, connectPersona, syncPreferred};
}
