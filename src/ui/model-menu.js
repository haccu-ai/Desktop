import { dropdownItem } from "./style-central.js";
import { renderRosterModels } from "./conference-models.js";

export function createModelMenu({
  ui, configureMenuSurface, clearPersonaSelection, fixedProviderMenuLabels, openModelProvidersSettings,
  refreshTargets, selectableRecords, currentResolution, runtimeInfo, activeConversationId,
  chooseTarget, compactModelName, browseForModel, usePrimaryModel
}) {
  const modelMenu = document.createElement("div");
  modelMenu.id = "local-ui-model-menu";
  modelMenu.setAttribute("popover", "auto");
  modelMenu.setAttribute("role", "menu");
  const modelSubmenu = document.createElement("div");
  modelSubmenu.id = "local-ui-model-submenu";
  modelSubmenu.setAttribute("popover", "manual");
  modelSubmenu.setAttribute("role", "menu");

  function positionModelMenu(trigger) {
    if (!modelMenu.matches(":popover-open") || !trigger) return;
    const anchor = trigger.getBoundingClientRect(); const menu = modelMenu.getBoundingClientRect();
    const left = Math.max(8, Math.min(innerWidth - menu.width - 8, anchor.right - menu.width)); const above = anchor.top - menu.height - 7;
    modelMenu.style.left = `${Math.round(left)}px`; modelMenu.style.top = `${Math.round(Math.max(8, above >= 8 ? above : Math.min(innerHeight - menu.height - 8, anchor.bottom + 7)))}px`;
  }
  function modelMenuButton(label, selected, action, className) {
    const button = dropdownItem(label, { variant: selected === null ? "action" : "radio", selected, action });
    if (className) button.classList.add(className);
    return button;
  }
  let modelMenuTrigger = null;
  let modelSubmenuTrigger = null; let modelSubmenuDismissTimer = null;
  function closeModelSubmenu({ focus = false } = {}) {
    clearTimeout(modelSubmenuDismissTimer); modelSubmenuDismissTimer = null;
    const trigger = modelSubmenuTrigger;
    if (modelSubmenu.matches(":popover-open")) modelSubmenu.hidePopover();
    trigger?.setAttribute("aria-expanded", "false");
    modelSubmenuTrigger = null;
    if (focus) trigger?.focus();
  }
  function positionModelSubmenu() {
    if (!modelSubmenuTrigger || !modelSubmenu.matches(":popover-open")) return;
    const anchor = modelSubmenuTrigger.getBoundingClientRect(); const menu = modelSubmenu.getBoundingClientRect(); const right = anchor.right + 4;
    modelSubmenu.style.left = `${Math.round(right + menu.width <= innerWidth - 8 ? right : Math.max(8, anchor.left - menu.width - 4))}px`;
    modelSubmenu.style.top = `${Math.round(Math.max(8, Math.min(innerHeight - menu.height - 8, anchor.top)))}px`;
  }
  function scheduleModelSubmenuDismiss() {
    clearTimeout(modelSubmenuDismissTimer);
    modelSubmenuDismissTimer = setTimeout(() => { if (!modelSubmenu.matches(":hover, :focus-within") && !modelSubmenuTrigger?.matches(":hover")) closeModelSubmenu(); }, 90);
  }
  function showModelMenuStatus(trigger, message, error = false) {
    closeModelSubmenu();
    const status = modelMenuButton(message, null, () => {}); status.disabled = true; status.setAttribute("role", "status");
    if (error) status.classList.add("local-ui-dialog-error");
    modelMenu.replaceChildren(status); configureMenuSurface(modelMenu); positionModelMenu(trigger);
  }
  function openModelSubmenu(parent, provider, models, active, rootTrigger, { focus = false } = {}) {
    if (modelSubmenuTrigger && modelSubmenuTrigger !== parent) modelSubmenuTrigger.setAttribute("aria-expanded", "false");
    modelSubmenuTrigger = parent; parent.setAttribute("aria-expanded", "true");
    modelSubmenu.replaceChildren(...models.map((model) => modelMenuButton(model.name || model.id, active.kind === "hosted" && active.profileId === provider.id && active.modelId === model.id, async () => {
      closeModelSubmenu(); modelMenu.setAttribute("aria-busy", "true"); showModelMenuStatus(rootTrigger, ui("model.preparing"));
      try { await chooseTarget(provider.id, model.id); modelMenu.hidePopover(); }
      catch (error) { showModelMenuStatus(rootTrigger, error.message, true); }
      finally { modelMenu.removeAttribute("aria-busy"); }
    })));
    configureMenuSurface(modelSubmenu); if (!modelSubmenu.matches(":popover-open")) modelSubmenu.showPopover(); positionModelSubmenu();
    if (focus) modelSubmenu.querySelector("button")?.focus();
  }
  function openModelProvidersPage() {
    if (modelMenu.matches(":popover-open")) modelMenu.hidePopover();
    openModelProvidersSettings();
  }
  function providerMenuEntry(providerId, readyModels, connectionNames, trigger) {
    const provider = { id: providerId };
    const resolved = currentResolution();
    const active = resolved.state === "ready" ? { kind: "hosted", profileId: resolved.target.provider, modelId: resolved.target.model } : { kind: "local" };
    const labelKey = fixedProviderMenuLabels()[provider.id]; const label = labelKey ? ui(labelKey) : connectionNames.get(provider.id) || provider.id;
    if (!readyModels.length) return null;
    const parent = modelMenuButton(label, null, () => openModelSubmenu(parent, provider, readyModels, active, trigger));
    parent.classList.add("local-ui-model-submenu-parent"); parent.setAttribute("aria-haspopup", "menu"); parent.setAttribute("aria-controls", modelSubmenu.id); parent.setAttribute("aria-expanded", "false");
    parent.addEventListener("pointerenter", () => openModelSubmenu(parent, provider, readyModels, active, trigger));
    parent.addEventListener("pointerleave", scheduleModelSubmenuDismiss);
    parent.addEventListener("keydown", (event) => { if (["ArrowRight", "Enter", " "].includes(event.key)) { event.preventDefault(); openModelSubmenu(parent, provider, readyModels, active, trigger, { focus: true }); } });
    return parent;
  }
  async function renderModelMenu(trigger) {
    closeModelSubmenu(); modelMenu.setAttribute("aria-busy", "true"); modelMenu.replaceChildren(modelMenuButton(ui("common.loading"), null, () => {})); configureMenuSurface(modelMenu);
    try {
      await refreshTargets();
      if (renderRosterModels(modelMenu, trigger, currentResolution().identity, modelMenuButton, () => {
        const id = globalThis.__miraReplyHistory.active()?.id || activeConversationId();
        usePrimaryModel(id);
        void clearPersonaSelection(id);
        modelMenu.hidePopover();
      })) { positionModelMenu(trigger); return; }
      const items = []; const groups = new Map();
      const connectionNames = new Map();
      for (const record of selectableRecords()) {
        if (record.target.provider === "local-runtime") {
          const label = compactModelName(runtimeInfo()?.model?.file || record.metadata.name || record.metadata.id);
          const resolved = currentResolution();
          items.push(modelMenuButton(label, resolved.state === "ready" && resolved.identity === record.identity, async () => {
            try { await chooseTarget(record.target.provider, record.target.model); modelMenu.hidePopover(); }
            catch (error) { showModelMenuStatus(trigger, error.message, true); }
          }));
          continue;
        }
        if (record.metadata.connectionName) connectionNames.set(record.metadata.provider, record.metadata.connectionName);
        const group = groups.get(record.metadata.provider) || [];
        group.push({ id: record.target.model, name: record.metadata.name || record.metadata.id, identity: record.identity }); groups.set(record.metadata.provider, group);
      }
      for (const [providerId, readyModels] of [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))) {
        const entry = providerMenuEntry(providerId, readyModels, connectionNames, trigger);
        if (entry) items.push(entry);
      }
      const chooseLocal = modelMenuButton(ui("modelProviders.chooseLocal"), null, () => { modelMenu.hidePopover(); void browseForModel(trigger); }, "local-ui-model-menu-separator");
      chooseLocal.dataset.separator = "before";
      modelMenu.replaceChildren(...items, chooseLocal, modelMenuButton(ui("modelProviders.manage"), null, openModelProvidersPage)); configureMenuSurface(modelMenu); positionModelMenu(trigger);
    } catch (error) { modelMenu.replaceChildren(modelMenuButton(error.message, null, () => {}), modelMenuButton(ui("modelProviders.manage"), null, openModelProvidersPage)); configureMenuSurface(modelMenu); positionModelMenu(trigger); }
    finally { modelMenu.removeAttribute("aria-busy"); }
  }
  function openModelMenu(trigger) {
    if (modelMenu.matches(":popover-open")) { modelMenu.hidePopover(); return; }
    modelMenuTrigger = trigger; modelMenu.showPopover(); trigger.setAttribute("aria-expanded", "true"); positionModelMenu(trigger); void renderModelMenu(trigger);
  }
  modelSubmenu.addEventListener("pointerleave", scheduleModelSubmenuDismiss);
  modelSubmenu.addEventListener("keydown", (event) => {
    const items = [...modelSubmenu.querySelectorAll("button:not(:disabled)")]; const index = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus(); }
    else if (event.key === "ArrowLeft" || event.key === "Escape") { event.preventDefault(); closeModelSubmenu({ focus: true }); }
  });
  modelMenu.addEventListener("toggle", () => { modelMenuTrigger?.setAttribute("aria-expanded", String(modelMenu.matches(":popover-open"))); if (!modelMenu.matches(":popover-open")) { closeModelSubmenu(); modelMenuTrigger = null; } });
  window.addEventListener("resize", () => { positionModelMenu(modelMenuTrigger?.isConnected ? modelMenuTrigger : document.querySelector('[data-local-ui-model-picker="true"]')); positionModelSubmenu(); });
  return { modelMenu, modelSubmenu, openModelMenu, openModelProvidersPage, trigger: () => modelMenuTrigger };
}
