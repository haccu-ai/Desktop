import { dropdownItem, dropdownTrigger, styleActionMenu } from "./style-central.js";

// Keep the native popovers with their owning card so a catalogue redraw retires them together.
export function providerConnectMenu({label, entries, createRightPaneAction, providerActionColumn, positionRowMenu, showAppMessage}) {
  const trigger = dropdownTrigger({button:createRightPaneAction(label, {surface:"text"})});
  const column = providerActionColumn(trigger);
  const root = makeMenu(trigger, column, entries, false);
  function makeMenu(opener, host, choices, nested) {
    const menu = document.createElement("div");
    menu.id = "local-ui-provider-menu-" + crypto.randomUUID();
    menu.popover = "auto";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", opener.textContent);
    opener.setAttribute("aria-haspopup", "menu");
    opener.setAttribute("aria-controls", menu.id);
    opener.setAttribute("aria-expanded", "false");
    host.append(menu);
    opener.popoverTargetElement = menu;
    const buttons = choices.map(entry => {
      const item = dropdownItem(entry.label, {variant:"action"});
      menu.append(item);
      if (entry.children) {
        item.setAttribute("aria-label", entry.label);
        const child = makeMenu(item, menu, entry.children, true);
        item.addEventListener("keydown", event => {
          if (event.key === "ArrowRight") { event.preventDefault(); child.showPopover(); }
        });
      } else item.addEventListener("click", async () => {
        root.hidePopover();
        trigger.focus();
        trigger.disabled = true;
        try { await entry.run(trigger, column); }
        catch (error) { await showAppMessage(error.message); }
        finally { trigger.disabled = false; }
      });
      return item;
    });
    styleActionMenu(menu, "scroll");
    menu.addEventListener("toggle", () => {
      const open = menu.matches(":popover-open");
      opener.setAttribute("aria-expanded", String(open));
      if (open) { positionRowMenu(opener, menu, nested); buttons[0]?.focus(); }
    });
    menu.addEventListener("keydown", event => {
      if (event.target.closest('[role="menu"]') !== menu) return;
      if (nested && event.key === "ArrowLeft") { event.preventDefault(); menu.hidePopover(); opener.focus(); }
      if (!["ArrowDown","ArrowUp"].includes(event.key)) return;
      event.preventDefault();
      const next = buttons.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : -1);
      buttons[(next + buttons.length) % buttons.length].focus();
    });
    return menu;
  }
  return {column, trigger};
}

export function setProviderConnectionStatus(ui, showAppMessage, status, { state = "idle", message = "", link = null } = {}) {
  const connecting = state === "connecting";
  status.classList.toggle("local-ui-provider-connection-status--active", connecting);
  status.classList.toggle("mira-pulse", connecting);
  if (!link?.href || !link?.label) {
    const text = message || (connecting ? ui("modelProviders.connecting") : "");
    if (status.textContent !== text) status.textContent = text;
    return;
  }
  if (status.firstElementChild?.getAttribute("href") === link.href && status.textContent === link.label) return;
  const action = document.createElement("a");
  action.className = "mira-status__link";
  action.href = link.href;
  action.addEventListener("click", event => { event.preventDefault(); link.open().catch(error => showAppMessage(error.message)); });
  action.rel = "noopener noreferrer";
  action.textContent = link.label;
  status.replaceChildren(action);
}

export async function cancelOtherLogin(api, providerId) {
  for (const id of ["openai-chatgpt", "openai-codex"]) {
    if (id === providerId) continue;
    const path = `/_runtime/models/providers/${id}/login`;
    const {operation} = await api(path);
    if (operation) await api(path + "/" + encodeURIComponent(operation.id), {method:"DELETE"});
  }
}
