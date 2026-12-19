// Both application menus and the enrolled stock menus use this presentation.
export function styleActionMenu(surface, variant = "") {
  surface.classList.add("mira-action-menu");
  if (variant === "menubar") surface.classList.add("mira-action-menu--menubar");
  if (variant === "scroll") surface.classList.add("mira-action-menu--scroll");
  const items = surface.querySelectorAll('button:not([data-slot="select-trigger"]),[role="option"],[role^="menuitem"],[data-slot="select-item"],[data-slot="dropdown-menu-item"],[data-slot="context-menu-item"]');
  for (const item of items) styleActionMenuItem(item);
}

export function styleActionMenuItem(item) {
  item.classList.add("mira-action-menu__item");
  if (item.dataset.separator === "before") item.classList.add("mira-action-menu__item--separated");
  return item;
}

export const describedItemClass = "mira-action-menu__item--described";

export function styleMenuBar(bar) {
  bar.classList.add("mira-menubar");
  return bar;
}

export function menuHeading(label, hint) {
  const heading = document.createElement("span");
  heading.className = "mira-action-menu__heading";
  heading.textContent = label;
  heading.dataset.localUiTooltip = hint;
  heading.setAttribute("aria-description", hint);
  heading.tabIndex = 0;
  return heading;
}
export function styleMenuFooterItem(item, confirm = false) {
  item.classList.add(confirm ? "mira-action-menu__confirm" : "mira-action-menu__footer-item");
}

export function styleMenuColumnHeading(element) {
  element.classList.add("mira-action-menu__column-heading");
  return element;
}

export function positionRowMenu(triggerButton, menu, nested = false) {
  if (menu.popover === "manual" && !menu.matches(":popover-open")) return;
  const trigger = triggerButton.getBoundingClientRect();
  const popup = menu.getBoundingClientRect();
  const anchor = nested ? (trigger.right + popup.width + 4 <= window.innerWidth - 8 ? trigger.right + 4 : trigger.left - popup.width - 4) : trigger.left;
  const left = Math.max(8, Math.min(window.innerWidth - popup.width - 8, anchor));
  const below = nested ? Math.max(8, Math.min(trigger.top, window.innerHeight - popup.height - 8)) : trigger.bottom + 3;
  const top = below + popup.height <= window.innerHeight - 8 ? below : Math.max(8, trigger.top - popup.height - 3);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}
