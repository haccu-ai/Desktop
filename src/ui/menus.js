import {positionRowMenu} from "./control-action-menu.js";
import { styleActionMenu, configureMenuButton, dropdownField, dropdownItem, dropdownCaption } from "./style-central.js";
export function createMenus({ ui }) {
// Legacy row/title menus use hidden for lifecycle. Mirror that one state
// to the browser top layer; a page z-index cannot escape a clipping ancestor.
function enrolRowPopup(surface) {
  surface.popover = "manual";
  const sync = () => {
    if (!surface.isConnected) return;
    const trigger = surface.parentElement.querySelector(':scope > button[aria-haspopup="menu"]');
    if (!trigger) return;
    trigger.setAttribute("aria-expanded", String(!surface.hidden));
    if (surface.hidden) {
      if (surface.matches(":popover-open")) surface.hidePopover();
      return;
    }
    if (!surface.matches(":popover-open")) surface.showPopover({source:trigger});
    positionRowMenu(trigger, surface);
  };
  new MutationObserver(sync).observe(surface, {attributes:true, attributeFilter:["hidden"]});
}
const openRowPopup = () => document.querySelector('.local-ui-sidebar-group-menu[popover="manual"]:popover-open');
document.addEventListener("pointerdown", event => {
  const popup = openRowPopup();
  if (popup && !popup.contains(event.target) && !popup.parentElement.querySelector(':scope > button[aria-haspopup="menu"]')?.contains(event.target)) popup.hidden = true;
}, true);
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || document.querySelector("dialog[open]:modal")) return;
  const popup = openRowPopup();
  if (!popup) return;
  event.preventDefault();
  event.stopPropagation();
  popup.hidden = true;
  popup.parentElement.querySelector(':scope > button[aria-haspopup="menu"]')?.focus();
}, true);

function configureMenuSurface(surface, variant = "") {
  if (!surface) return surface;
  const locallyManaged = surface.id.startsWith("local-ui-") || [...surface.classList].some(name => name.startsWith("local-ui-"));
  styleActionMenu(surface, variant);
  if (!surface.dataset.localUiPaneTheme) {
    surface.dataset.localUiPaneTheme = "true";
    surface.addEventListener("beforetoggle", event => {
      if (event.newState !== "open") return;
      const selector = surface.id ? `[aria-controls="${CSS.escape(surface.id)}"],[popovertarget="${CSS.escape(surface.id)}"]` : "";
      const trigger = event.source || (selector && document.querySelector(selector)) || surface.parentElement?.querySelector(':scope > button[aria-haspopup="menu"]');
      const pane = trigger?.closest(".mira-page--light,.mira-page--dark") || (trigger?.closest("#local-ui-controls") ? document.querySelector(".mira-page__chat-scroll") : null);
      surface.classList.toggle("mira-page--light", !!pane?.classList.contains("mira-page--light"));
      surface.classList.toggle("mira-page--dark", !!pane?.classList.contains("mira-page--dark"));
    });
  }
  if (surface.hidden && !surface.hasAttribute("popover") && surface.classList.contains("local-ui-sidebar-group-menu")) enrolRowPopup(surface);
  if (surface.id !== "local-ui-persona-menu" && surface.dataset.localUiPointerDismiss !== "true") {
    surface.dataset.localUiPointerDismiss = "true";
    const findTrigger = () => {
      const selector = surface.id ? `[aria-controls="${CSS.escape(surface.id)}"],[popovertarget="${CSS.escape(surface.id)}"]` : "";
      return (selector && document.querySelector(selector)) || [...(surface.parentElement?.children || [])].find((element) => element.matches?.('button[aria-haspopup="menu"]')) || null;
    };
    const scheduleDismiss = () => {
      window.clearTimeout(surface.localUiDismissTimer);
      surface.localUiDismissTimer = window.setTimeout(() => {
        surface.localUiDismissTimer = null;
        const trigger = findTrigger();
        const nestedHovered = [...surface.querySelectorAll("[aria-controls]")].some((item) => document.getElementById(item.getAttribute("aria-controls"))?.matches(":hover, :focus-within"));
        if (!surface.isConnected || surface.matches(":hover, :focus-within") || trigger?.matches(":hover") || nestedHovered) return;
        if (surface.popover === "manual" && surface.classList.contains("local-ui-sidebar-group-menu")) surface.hidden = true;
        else if (surface.hasAttribute("popover")) {
          if (surface.matches(":popover-open")) surface.hidePopover();
        } else if (locallyManaged) surface.hidden = true;
        else surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
        trigger?.setAttribute("aria-expanded", "false");
      }, 90);
    };
    surface.addEventListener("pointerleave", scheduleDismiss);
    const trigger = findTrigger();
    if (trigger && trigger.dataset.localUiPointerDismiss !== "true") {
      trigger.dataset.localUiPointerDismiss = "true";
      trigger.addEventListener("pointerleave", scheduleDismiss);
    }
  }
  return surface;
}

