import {buildMenuButton} from "./control-menu-button.js";
import {positionRowMenu} from "./control-action-menu.js";
import {buildButton, styleActionMenu} from "./style-central.js";

// entries: [[caption, handler], ...]. Returns [trigger, popover] for the caller to place in a row.
export function buildPopoverMenu(label, entries) {
  const button = buildMenuButton({surface: "thread", label});
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  menu.popover = "auto";
  const items = entries.map(([caption, handler]) => {
    const item = buildButton(caption, {type: null});
    item.setAttribute("role", "menuitem");
    item.onclick = () => { menu.hidePopover(); handler(); };
    return item;
  });
  menu.append(...items);
  styleActionMenu(menu);
  button.onclick = event => {
    event?.stopPropagation?.();
    menu.showPopover();
    positionRowMenu(button, menu);
    items[0]?.focus();
    button.setAttribute("aria-expanded", "true");
  };
  menu.onkeydown = event => { if (event.key === "Escape") { event.stopPropagation(); menu.hidePopover(); button.focus(); } };
  menu.ontoggle = () => button.setAttribute("aria-expanded", String(menu.matches(":popover-open")));
  return [button, menu];
}
