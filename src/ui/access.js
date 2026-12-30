import { styleAccessIcon, accessRoundelSvg } from "./icons.js";
import { buildLineItemCard } from "./control-card.js";
import { buildList } from "./control-list.js";
import { buildStatus } from "./control-status.js";
import { headingMarkup } from "./control-heading.js";
import { buildButton, buildDropdown, buildListRow, buildChoice, dropdownItem } from "./style-central.js";

// One shield preference for every chat.  Earlier per-chat and default keys
// (v1/v2) are deliberately never read, so an old choice cannot widen access.
const shieldModeStorageKey = "local-ui-shield-mode-v3";
const validModes = new Set(["chat", "ask", "full"]);

export function readShieldMode() {
  const value = localStorage.getItem(shieldModeStorageKey);
  return validModes.has(value) ? value : "chat";
}

export function createAccessController({ ui, uiHtml, api, showError, confirmFullAccess, wirePromptPopover }) {
  let mode = readShieldMode();
  const changeListeners = new Set();
  const button = buildButton("", {variant:"roundel"});
  button.id = "local-ui-access-button";
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "local-ui-access-menu");
  button.innerHTML = accessRoundelSvg();
  const menu = document.createElement("div");
  menu.id = "local-ui-access-menu";
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "menu");
  const items = document.createElement("div");
  for (const value of validModes) {
    const item = dropdownItem("", { variant: "access", selected: value === mode });
    item.dataset.access = value;
    item.innerHTML = `<i></i><span><strong>${uiHtml(`access.${value}`)}</strong><small>${uiHtml(`access.${value}Help`)}</small></span>`;
    items.append(item);
  }
  menu.append(items);
  const labels = () => ({ chat: ui("access.chat"), ask: ui("access.ask"), full: ui("access.full") });
  const refresh = () => {
    button.dataset.mode = mode;
    styleAccessIcon(button, mode);
    button.setAttribute("aria-label", ui("access.aria", { level: labels()[mode] }));
    button.dataset.localUiTooltip = ui("access.aria", { level: labels()[mode] });
    for (const item of menu.querySelectorAll("[data-access]")) item.setAttribute("aria-checked", String(item.dataset.access === mode));
    for (const listener of changeListeners) listener();
  };
  const hide = () => { if (menu.matches(":popover-open")) menu.hidePopover(); };
  const position = () => {
    if (!menu.matches(":popover-open")) return;
    const anchor = button.getBoundingClientRect();
    const surface = menu.getBoundingClientRect();
    menu.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - surface.width - 8, anchor.right - surface.width)))}px`;
    menu.style.top = `${Math.round(Math.max(8, anchor.top - surface.height - 7 >= 8 ? anchor.top - surface.height - 7 : Math.min(innerHeight - surface.height - 8, anchor.bottom + 7)))}px`;
  };
  // Writes run strictly in the order the user made them so the host sees the
  // same sequence.
  let tail = Promise.resolve();
  const enqueue = (task) => {
    const run = tail.then(task);
    tail = run.catch(() => {});
    return run;
  };
  async function putMode(next) {
    try { await api("/_runtime/access", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: next }) }); }
    catch (error) {
      // A rejected PUT must not persist the requested mode: the browser keeps
      // the last accepted one, and a host that disagrees refuses turns as stale.
      await showError(ui("errors.changeAccess", { error: error.message }));
      return false;
    }
    mode = next;
    try { localStorage.setItem(shieldModeStorageKey, next); }
    catch (error) {
      // A failed save must not leave a broader choice for the next restart.
      try { localStorage.removeItem(shieldModeStorageKey); } catch { /* storage unavailable */ }
      refresh();
      await showError(ui("errors.changeAccess", { error: error.message }));
      return false;
    }
    refresh();
    return true;
  }
  async function setMode(next) {
    hide();
    if (!validModes.has(next)) return false;
    return enqueue(async () => {
      if (next === "full" && mode !== "full" && !await confirmFullAccess()) return false;
      return putMode(next);
    });
  }
  for (const item of menu.querySelectorAll("[data-access]")) item.addEventListener("click", () => { void setMode(item.dataset.access); });
  menu.addEventListener("toggle", () => { const open = menu.matches(":popover-open"); button.setAttribute("aria-expanded", String(open)); if (open) position(); });
  wirePromptPopover(button, menu, { position });
  addEventListener("resize", position);
  refresh();
  return Object.freeze({
    button, menu, currentMode: () => mode,
    // The host forgets its shield on restart; republish the stored choice.
    publishToHost: () => enqueue(() => putMode(mode)),
    onChange: (listener) => { changeListeners.add(listener); },
    setMode, refresh, hide
  });
}


export function createDefaultAccessSetting({access, ui, createHouseSelect, createRightPaneElement}) {
  const caption = ui("access.defaultLevel");
  const {heading, actions} = buildLineItemCard(createRightPaneElement, caption);
  const picker = buildDropdown(createHouseSelect, {label:caption, options:[...validModes].map(mode => [ui("access." + mode), mode])});
  const sync = () => { picker.select.value = access.currentMode(); picker.sync(); };
  picker.select.addEventListener("change", async () => {
    try { await access.setMode(picker.select.value); } finally { sync(); }
  });
  access.onChange(sync);
  sync();
  actions.append(picker.control);
  return heading;
}

export function createProtectedLocationSettings({ api, ui, uiHtml, enrolRightPaneElement }) {
  const protectedLocationSettings = document.createElement("section");
  protectedLocationSettings.id = "local-ui-protected-locations-settings";
  protectedLocationSettings.className = "mira-stack mira-stack--offset local-ui-right-pane-subsection";
  const addLocation = buildListRow("addLocation");
  addLocation.textContent = ui("protectedLocations.add");
  protectedLocationSettings.innerHTML = `${headingMarkup("section", uiHtml("protectedLocations.title"), {className:"mira-tooltip--below local-ui-right-pane-subheading", attributes:{tabindex:"0", "data-local-ui-tooltip":ui("protectedLocations.help"), "data-local-ui-settings-tooltip":"true"}})}${addLocation.outerHTML}${buildList({className:"local-ui-protected-location-list local-ui-pane-list mira-stack"}).outerHTML}${buildStatus({className:"local-ui-protected-location-status"}).outerHTML}`;
  const protectedLocationList = protectedLocationSettings.querySelector(".local-ui-protected-location-list");
  const protectedLocationStatus = protectedLocationSettings.querySelector(".local-ui-protected-location-status");
  const protectedLocationAdd = protectedLocationSettings.querySelector(".local-ui-protected-location-add");
  let protectedLocationBusy = false;

  async function refreshProtectedLocations() {
    try {
      const state = await api("/_runtime/host-locations");
      protectedLocationList.replaceChildren();
      for (const record of state.locations || []) {
        const row = buildListRow("protectedLocation");
        row.dataset.locationId = record.id;
        const pathLabel = document.createElement("span");
        pathLabel.className = "mira-card__label local-ui-pane-list-item-label";
        pathLabel.textContent = record.displayPath;
        pathLabel.title = record.displayPath;
        const actions = document.createElement("span");
        actions.className = "mira-card__actions--inline";
        const stateLabel = document.createElement("label");
        stateLabel.className = "mira-choice-row mira-choice-row--trailing";
        const checkbox = buildChoice();
        enrolRightPaneElement(checkbox, "choice");
        checkbox.checked = record.included === true;
        checkbox.setAttribute("aria-label", ui(record.included ? "protectedLocations.included" : "protectedLocations.excluded"));
        const stateText = document.createElement("span");
        stateText.textContent = ui(record.included ? "protectedLocations.included" : "protectedLocations.excluded");
        stateLabel.append(stateText, checkbox);
        const remove = buildButton("", {variant:"cancel"});
        remove.textContent = ui("protectedLocations.remove");
        remove.hidden = !record.included;
        remove.addEventListener("click", async () => {
          if (protectedLocationBusy) return;
          protectedLocationBusy = true;
          try {
            await api("/_runtime/host-locations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "remove", id: record.id }) });
            await refreshProtectedLocations();
          } catch (error) { protectedLocationStatus.textContent = error.message; }
          finally { protectedLocationBusy = false; }
        });
        checkbox.addEventListener("change", async () => {
          if (protectedLocationBusy) return;
          protectedLocationBusy = true;
          checkbox.disabled = true;
          try {
            await api("/_runtime/host-locations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: checkbox.checked ? "include" : "exclude", id: record.id }) });
            await refreshProtectedLocations();
          } catch (error) {
            checkbox.checked = !checkbox.checked;
            protectedLocationStatus.textContent = error.message;
          } finally { protectedLocationBusy = false; checkbox.disabled = false; }
        });
        actions.append(stateLabel, remove);
        row.append(pathLabel, actions);
        protectedLocationList.append(row);
      }
      protectedLocationList.hidden = !(state.locations || []).length;
      protectedLocationStatus.textContent = state.error || (!(state.locations || []).length ? ui("protectedLocations.empty") : "");
      protectedLocationAdd.disabled = Boolean(state.error?.includes("could not be loaded"));
    } catch (error) {
      const restartRequired = error.status === 404;
      protectedLocationStatus.textContent = ui(restartRequired ? "protectedLocations.restartRequired" : "protectedLocations.loadError");
      protectedLocationAdd.disabled = restartRequired;
    }
  }
  protectedLocationAdd.addEventListener("click", async () => {
    if (protectedLocationBusy) return;
    protectedLocationBusy = true;
    protectedLocationStatus.textContent = "";
    try {
      await api("/_runtime/host-locations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pick" }) });
      await refreshProtectedLocations();
    } catch (error) { protectedLocationStatus.textContent = error.message; }
    finally { protectedLocationBusy = false; }
  });
  return Object.freeze({ section: protectedLocationSettings, refresh: refreshProtectedLocations });
}