let houseSelectSequence = 0;
const mountedSelects = () => document.querySelectorAll("select[data-local-ui-house-select-source]");
window.addEventListener("resize", () => {
  for (const select of mountedSelects()) select.localUiHouseSelectAdapter?.position();
});
window.addEventListener("scroll", event => {
  for (const menu of document.querySelectorAll(".local-ui-house-select-menu:popover-open")) {
    if (event.target instanceof Node && menu.contains(event.target)) continue;
    menu.parentElement.querySelector("select")?.localUiHouseSelectAdapter?.position();
  }
}, {capture:true,passive:true});
function syncHouseSelectAdapters() {
  for (const select of mountedSelects()) select.localUiHouseSelectAdapter?.sync();
}
function createHouseSelect(select, variant = "card") {
  if (!select || select.localUiHouseSelectAdapter) return select?.localUiHouseSelectAdapter || null;
  const { control, trigger, label } = dropdownField(variant);
  control.hidden = select.hidden;
  trigger.dataset.localUiSettingsScalarSelect = "true";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  if (select.getAttribute("aria-label")) trigger.setAttribute("aria-label", select.getAttribute("aria-label"));
  const menu = document.createElement("div");
  menu.id = `local-ui-house-select-menu-${++houseSelectSequence}`;
  menu.className = "local-ui-house-select-menu";
  menu.setAttribute("role", "listbox");
  menu.setAttribute("popover", "auto");
  trigger.setAttribute("aria-controls", menu.id);
  select.dataset.localUiHouseSelectSource = "true";
  select.replaceWith(control);
  control.append(select, trigger, menu);
  let optionSignature = "";
  const position = () => {
    if (!menu.matches(":popover-open")) return;
    const anchor = trigger.getBoundingClientRect();
    const popup = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(innerWidth - popup.width - 8, anchor.left));
    const below = anchor.bottom + 4;
    const top = below + popup.height <= innerHeight - 8 ? below : Math.max(8, anchor.top - popup.height - 4);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  };
  const sync = () => {
    control.hidden = select.hidden;
    const options = [...select.options];
    const signature = JSON.stringify(options.map((option) => [option.value, option.textContent, option.disabled, option.title, option.dataset.connectionState]));
    if (signature !== optionSignature) {
      optionSignature = signature;
      menu.replaceChildren(...options.map((option) => {
        const item = dropdownItem(option.textContent);
        if (select.hasAttribute("data-single-line-options")) {
          item.replaceChildren(dropdownCaption(option.textContent));
          item.title = option.textContent;
        }
        item.dataset.value = option.value;
        item.disabled = option.disabled;
        if (option.title) item.title = option.title;
        if (option.dataset.connectionState) {
          item.dataset.connectionState = option.dataset.connectionState;
          item.setAttribute("aria-description",option.dataset.connectionState);
        }
        item.addEventListener("click", () => {
          if (adapter.navigate?.(item.dataset.value)) return;
          select.value = item.dataset.value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          menu.hidePopover();
          trigger.focus();
        });
        return item;
      }));
      configureMenuSurface(menu);
    }
    const selected = options.find((option) => option.value === select.value) || options[0];
    label.data = selected?.textContent || "";
    trigger.disabled = select.disabled || !selected;
    for (const item of menu.querySelectorAll('[role="option"]')) item.setAttribute("aria-selected", String(item.dataset.value === select.value));
    if (trigger.isConnected && variant !== "overview" && !control.closest("[data-local-ui-settings-preference]")) {
      const style = getComputedStyle(trigger);
      const context = document.createElement("canvas").getContext("2d");
      context.font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const measured = select.hasAttribute("data-list-action") ? [selected].filter(Boolean) : options;
      const widest = Math.max(0, ...measured.map((option) => context.measureText(option.textContent.trim()).width));
      const inline = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
      const borders = (Number.parseFloat(style.borderLeftWidth) || 0) + (Number.parseFloat(style.borderRightWidth) || 0);
      const adornment = 14;
      const width = `${Math.ceil(Math.min(220, Math.max(58, widest + inline + borders + adornment)))}px`;
      control.style.setProperty("--mira-picker-content-width", width);
    }
  };
  const open = (focusSelected = false) => {
    sync();
    if (!menu.matches(":popover-open")) menu.showPopover();
    position();
    if (focusSelected) menu.querySelector('[role="option"][aria-selected="true"]')?.focus();
  };
  trigger.addEventListener("click", () => menu.matches(":popover-open") ? menu.hidePopover() : open());
  trigger.addEventListener("keydown", (event) => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    open(true);
  });
  menu.addEventListener("toggle", () => trigger.setAttribute("aria-expanded", String(menu.matches(":popover-open"))));
  menu.addEventListener("keydown", (event) => {
    const items = [...menu.querySelectorAll('[role="option"]:not(:disabled)')];
    const index = items.indexOf(document.activeElement);
    if (["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      menu.hidePopover();
      trigger.focus();
    }
  });
  select.addEventListener("change", sync);
  new MutationObserver(sync).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "hidden", "label", "selected", "value"] });
  const adapter = { select, control, trigger, menu, sync, position };
  select.localUiHouseSelectAdapter = adapter;
  sync();
  return adapter;
}

