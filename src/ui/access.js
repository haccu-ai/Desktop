import { styleAccessIcon, shieldSvg } from "./icons.js";
import { buildLineItemCard } from "./control-card.js";
import { buildList } from "./control-list.js";
import { buildStatus } from "./control-status.js";
import { headingMarkup } from "./control-heading.js";
import { buildButton, buildDropdown, buildListRow, buildChoice, dropdownItem } from "./style-central.js";

const defaultAccessModeStorageKey = "local-ui-default-access-mode-v1";
const conversationAccessStorageKey = "local-ui-conversation-access-modes-v1";
const validModes = new Set(["chat", "ask", "full"]);

// The vendor stream identity is "conversationId::modelName" (router-mode
// per-model sessions); the sidebar rows, IndexedDB conversations, and the
// server access records are all keyed by the bare conversation id.  The
// access map must use the same bare key or a mode remembered from a turn
// (observed via the stream identity header) can never be restored from a
// sidebar row.
const bareConversationId = (id) => {
  const value = String(id || "");
  const at = value.indexOf("::");
  return at === -1 ? value : value.substring(0, at);
};

export function readDefaultAccessMode() {
  const value = localStorage.getItem(defaultAccessModeStorageKey);
  return validModes.has(value) ? value : "chat";
}

// Per-conversation access modes must survive a browser reload: the server
// keeps its record for the runtime lifetime, so a browser that forgets its
// per-conversation mode would diverge and trip MIRA_ACCESS_STALE on the next
// journey turn after a reload.
function readConversationAccess() {
  try {
    const value = JSON.parse(localStorage.getItem(conversationAccessStorageKey) || "{}");
    const result = {};
    if (value && typeof value === "object") for (const [id, row] of Object.entries(value)) if (row && typeof row === "object" && validModes.has(row.mode)) result[id] = { mode: row.mode };
    return result;
  } catch { return {}; }
}
function persistConversationAccess(chatAccess) {
  try { localStorage.setItem(conversationAccessStorageKey, JSON.stringify(chatAccess)); } catch { /* non-fatal */ }
}

export function createAccessController({ ui, uiHtml, getActiveConversationRow, api, showError, confirmFullAccess, wirePromptPopover }) {
  let defaultMode = readDefaultAccessMode();
  let mode = defaultMode;
  const chatAccess = readConversationAccess();
  const button = buildButton("", {variant:"roundel"});
  button.id = "local-ui-access-button";
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "local-ui-access-menu");
  button.innerHTML = shieldSvg();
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
  };
  const hide = () => { if (menu.matches(":popover-open")) menu.hidePopover(); };
  const position = () => {
    if (!menu.matches(":popover-open")) return;
    const anchor = button.getBoundingClientRect();
    const surface = menu.getBoundingClientRect();
    menu.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - surface.width - 8, anchor.right - surface.width)))}px`;
    menu.style.top = `${Math.round(Math.max(8, anchor.top - surface.height - 7 >= 8 ? anchor.top - surface.height - 7 : Math.min(innerHeight - surface.height - 8, anchor.bottom + 7)))}px`;
  };
  const activeId = () => {
    const routeId = globalThis.location?.hash?.match(/^#\/chat\/([^/?#]+)$/)?.[1];
    return bareConversationId(routeId || getActiveConversationRow()?.dataset.conversationRow);
  };
  // Writes for one thread run strictly in order so the host sees them in the
  // order the user made them; other threads never wait on this queue.
  const queues = new Map();
  const enqueue = (id, task) => {
    const run = (queues.get(id) || Promise.resolve()).then(task);
    const tail = run.catch(() => {});
    queues.set(id, tail);
    void tail.then(() => { if (queues.get(id) === tail) queues.delete(id); });
    return run;
  };
  async function putMode(id, next) {
    try { await api(`/_runtime/chats/${encodeURIComponent(id)}/access`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: next }) }); }
    catch (error) {
      // C7-F02: a rejected PUT must not persist the requested mode.  The
      // local per-conversation record keeps the last server-accepted mode
      // and the failure is reported as such, never as success.
      if (activeId() !== id) return false;
      await showError(ui("errors.changeAccess", { error: error.message }));
      if (activeId() !== id) return false;
      mode = "chat";
      refresh();
      return false;
    }
    chatAccess[id] = { mode: next };
    persistConversationAccess(chatAccess);
    if (activeId() !== id) return true;
    mode = next;
    refresh();
    return true;
  }
  async function setMode(next) {
    hide();
    const id = activeId();
    if (next === "full" && mode !== "full") {
      const confirmed = await confirmFullAccess();
      if (!confirmed || activeId() !== id) return false;
    }
    if (id) return enqueue(id, () => putMode(id, next));
    mode = next;
    refresh();
    return true;
  }
  for (const item of menu.querySelectorAll("[data-access]")) item.addEventListener("click", () => { void setMode(item.dataset.access); });
  menu.addEventListener("toggle", () => { const open = menu.matches(":popover-open"); button.setAttribute("aria-expanded", String(open)); if (open) position(); });
  wirePromptPopover(button, menu, { position });
  addEventListener("resize", position);
  refresh();
  const setCurrentMode = (next) => { mode = validModes.has(next) ? next : "chat"; refresh(); };
  return Object.freeze({
    button, menu, currentMode: () => mode, defaultMode: () => defaultMode,
    setCurrentMode, resetToDefault: () => setCurrentMode(defaultMode),
    rememberConversationMode(conversationId, next) { const id = bareConversationId(conversationId); if (id && validModes.has(next)) { chatAccess[id] = { mode: next }; persistConversationAccess(chatAccess); } },
    restoreConversationMode(conversationId) { setCurrentMode(chatAccess[bareConversationId(conversationId)]?.mode || defaultMode); },
    async setDefaultMode(next) {
      if (!validModes.has(next) || next === defaultMode) return;
      if (next === "full" && !await confirmFullAccess()) return;
      defaultMode = next;
      localStorage.setItem(defaultAccessModeStorageKey, next);
      const id = bareConversationId(getActiveConversationRow()?.dataset.conversationRow || button.dataset.thread);
      if (!chatAccess[id]) setCurrentMode(next);
    },
    setMode, refresh, hide
  });
}


export function createDefaultAccessSetting({access, ui, createHouseSelect, createRightPaneElement}) {
  const caption = ui("access.defaultLevel");
  const {heading, actions} = buildLineItemCard(createRightPaneElement, caption);
  const picker = buildDropdown(createHouseSelect, {label:caption, options:[...validModes].map(mode => [ui("access." + mode), mode])});
  const sync = () => { picker.select.value = access.defaultMode(); picker.sync(); };
  picker.select.addEventListener("change", async () => {
    try { await access.setDefaultMode(picker.select.value); } finally { sync(); }
  });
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
