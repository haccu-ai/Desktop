import { collapseActiveReader } from "./reader-pane.js";
import { buildHeading } from "./control-heading.js";
import { styleSettingsFrame, styleSettingsHost } from "./style-central.js";
import {
  createLineEnroller, decorateSettingsIcons, reconcileChoiceControls, reconcileControlDescriptions, reconcileImportExportSurface,
  reconcileParameterDefaults, reconcileScalarControls, reconcileSettingsFooter, reconcileToolsSurface, suppressStockControls
} from "./settings-stock-surfaces.js";
import { syncSettingsNavigation } from "./settings-navigation.js";
import { followRoute, settingsTraversalRoute } from "./page-history.js";
import { persistStockControl } from "./settings-persistence.js";
export function setNavigationItemActive(item, active, stockUtilityClasses = false) {
  if (!item) return;
  if (stockUtilityClasses) {
    item.classList.toggle("bg-accent", active);
    item.classList.toggle("text-foreground", active);
    item.classList.toggle("text-muted-foreground", !active);
  }
  item.dataset.active = String(active);
  if (active) item.setAttribute("aria-current", "page"); else item.removeAttribute("aria-current");
}

export function createSettingsShell({ preferences, pages, alignFooter, requestReconcile, stockConfigStorageKey, productName, ui }) {
  const settingsRoutePattern = /^#\/settings(?:\/|$)/;
  let inSettings = settingsRoutePattern.test(location.hash);
  function trackSettingsEntry() {
    const next = settingsRoutePattern.test(location.hash);
    if (next && !inSettings) collapseActiveReader();
    inSettings = next;
  }
  if (window.navigation) window.navigation.addEventListener("currententrychange", trackSettingsEntry);
  else addEventListener("hashchange", trackSettingsEntry);
  const bootstrapRoute = "#/settings/general";
  const bootstrapStorageKey = "local-ui-injected-settings-bootstrap-v1";
  const historyKey = "localUiInjectedSettingsBootstrap";
  const bootstrapLifetimeMs = 15000;
  const pageMap = new Map(pages.map((page) => [page.key, page]));
  const routeKey = (route = location.hash) => pages.find((page) => page.route === route)?.key || null;
  const marker = (key) => `${key}:${Date.now()}`;
  const markerKey = () => {
    const match = /^([a-z]+):(\d{13})$/.exec(sessionStorage.getItem(bootstrapStorageKey) || "");
    const issuedAt = Number(match?.[2]);
    return pageMap.has(match?.[1]) && Date.now() - issuedAt >= 0 && Date.now() - issuedAt <= bootstrapLifetimeMs ? match[1] : null;
  };
  const initialMarkerKey = markerKey();
  const initialHistoryKey = history.state && typeof history.state === "object" && !Array.isArray(history.state) ? history.state[historyKey] : null;
  let requestedKey = routeKey() || (location.hash === bootstrapRoute && initialMarkerKey === initialHistoryKey ? initialMarkerKey : null);
  let pendingPaint = null;
  let activeKey = null;
  let settingsHost = null;
  let stockSettingsShell = null;
  let retainNavigationUntil = 0;
  let retainedScrollY = 0;

  const bootstrapMask = document.createElement("div");
  bootstrapMask.dataset.localUiInjectedSettingsBootstrapMask = "true";
  bootstrapMask.className = "mira-page__mask";
  bootstrapMask.hidden = true;
  document.body.append(bootstrapMask);

  const connected = () => Boolean(settingsHost?.isConnected && stockSettingsShell?.isConnected && stockSettingsShell.parentElement === settingsHost);
  const historyWith = (key) => ({ ...(history.state && typeof history.state === "object" && !Array.isArray(history.state) ? history.state : {}), [historyKey]: key });
  const historyWithout = () => {
    const state = { ...(history.state && typeof history.state === "object" && !Array.isArray(history.state) ? history.state : {}) };
    delete state[historyKey];
    return state;
  };
  const stateKey = () => history.state && typeof history.state === "object" && !Array.isArray(history.state) ? history.state[historyKey] : null;
  const showMask = () => {
    const sidebar = document.querySelector("aside");
    bootstrapMask.style.left = `${Math.max(0, sidebar?.getBoundingClientRect().right || 0)}px`;
    bootstrapMask.hidden = false;
  };
  const hideMask = () => { bootstrapMask.hidden = true; };
  const clearIntent = () => {
    requestedKey = null;
    pendingPaint = null;
    sessionStorage.removeItem(bootstrapStorageKey);
    if (stateKey()) history.replaceState(historyWithout(), "", location.hash);
    hideMask();
  };
  const restoreBootstrapToken = (key) => {
    if (location.hash !== bootstrapRoute || requestedKey !== key || markerKey() !== key) return false;
    history.replaceState(historyWith(key), "", bootstrapRoute);
  };
  const afterBootstrapFrame = (callback) => requestAnimationFrame(() => requestAnimationFrame(callback));

  const currentSettingsRoute = () => location.hash.match(/^#\/settings\/([^/?#]+)/)?.[1];
  function currentPageContent(route) {
    if (location.hash !== `#/settings/${route}`) return null;
    const pageHeading = [...document.querySelectorAll("h3")].find((heading) => {
      const grid = heading.parentElement?.parentElement;
      return grid?.classList.contains("grid") && grid.firstElementChild === heading.parentElement;
    });
    return pageHeading?.parentElement?.nextElementSibling || null;
  }

  function stockThemeRow(settingsContent) {
    if (!settingsContent) return null;
    const themeLabel = [...settingsContent.querySelectorAll('[data-slot="label"],label')].find((label) => /^theme$/i.test(label.textContent.trim()));
    if (!themeLabel) return null;
    let themeRow = themeLabel;
    while (themeRow?.parentElement && themeRow.parentElement !== settingsContent) themeRow = themeRow.parentElement;
    return themeRow?.parentElement === settingsContent ? themeRow : null;
  }

  const syncNavigation = (host = settingsHost, selected = activeKey) => syncSettingsNavigation(host, selected, pages, open, ui, setNavigationItemActive);
  function hidePages({ restoreStock = false } = {}) {
    for (const page of pages) page.shell.hidden = true;
    if (restoreStock && connected()) stockSettingsShell.hidden = false;
    activeKey = null;
    syncNavigation(settingsHost, null);
  }
  function mount(key) {
    const page = pageMap.get(key);
    if (!page || !connected()) return false;
    if (page.shell.parentElement !== settingsHost) settingsHost.append(page.shell);
    const changed = activeKey !== key;
    stockSettingsShell.hidden = true;
    for (const candidate of pages) candidate.shell.hidden = candidate !== page;
    styleSettingsHost(settingsHost);
    activeKey = key;
    syncNavigation();
    if (changed) void page.onEnter?.();
    alignFooter();
    return true;
  }
  function startBootstrap(key, { push = false } = {}) {
    if (!pageMap.has(key)) return false;
    if (push && location.hash !== bootstrapRoute && window.navigation) {
      // The stock router saves the outgoing draft before it commits the link.
      // Install the intent on General, never on the departing conversation.
      window.navigation.addEventListener("currententrychange", () => {
        if (location.hash === bootstrapRoute) startBootstrap(key);
      }, {once:true});
      followRoute(bootstrapRoute);
      return true;
    }
    requestedKey = key;
    pendingPaint = key;
    sessionStorage.setItem(bootstrapStorageKey, marker(key));
    showMask();
    if (push && location.hash !== bootstrapRoute) {
      location.hash = bootstrapRoute;
    } else if (location.hash !== bootstrapRoute || stateKey() !== key) {
      const oldURL = location.href;
      history.replaceState(historyWith(key), "", bootstrapRoute);
      queueMicrotask(() => dispatchEvent(new HashChangeEvent("hashchange", {oldURL, newURL:location.href})));
    }
    afterBootstrapFrame(() => {
      if (pendingPaint !== key) return;
      pendingPaint = null;
      restoreBootstrapToken(key);
      requestReconcile();
    });
    return true;
  }
  function reconcileInjected() {
    const traversed = connected() && location.hash === bootstrapRoute && routeKey(settingsTraversalRoute());
    if (traversed) history.replaceState(historyWithout(), "", pageMap.get(traversed).route);
    const requestedRouteKey = routeKey();
    const pendingMarkerKey = markerKey();
    const pendingStateKey = stateKey();
    if (location.hash === bootstrapRoute) {
      if (!pendingStateKey && pageMap.has(pendingMarkerKey)) {
        requestedKey = pendingMarkerKey;
        restoreBootstrapToken(pendingMarkerKey);
        showMask();
        return false;
      }
      if (!pageMap.has(pendingMarkerKey) || pendingMarkerKey !== pendingStateKey) {
        clearIntent(); hidePages({ restoreStock: true }); return false;
      }
      requestedKey = pendingMarkerKey;
      showMask();
      if (pendingPaint || !connected() || !mount(pendingMarkerKey)) return false;
      history.replaceState(historyWithout(), "", pageMap.get(pendingMarkerKey).route);
      sessionStorage.removeItem(bootstrapStorageKey); requestedKey = null; hideMask(); return true;
    }
    if (requestedRouteKey) {
      requestedKey = requestedRouteKey;
      if (!connected()) return startBootstrap(requestedRouteKey, { push: false });
      if (pendingStateKey && pendingStateKey !== requestedRouteKey) history.replaceState(historyWithout(), "", location.hash);
      if (!mount(requestedRouteKey)) return false;
      if (stateKey()) history.replaceState(historyWithout(), "", location.hash);
      sessionStorage.removeItem(bootstrapStorageKey); requestedKey = null; hideMask(); return true;
    }
    clearIntent(); hidePages({ restoreStock: settingsRoutePattern.test(location.hash) }); return false;
  }
  function reconcilePreferences() {
    const generalSettings = currentPageContent("general");
    if (generalSettings) {
      stockThemeRow(generalSettings)?.setAttribute("hidden", "");
      const inOrder = preferences.generalControls.every((control, index) => control.parentElement === generalSettings && control.previousElementSibling === (index === 0 ? null : preferences.generalControls[index - 1]));
      if (!inOrder) generalSettings.prepend(...preferences.generalControls);
      if (preferences.contextBudgetSettings.parentElement !== generalSettings) generalSettings.append(preferences.contextBudgetSettings);
    } else { for (const control of preferences.generalControls) control.remove(); preferences.contextBudgetSettings.remove(); }
    const displaySettings = currentPageContent("display");
    if (displaySettings) {
      preferences.syncTheme();
      if (preferences.themePreference.parentElement !== displaySettings || preferences.themePreference !== displaySettings.firstElementChild) displaySettings.prepend(preferences.themePreference);
      if (preferences.hoverTipSettings.previousElementSibling !== preferences.themePreference) preferences.themePreference.after(preferences.hoverTipSettings);
      const statsRow = displaySettings.querySelector("#showMessageStats")?.parentElement;
      if (statsRow && statsRow.nextElementSibling !== preferences.costingRow) statsRow.after(preferences.costingRow);
    } else { preferences.costingRow.remove(); preferences.themePreference.remove(); preferences.hoverTipSettings.remove(); }
  }

  // Stock Settings DOM recognition and presentation belong to the Settings shell.
  function reconcileStockPresentation({ settingsCompactWidth, attachSecretToggle, modelSelector, chatImport }) {
    if (location.hash === "#/settings/sampling-penalties") return followRoute(bootstrapRoute);
    const settingsRoute = currentSettingsRoute();
    const settingsContent = settingsRoute ? currentPageContent(settingsRoute) : null;
    const settingsGrid = settingsContent?.parentElement || null;
    const settingsPage = settingsGrid?.parentElement || null;
    const settingsShell = settingsPage?.parentElement || null;
    if (settingsShell) {
      setStockHost(settingsShell.parentElement, settingsShell);
      const sidebar = document.querySelector("aside");
      const mainFrame = sidebar?.parentElement || null;
      const readerEdge = document.querySelector(".local-ui-reader-pane:not([hidden])")?.getBoundingClientRect().left;
      const availableSettingsWidth = Math.max(0, (readerEdge ?? innerWidth) - (sidebar?.getBoundingClientRect().right || 0));
      styleSettingsHost(settingsHost, availableSettingsWidth <= settingsCompactWidth);
      styleSettingsFrame(settingsHost, settingsShell, settingsPage, settingsGrid, settingsContent, mainFrame);
      const enrolSettingsLineItem = createLineEnroller(settingsContent);
      suppressStockControls(settingsContent, settingsRoute);
      const toolsSettings = settingsRoute === "tools";
      if (toolsSettings) reconcileToolsSurface(settingsContent);
      if (settingsRoute === "import-export") reconcileImportExportSurface(settingsContent, chatImport);
      decorateSettingsIcons(settingsContent);
      reconcileChoiceControls(settingsContent, { toolsSettings, enrolSettingsLineItem, ui });
      reconcileScalarControls(settingsContent, { enrolSettingsLineItem, attachSecretToggle });
      reconcileControlDescriptions(settingsContent);
      reconcileParameterDefaults(settingsContent, settingsRoute, modelSelector);
      reconcileSettingsFooter(settingsPage, settingsShell, { alignFooter, ui, general:settingsRoute === "general" ? settingsContent : null });
    }
    reconcile();
  }

  function reconcile() {
    // Stock pushState does not fire hashchange on hosts without the Navigation API.
    if (!window.navigation) trackSettingsEntry();
    reconcileInjected(); reconcilePreferences();
  }
  function open(key) {
    if (!pageMap.has(key)) return false;
    requestedKey = key;
    sessionStorage.setItem(bootstrapStorageKey, marker(key));
    if (!connected()) return startBootstrap(key, { push: true });
    if (location.hash !== pageMap.get(key).route) history.pushState(historyWith(key), "", pageMap.get(key).route);
    return reconcileInjected();
  }
  function setStockHost(host, shell) { settingsHost = host; stockSettingsShell = shell; syncNavigation(); }

  function installStockPersistence() {
    const persistInput = event => {
      // Stock fields may accept input before the presentation pass enrols the pane.
      const control = event.target;
      if (!control?.closest?.('[data-local-ui-right-pane-scroll="true"]')) {
        const route = currentSettingsRoute();
        if (!route || !currentPageContent(route)?.contains(control)) return;
      }
      persistStockControl(control);
    };
    document.addEventListener("input", persistInput);
    document.addEventListener("change", persistInput);
    document.addEventListener("click", (event) => {
      const control = event.target?.closest?.('[role="checkbox"],[role="radio"]');
      if (control) setTimeout(() => persistStockControl(control), 0);
    }, true);
    document.addEventListener("click", (event) => {
      const button = event.target?.closest?.("button");
      if (!button || !settingsRoutePattern.test(location.hash)) return;
      const text = button.textContent.trim();
      if (text === "Reset to Default" && button.closest('[role="alertdialog"]')) setTimeout(() => preferences.resetGeneral(), 0);
      if ((text === "Save settings" || text === ui("common.save")) && button.closest('[data-local-ui-right-pane-footer="true"]')) setTimeout(() => preferences.persistTheme(), 0);
      if (text !== "Save settings" && text !== ui("common.save")) return;
      if (button.closest("dialog[data-local-ui-provider-editor]")) return;
      retainedScrollY = window.scrollY;
      retainNavigationUntil = performance.now() + 2000;
    }, true);
    globalThis.navigation?.addEventListener("navigate", (event) => {
      const destination = new URL(event.destination.url);
      if (performance.now() > retainNavigationUntil || settingsRoutePattern.test(destination.hash)) return;
      retainNavigationUntil = 0;
      if (!event.cancelable) return;
      event.preventDefault();
      setTimeout(() => {
        dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
        requestAnimationFrame(() => requestAnimationFrame(() => scrollTo({ top: retainedScrollY })));
      }, 0);
    });
  }

  const onRoute = () => requestAnimationFrame(reconcile);
  document.addEventListener("click", (event) => { if (event.target.closest?.('a[href^="#/settings/"]')) onRoute(); }, true);
  addEventListener("popstate", onRoute);
  addEventListener("hashchange", onRoute);
  installStockPersistence();
  return Object.freeze({ currentPageContent, reconcile, reconcileStockPresentation, open, setStockHost, isActive: (key) => activeKey === key, isSettingsRoute: (route = location.hash) => settingsRoutePattern.test(route), activeKey: () => activeKey });
}