function wirePromptPopover(trigger, surface, { prepare, position } = {}) {
  trigger.removeAttribute("popovertarget");
  trigger.addEventListener("click", (event) => {
    event.preventDefault();
    window.clearTimeout(surface.localUiDismissTimer);
    surface.localUiDismissTimer = null;
    if (surface.matches(":popover-open")) {
      surface.hidePopover();
      return;
    }
    prepare?.();
    window.setTimeout(() => {
      if (!surface.isConnected || surface.matches(":popover-open")) return;
      surface.showPopover();
      position?.();
    }, 0);
  });
}

function configureEllipsisTrigger(button, tooltip = "") {
  if (!button) return;
  configureMenuButton(button, tooltip || button.getAttribute("aria-label") || ui("common.options"));
}

function wireAreaActions(page, actions) {
  const button = page.querySelector(".local-ui-projects-new");
  if (actions.length === 1) {
    button.addEventListener("click", actions[0].run);
    return;
  }
  const menu = document.createElement("div");
  button.dataset.localUiTooltip = ui("overview.moreActions");
  button.setAttribute("aria-label", ui("overview.moreActions"));
  menu.id = page.id + "-add-menu";
  menu.popover = "auto";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", button.getAttribute("aria-label"));
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", menu.id);
  button.popoverTargetElement = menu;
  for (const { label, run } of actions) {
    menu.append(dropdownItem(label, {
      variant: "action", action: () => { menu.hidePopover(); run(); }
    }));
  }
  button.after(menu);
  configureMenuSurface(menu);
  menu.addEventListener("toggle", () => {
    const open = menu.matches(":popover-open");
    button.setAttribute("aria-expanded", String(open));
    if (open) { positionRowMenu(button, menu); menu.firstElementChild.focus(); }
  });
  menu.addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const items = [...menu.children];
    const index = items.indexOf(document.activeElement);
    items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
  });
}

  return Object.freeze({ configureMenuSurface, createHouseSelect, syncHouseSelectAdapters, wirePromptPopover, configureEllipsisTrigger, positionRowMenu, wireAreaActions });
}
