import { buildHistoryArrow, dropdownItem } from "./style-central.js";

// Let the stock router run its beforeNavigate/afterNavigate draft hooks.
export function followRoute(route) {
  if (!route.startsWith("#/") || location.hash === route) return;
  const link = document.createElement("a");
  link.href = route;
  link.hidden = true;
  document.body.append(link);
  try { link.click(); } finally { link.remove(); }
}

// The browser owns traversal, reloads and forward-branch invalidation. Keep
// only page identities and display names for the current page and twenty recent stops.
export function createPageHistory({ bar, ui, configureMenuSurface, positionRowMenu, restore, routeLabel, home }) {
  const nav = window.navigation;
  const storage = "mira.pageHistory.v1";
  let stops = new Map();
  try { stops = new Map(JSON.parse(sessionStorage.getItem(storage) || "[]")); } catch {}
  const group = document.createElement("div");
  group.className = "mira-menubar__history local-ui-history-controls";
  bar.append(group);
  const buttons = [];
  const draftKey = () => sessionStorage.getItem(storage + ".draft");
  const settingsKey = () => sessionStorage.getItem(storage + ".settings");
  const available = direction => {
    const current = nav.currentEntry.index;
    const entries = nav.entries().filter(entry => stops.has(entry.key));
    return direction < 0 ? entries.filter(entry => entry.index < current).reverse() : entries.filter(entry => entry.index > current);
  };
  const sync = () => {
    const current = nav.currentEntry;
    const live = new Set(nav.entries().map(entry => entry.key));
    for (const key of stops.keys()) if (!live.has(key)) stops.delete(key);
    const remembered = stops.get(current.key);
    // Settings can replace its URL temporarily while mounting the stock page.
    // The native entry key identifies the same stop throughout that transition.
    const page = remembered?.page || null;
    stops.set(current.key, { page, title:page?.title || routeLabel() });
    while (stops.size > 21) stops.delete(stops.keys().next().value);
    sessionStorage.setItem(storage, JSON.stringify([...stops]));
    for (const {button, direction} of buttons) {
      button.disabled = !available(direction).length;
      if (button.disabled) delete button.dataset.localUiTooltip;
      else button.dataset.localUiTooltip = button.getAttribute("aria-label");
    }
  };
  for (const [direction, key] of [[-1, "back"], [0, "home"], [1, "forward"]]) {
    const label = ui("shell." + key);
    const button = buildHistoryArrow(key, label);
    group.append(button);
    if (!direction) {
      button.addEventListener("click", home);
      continue;
    }
    if (!nav) {
      button.addEventListener("click", () => history.go(direction));
      continue;
    }
    const menu = document.createElement("div");
    menu.id = "local-ui-history-" + button.dataset.direction;
    menu.className = "local-ui-history-menu";
    menu.setAttribute("popover", "manual");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", label);
    button.setAttribute("aria-haspopup","menu");
    button.setAttribute("aria-controls",menu.id);
    button.setAttribute("aria-expanded","false");
    group.append(menu);
    buttons.push({button,direction});
    let timer, press, held = false;
    const cancel = () => { clearTimeout(timer); press = null; };
    const jump = entry => {
      if (entry) rememberSettingsRoute(entry);
      if (menu.matches(":popover-open")) menu.hidePopover();
      if (entry && available(direction).some(candidate => candidate.key === entry.key)) void nav.traverseTo(entry.key).finished.catch(() => {});
    };
    const open = () => {
      const entries = available(direction);
      if (!entries.length) return;
      menu.replaceChildren(...entries.map(entry => dropdownItem(stops.get(entry.key).title, {
        variant:"action",
        action:() => { menu.hidePopover(); jump(entry); }
      })));
      configureMenuSurface(menu, "menubar");
      menu.showPopover();
      positionRowMenu(button,menu);
    };
    button.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !event.isPrimary) return;
      cancel(); held = false;
      press = {x:event.clientX, y:event.clientY};
      timer = setTimeout(() => { held = true; open(); }, 450);
    });
    window.addEventListener("pointerup", event => {
      cancel();
      if (held && event.button === 0 && menu.contains(event.target)) event.target.closest('[role="menuitem"]')?.click();
    });
    document.addEventListener("pointerdown", event => {
      if (menu.matches(":popover-open") && !menu.contains(event.target) && !button.contains(event.target)) menu.hidePopover();
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && menu.matches(":popover-open")) {
        event.stopImmediatePropagation();
        menu.hidePopover();
        button.focus();
      }
    },true);
    window.addEventListener("pointermove", event => {
      if (press && Math.hypot(event.clientX - press.x,event.clientY - press.y) > 6) cancel();
    });
    window.addEventListener("pointercancel",cancel);
    window.addEventListener("blur",cancel);
    button.addEventListener("click", event => {
      if (!held || event.detail === 0) {
        const entries = available(direction);
        const returningFromDraft = direction === 1 && nav.currentEntry.key === draftKey();
        const settings = returningFromDraft && entries.find(entry => entry.key === settingsKey());
        jump(settings || entries[0]);
      }
      held = false;
    });
    button.addEventListener("keydown", event => {
      if (event.key === "ArrowDown") { event.preventDefault(); open(); menu.firstElementChild?.focus(); }
    });
    menu.addEventListener("keydown", event => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const next = event.key === "ArrowDown" ? document.activeElement.nextElementSibling : document.activeElement.previousElementSibling;
        next?.focus();
      }
    });
    menu.addEventListener("toggle", () => button.setAttribute("aria-expanded",String(menu.matches(":popover-open"))));
  }
  // MIRA's desktop hosts use Chromium. For older fallback browsers the
  // underlying Back and Forward commands still work.
  if (nav) {
    nav.addEventListener("currententrychange",sync);
    sync();
  }
  const currentPage = () => (nav ? stops.get(nav.currentEntry.key)?.page : history.state?.miraPage) || null;
  let restoring = false;
  const visit = page => {
    if (restoring) return;
    if (JSON.stringify(currentPage()) === JSON.stringify(page)) return;
    history.pushState({...history.state, miraPage:page}, "");
    if (nav) {
      stops.set(nav.currentEntry.key, {page, title:page?.title || routeLabel()});
      sync();
    }
  };
  const resume = () => {
    restoring = true;
    try { restore(currentPage()); } finally { restoring = false; }
  };
  window.addEventListener("popstate", event => { if (event.isTrusted) resume(); });
  function rememberDraft(pristine) {
    if (pristine && nav) sessionStorage.setItem(storage + ".draft", nav.currentEntry.key);
    else sessionStorage.removeItem(storage + ".draft");
    sessionStorage.removeItem(storage + ".settings");
  }
  async function returnToDraft() {
    if (!nav || !available(-1).some(entry => entry.key === draftKey())) return false;
    sessionStorage.setItem(storage + ".settings", nav.currentEntry.key);
    rememberSettingsRoute(nav.currentEntry);
    try { await nav.traverseTo(draftKey()).finished; return true; }
    catch { sessionStorage.removeItem(storage + ".settings"); return false; }
  }
  return { visit, resume, currentPage, rememberDraft, returnToDraft };
}

// The stock router mounts General before an application-owned Settings page.
// Remember the destination across that remount, scoped to its native history entry.
function rememberSettingsRoute(entry) {
  const route = new URL(entry.url).hash;
  if (route.startsWith("#/settings/")) sessionStorage.setItem("mira.settingsTraversal", entry.key + ":" + route);
}
export function settingsTraversalRoute() {
  const [entry, route] = (sessionStorage.getItem("mira.settingsTraversal") || "").split(":");
  if (!route || entry !== window.navigation?.currentEntry.key) return null;
  return route;
}
