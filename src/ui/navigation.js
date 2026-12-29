import { styleChatViewport, styleSidebarState, buildNavigationRow } from "./navigation-markup.js";
import { iconMarkup } from "./icons.js";
import { buildButton, buildMenuButton, buildTextField, dropdownItem } from "./style-central.js";
// The stock sidebar owns both navigation modes. It has no adjustable
// expanded width; resize only the desktop presentation and use its toggle.
function createSidebarDivider(ui) {
  const divider = document.createElement("div");
  divider.className = "mira-divider--resize";
  divider.tabIndex = 0;
  divider.setAttribute("role", "separator");
  divider.setAttribute("aria-orientation", "vertical");
  divider.setAttribute("aria-label", ui("navigation.sidebar"));
  const rail = 48, minimum = 212;
  divider.setAttribute("aria-valuemin", String(rail));
  const maximum = () => Math.min(544, Math.floor(innerWidth / 2));
  let sidebar, preferred, drag;
  const resize = width => {
    const expanded = sidebar.classList.contains("is-expanded");
    const collapse = width < (expanded ? minimum - 48 : minimum - 24);
    if (!collapse) {
      preferred = Math.max(minimum, Math.min(maximum(), Math.round(width)));
      sidebar.style.setProperty("--mira-nav-width", preferred + "px");
    }
    if (collapse === expanded) {
      sidebar.querySelector(expanded ? 'button[aria-label="Collapse navigation"]' : 'button[aria-label="Expand navigation"]')?.click();
    }
  };
  divider.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    // A remote desktop may lose the release event while switching sessions.
    drag?.abort();
    event.preventDefault();
    const bounds = sidebar.getBoundingClientRect();
    drag = {id:event.pointerId, offset:event.clientX - bounds.width, fromRail:bounds.width <= rail};
    // Keep tracking over the reader and native surfaces, even if Chromium
    // releases pointer capture before the pointer button has been lifted.
    const session = new AbortController();
    const options = { capture:true, signal:session.signal };
    const finish = e => {
      if (e.pointerId != null && e.pointerId !== drag?.id) return;
      session.abort();
      sidebar?.removeAttribute("data-resizing");
      drag = null;
    };
    drag.abort = () => finish({});
    window.addEventListener("pointermove", e => {
      if (drag?.id !== e.pointerId) return;
      if (!e.buttons) return finish(e);
      const width = e.clientX - drag.offset;
      // A fresh pull from the icon rail should not need 140px of invisible travel.
      if (drag.fromRail && width >= minimum) drag.fromRail = false;
      resize(drag.fromRail && width >= rail + 24 ? minimum : width);
    }, options);
    window.addEventListener("pointerup", finish, options);
    window.addEventListener("pointercancel", finish, options);
    window.addEventListener("blur", finish, { signal:session.signal });
    if (divider.isConnected) {
      try { divider.setPointerCapture(event.pointerId); }
      catch { /* window listeners still own this drag */ }
    }
    sidebar.toggleAttribute("data-resizing",true);
  });
  divider.addEventListener("keydown", event => {
    const current = sidebar.getBoundingClientRect().width;
    const expanded = sidebar.classList.contains("is-expanded");
    switch (event.key) {
      case "ArrowLeft": resize(current <= minimum ? rail : current - 16); break;
      case "ArrowRight": resize(expanded ? current + 16 : minimum); break;
      case "Home": resize(rail); break;
      case "End": resize(maximum()); break;
      case "Enter": resize(expanded ? rail : preferred || 288); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
  const observer = new ResizeObserver(() => {
    if (!sidebar?.isConnected) return;
    const width = sidebar.getBoundingClientRect().width;
    divider.setAttribute("aria-valuenow", String(Math.round(width)));
    document.documentElement.style.setProperty("--mira-content-left", width + "px");
  });
  return aside => {
    if (sidebar !== aside) {
      observer.disconnect();
      drag?.abort();
      divider.remove();
      sidebar = aside;
      if (aside) {
        aside.id ||= "mira-sidebar";
        divider.setAttribute("aria-controls", aside.id);
        if (preferred) aside.style.setProperty("--mira-nav-width", preferred + "px");
        observer.observe(aside);
      }
    }
    if (aside && matchMedia("(min-width: 768px)").matches) {
      if (divider.parentElement !== aside) aside.append(divider);
    } else if (divider.parentElement) {
      drag?.abort();
      divider.remove();
    }
    divider.setAttribute("aria-valuemax", String(maximum()));
  };
}

// Sidebar presentation and interaction only. Record mutation is supplied by
// domain callbacks, so navigation never becomes a project/persona/source API owner.
export function createNavigation({ ui, vendorDom, configureMenuSurface, positionRowMenu, setNavigationItemActive, sidebarMain, sidebarFooter }) {
  const domainCallbacks = new Map();
  const mountDivider = createSidebarDivider(ui);
  let sidebarDefaultApplied = false;
  const measure = document.createElement("canvas").getContext("2d");
  const titleMeasure = 28;
  const referenceAlphabet = "abcdefghijklmnopqrstuvwxyz";
  const displayTitle = (value, label) => {
    const title = String(value || "").replace(/\s+/g, " ").trim();
    if (!measure || !label?.isConnected) return title;
    const style = getComputedStyle(label); measure.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const limit = measure.measureText(referenceAlphabet).width / referenceAlphabet.length * titleMeasure;
    if (measure.measureText(title).width <= limit) return title;
    const characters = [...title]; let lower = 0; let upper = characters.length;
    while (lower < upper) { const middle = Math.ceil((lower + upper) / 2); if (measure.measureText(characters.slice(0, middle).join("")).width <= limit) lower = middle; else upper = middle - 1; }
    return `${characters.slice(0, lower).join("")}...`;
  };
  const sidebarSuboptionDisplayTitle = displayTitle;
  const createSidebarSuboption = ({ name, onOpen, actions, current = false, threadId = "" }) => {
    const row = buildNavigationRow(); setNavigationItemActive(row, current);
    if (threadId) row.dataset.localUiThreadId = threadId;
    const label = buildButton("", {variant:"sidebarRecord"}); label.textContent = name; label.setAttribute("aria-label", name); queueMicrotask(() => { label.textContent = sidebarSuboptionDisplayTitle(name, label); }); label.addEventListener("click", onOpen);
    const menuButton = buildMenuButton({ surface: "sidebar", label: ui("threads.options", { name }) });
    const menu = document.createElement("div"); menu.className = "local-ui-sidebar-group-menu local-ui-sidebar-record-menu"; menu.setAttribute("role", "menu"); menu.popover = "auto";
    menuButton.popoverTargetElement = menu;
    menu.addEventListener("toggle", () => {
      const open = menu.matches(":popover-open");
      menuButton.setAttribute("aria-expanded",String(open));
      if (open) { closeSidebarMenus(menu); positionRowMenu(menuButton,menu); }
    });
    const menuItem = action => {
      const item = dropdownItem(action.label, { variant: "action" });
      item.disabled = Boolean(action.disabled);
      if (!action.children) {
        item.addEventListener("click", () => { closeSidebarMenus(); action.run(row); });
        return item;
      }
      const submenu = document.createElement("div");
      submenu.className = "local-ui-sidebar-group-menu local-ui-sidebar-record-menu";
      submenu.setAttribute("role", "menu");
      submenu.setAttribute("aria-label", action.label);
      submenu.popover = "auto";
      item.setAttribute("aria-haspopup", "menu");
      item.setAttribute("aria-expanded", "false");
      item.classList.add("local-ui-model-submenu-parent");
      item.popoverTargetElement = submenu;
      submenu.addEventListener("beforetoggle", event => {
        if (event.newState === "open") {
          submenu.replaceChildren(...action.children().map(menuItem));
          configureMenuSurface(submenu);
        }
      });
      submenu.addEventListener("toggle", () => {
        const open = submenu.matches(":popover-open");
        item.setAttribute("aria-expanded", String(open));
        if (!open) return;
        const anchor = item.getBoundingClientRect();
        const bounds = submenu.getBoundingClientRect();
        submenu.style.left = Math.max(4, anchor.right + bounds.width < innerWidth ? anchor.right : anchor.left - bounds.width) + "px";
        submenu.style.top = Math.max(4, Math.min(anchor.top, innerHeight - bounds.height - 4)) + "px";
        submenu.firstElementChild?.focus();
      });
      const group = document.createDocumentFragment();
      group.append(item, submenu);
      return group;
    };
    menu.append(...actions.map(menuItem));
    configureMenuSurface(menu); row.append(label, menuButton, menu); return row;
  };
  const beginManagedRecordRename = ({ row, record, onRename, onComplete, showError }) => {
    const open = row.querySelector(".local-ui-sidebar-record-open"); if (!open || row.querySelector("input")) return;
    const input = buildTextField({variant:"sidebarRename"}); input.value = record.name || record.title; open.replaceWith(input); input.focus(); input.select(); let finished = false;
    const finish = async (save) => { if (finished) return; finished = true; if (save && input.value.trim()) { try { await onRename(input.value); } catch (error) { await showError(error.message); } } onComplete(); };
    input.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); void finish(true); } else if (event.key === "Escape") { event.preventDefault(); void finish(false); } }); input.addEventListener("blur", () => void finish(false), { once: true });
  };
  const registerDomainCallbacks = (kind, callbacks) => domainCallbacks.set(kind, Object.freeze({ ...callbacks }));
  const managedSidebarRecord = ({ kind, record, onOpen, onRename, onDelete, onComplete, showError, extraActions = [], current = false }) => {
    const callbacks = kind ? domainCallbacks.get(kind) : null;
    const rename = onRename || (callbacks ? (value) => callbacks.rename(record, value) : null);
    const remove = onDelete || (callbacks ? () => callbacks.delete(record) : null);
    if (!rename || !remove) throw new Error(`Missing navigation callbacks for ${kind || "managed record"}`);
    return createSidebarSuboption({ name: record.name || record.title, onOpen, current, actions: [{ label: ui("common.rename"), run: (row) => beginManagedRecordRename({ row, record, onRename: rename, onComplete, showError }) }, ...extraActions, { label: ui("common.delete"), run: () => void remove().catch((error) => showError(error.message)) }] });
  };
  // An empty collection creates its first record from its icon, label and rail icon. Until the first render the
  // state is unknown, so the page opens instead of risking a duplicate create.
  const isEmptyCollection = button => button.dataset.rendered === "true" && button.dataset.expandable === "false";
  const enterCollection = (button, openPage, create) => (create && isEmptyCollection(button) ? create : openPage)();
  const syncToggleLabel = button => {
    const railed = button.closest("aside")?.dataset.localUiExpanded === "false";
    const label = button.dataset.expandable === "true" && !railed ? ui("navigation.expand")
      : isEmptyCollection(button) && button.dataset.createLabel ? button.dataset.createLabel : button.dataset.openLabel;
    if (label) button.setAttribute("aria-label", label);
  };
  const setCollectionToggleState = (button, expandable) => { button.dataset.expandable = String(expandable); button.dataset.rendered = "true"; syncToggleLabel(button); if (expandable) { if (!button.hasAttribute("aria-expanded")) button.setAttribute("aria-expanded", "false"); } else button.removeAttribute("aria-expanded"); };
  const setSidebarGroup = (button, open, render) => { const group = button.closest(".local-ui-sidebar-group,.local-ui-all-threads"); const submenu = group?.querySelector(".local-ui-sidebar-submenu,.local-ui-all-thread-list"); if (!submenu) return; render?.(); if (!submenu.childElementCount) return; button.setAttribute("aria-expanded", String(open)); submenu.hidden = !open; };
  const activateCollectionToggle = (button, openPage, render, create) => { if (button.dataset.expandable !== "true") { enterCollection(button, openPage, create); return; } setSidebarGroup(button, button.getAttribute("aria-expanded") !== "true", render); };
  const activateCollectionNavigation = (button, openPage, render, create) => { if (button.closest("aside")?.dataset.localUiExpanded === "false") { enterCollection(button, openPage, create); return; } activateCollectionToggle(button, openPage, render, create); };
  const normalizePrimaryHoverTips = expanded => {
    for (const row of sidebarMain.querySelectorAll(".local-ui-sidebar-primary-row")) {
      const link = row.matches(".local-ui-sidebar-link") ? row : row.querySelector(".local-ui-sidebar-link");
      const icon = row.querySelector(".local-ui-collection-toggle-button") || link;
      const label = link.textContent.trim();
      if (icon === link && icon.getAttribute("aria-label") !== label) icon.setAttribute("aria-label", label);
      if (icon.dataset.rendered) syncToggleLabel(icon);
      if (expanded) {
        delete icon.dataset.localUiTooltip;
        delete icon.dataset.localUiSidebarMainTooltip;
      } else {
        icon.dataset.localUiTooltip = label;
        icon.dataset.localUiSidebarMainTooltip = "true";
      }
    }
    // An expansion can hide the icon before pointerout reaches the old target.
    const tip = document.getElementById("local-ui-sidebar-tooltip");
    if (expanded && tip?.dataset.localUiTooltipCategory === "main" && !tip.hidden) tip.hidden = true;
  };
  const reconcileSidebar = ({ aside, navigationButton, sidebarProjects, configureThreadSections, closeManagementPages, showThreadsOverview, threadsOverviewPage, openRoute, configureSidebarFooterGeometry }) => {
    const expanded = navigationButton.getAttribute("aria-label") === "Collapse navigation"; styleSidebarState(aside, expanded); navigationButton.classList.add("local-ui-sidebar-navigation-button"); navigationButton.dataset.localUiSidebarState = expanded ? "expanded" : "collapsed";
    if (!navigationButton.querySelector(".local-ui-sidebar-navigation-icon")) navigationButton.innerHTML = iconMarkup("expandSidebar", { size:"md", className: "local-ui-sidebar-navigation-icon local-ui-sidebar-navigation-icon--expand" }) + iconMarkup("collapseSidebar", { size:"md", className: "local-ui-sidebar-navigation-icon local-ui-sidebar-navigation-icon--collapse" });
    sidebarProjects.style.setProperty("display", "grid", "important");
    for (const control of aside.querySelectorAll(":is(a,button)")) { if (sidebarMain.contains(control)) continue; const signature = `${control.getAttribute("aria-label") || ""} ${control.getAttribute("href") || ""} ${control.querySelector("svg")?.getAttribute("class") || ""}`; if (/go to start|(?:^|\s)home(?:\s|$)|lucide-(?:zap|bolt)/i.test(signature)) control.classList.add("local-ui-retired-sidebar-brand"); const nav = `${control.textContent || ""} ${control.getAttribute("aria-label") || ""} ${control.getAttribute("title") || ""} ${control.getAttribute("href") || ""}`; if (!control.closest(".local-ui-sidebar-main") && /(?:new[_ ]chat=true|(?:^|\s)new (?:chat|thread)(?:\s|$))/i.test(nav)) control.classList.add("local-ui-stock-sidebar-primary-source"); }
    if (sidebarMain.parentElement !== aside) { let row = navigationButton; while (row.parentElement && row.parentElement !== aside) row = row.parentElement; row.insertAdjacentElement("afterend", sidebarMain); }
    configureThreadSections(aside);
    const footerControls = [{ key: "search", label: ui("navigation.search"), icon: iconMarkup("search"), activate: () => { showThreadsOverview(); requestAnimationFrame(() => { const search = threadsOverviewPage.querySelector(".local-ui-project-search"); search.hidden = false; search.querySelector("input").focus(); }); } }, { key: "mcp" }, { key: "settings", label: ui("common.settings").replace(/…$/, ""), icon: iconMarkup("gear"), activate: () => openRoute("#/settings/general") }];
    for (const { key, label, icon, activate } of footerControls) { const sources = [...aside.querySelectorAll(":is(a,button)")].filter((control) => !sidebarMain.contains(control) && !control.closest('[data-local-ui-sidebar-footer="true"]') && vendorDom.matchesStockSidebarFooterControl(control, key)); for (const source of sources) source.parentElement?.classList.add("local-ui-stock-sidebar-footer-source"); if (key === "mcp") continue; if (sidebarFooter.querySelector(`[data-local-ui-sidebar-footer-item="${key}"]`)) continue; const proxy = buildButton("", {variant:"sidebarLink"}); proxy.dataset.localUiSidebarFooterItem = key; const labelNode = document.createElement("span"); labelNode.className = "mira-nav-row__caption"; labelNode.textContent = label; proxy.innerHTML = icon; proxy.append(labelNode); proxy.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); activate(); }); sidebarFooter.append(proxy); }
    for (const duplicate of aside.querySelectorAll(":scope > .local-ui-sidebar-settings-bottom")) if (duplicate !== sidebarFooter) duplicate.remove(); if (sidebarFooter.parentElement !== aside) aside.append(sidebarFooter); configureSidebarFooterGeometry(); normalizePrimaryHoverTips(expanded);
  };
  const reconcileFrame = ({ chatTabs, aboutPage, managementPages, reconcile, bindTranscriptScroller, hasExportableContent, exportButton }) => {
    const chatScreen = document.querySelector(".chat-screen");
    const aside = document.querySelector("aside");
    const navigationButton = [...document.querySelectorAll("button:not(.mira-menubar__navigation)")].find((button) => ["Expand navigation", "Collapse navigation"].includes(button.getAttribute("aria-label")));
    mountDivider(aside);
    if (!aside || navigationButton) {
      const contentLeft = `${Math.max(0, aside?.getBoundingClientRect().width ?? 0)}px`;
      document.documentElement.style.setProperty("--mira-content-left", contentLeft);
      aboutPage.style.left = "var(--mira-content-left)";
      for (const page of managementPages) page.style.left = "var(--mira-content-left)";
    }
    if (!aside) {
      document.documentElement.style.removeProperty("--mira-sidebar-surface");
      chatTabs.style.removeProperty("--mira-sidebar-background");
    }
    if (aside && navigationButton) {
      aside.parentElement.dataset.localUiMainFrame = "true";
      if (chatScreen?.parentElement) styleChatViewport(chatScreen.parentElement);
      // A transitioning colour can be sampled at any opacity. The collapsed
      // sidebar reuses this value, so carry forward the vendor's final colour.
      const transition = aside.getAnimations().find(animation => animation.transitionProperty === "background-color");
      const sidebarBackground = transition?.effect?.getKeyframes().at(-1)?.backgroundColor
        ?? getComputedStyle(aside).backgroundColor;
      if (["transparent", "rgba(0, 0, 0, 0)"].includes(sidebarBackground)) chatTabs.style.removeProperty("--mira-sidebar-background");
      else {
        document.documentElement.style.setProperty("--mira-sidebar-surface", sidebarBackground);
        chatTabs.style.setProperty("--mira-sidebar-background", aside.matches(".mira-page--dark,.mira-page--light") || chatScreen?.parentElement?.matches(".mira-page--dark,.mira-page--light") ? "var(--mira-color-surface-inset)" : sidebarBackground);
      }
      if (!sidebarDefaultApplied) {
        sidebarDefaultApplied = true;
        if (matchMedia("(min-width: 768px)").matches && navigationButton.getAttribute("aria-label") === "Expand navigation") {
          setTimeout(() => { navigationButton.click(); setTimeout(reconcile, 250); }, 0);
        }
      }
      for (const newChatLink of aside.querySelectorAll('a[href*="new_chat=true"]')) newChatLink.classList.add("local-ui-stock-sidebar-primary-source");
    }
    if (chatScreen) {
      if (chatTabs.parentElement !== chatScreen) {
        const editor = chatTabs.nextElementSibling;
        chatScreen.prepend(chatTabs);
        if (editor?.matches("[data-heading-editor]")) chatTabs.after(editor);
      }
      chatTabs.style.setProperty("--mira-chat-pane-background", getComputedStyle(chatScreen.parentElement || document.body).backgroundColor);
      const chatScroller = chatScreen.parentElement;
      bindTranscriptScroller(chatScroller);
    }
    const empty = !hasExportableContent();
    exportButton.disabled = empty;
    exportButton.setAttribute("aria-disabled", String(empty));
    exportButton.dataset.localUiEmpty = String(empty);
    exportButton.dataset.localUiRoundel = "true";
    return { aside, navigationButton, chatScreen };
  };
  function renderCollections(collections, onComplete, showError) {
    const lists = collections.map(({toggle, kind}) =>
      toggle.closest(".local-ui-sidebar-group").querySelector(".local-ui-" + kind + "-submenu"));
    for (const list of lists) list.replaceChildren();
    for (const [index, collection] of collections.entries()) {
      for (const record of collection.records()) {
        const onOpen = () => collection.open(record);
        lists[index].append(managedSidebarRecord({
          kind: collection.kind, record, onOpen, current: collection.current(record),
          onRename: null, onDelete: null, onComplete, showError,
          extraActions: collection.actions?.(record, onOpen) || []
        }));
      }
    }
    for (const list of lists) {
      const toggle = list.closest(".local-ui-sidebar-group").querySelector(".local-ui-collection-toggle-button");
      const expandable = list.childElementCount > 0;
      setCollectionToggleState(toggle, expandable);
      if (!expandable) list.hidden = true;
    }
  }

  function wireCollectionLinks(collections, closeMenus, render) {
    for (const {toggle, link, open, create, createLabel} of collections) {
      toggle.dataset.createLabel = createLabel;
      syncToggleLabel(toggle);
      toggle.addEventListener("click", () => {
        closeMenus();
        activateCollectionNavigation(toggle, open, render, create);
      });
      link.addEventListener("click", () => {
        closeMenus();
        enterCollection(toggle, open, create);
      });
    }
  }
  return { wireCollectionLinks, renderCollections, displayTitle, createSidebarSuboption, beginManagedRecordRename, managedSidebarRecord, registerDomainCallbacks, setCollectionToggleState, setSidebarGroup, activateCollectionToggle, activateCollectionNavigation, reconcileSidebar, reconcileFrame, normalizePrimaryHoverTips };
}

export {createSidebarElements} from "./navigation-markup.js";

export function closeSidebarMenus(except = null) {
  for (const popup of document.querySelectorAll("aside .local-ui-sidebar-group-menu")) {
    if (popup === except) continue;
    if (popup.hasAttribute("popover") && popup.popover !== "manual") popup.hidePopover();
    else popup.hidden = true;
    popup.parentElement.querySelector(".local-ui-sidebar-group-menu-button,.local-ui-sidebar-suboption-menu-button")?.setAttribute("aria-expanded", "false");
  }
}
function toggleSidebarMenu(button, popup) {
  const open = popup.hidden;
  closeSidebarMenus(open ? popup : null);
  popup.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
}

export function wireSidebarMenus(sidebarProjects, openByKind) {
  for (const button of sidebarProjects.querySelectorAll(".local-ui-sidebar-group-menu-button")) button.addEventListener("click", (event) => {
    event.stopPropagation();
    const popup = button.parentElement.querySelector(".local-ui-sidebar-group-menu");
    toggleSidebarMenu(button, popup);
  });
  for (const [kind, open] of Object.entries(openByKind)) {
    sidebarProjects.querySelector(`[data-add="${kind}"]`).addEventListener("click", () => {
      closeSidebarMenus();
      open();
    });
  }
  document.addEventListener("pointerdown", (event) => { if (!event.target.closest?.(".local-ui-sidebar-group-heading,.local-ui-sidebar-suboption")) closeSidebarMenus(); });
}

export function createSidebarFooterGeometry(sidebarFooter) {
  let sidebarFooterObserver = null;
  let observedSidebarFooter = null;
  function alignRightPaneFooter() {
    const footer = document.querySelector('[data-local-ui-right-pane-footer="true"]');
    if (!footer || !sidebarFooter.isConnected || !footer.getClientRects().length) return;
    const previousOffset = Number.parseFloat(footer.style.getPropertyValue("--mira-right-pane-footer-offset")) || 0;
    const naturalTop = footer.getBoundingClientRect().top - previousOffset;
    const targetOffset = Math.round((sidebarFooter.getBoundingClientRect().top - naturalTop) * 100) / 100;
    if (Math.abs(previousOffset - targetOffset) < 0.1) return;
    footer.style.setProperty("--mira-right-pane-footer-offset", `${targetOffset}px`);
  }
  function configureSidebarFooterGeometry() {
    if (observedSidebarFooter !== sidebarFooter) {
      sidebarFooterObserver?.disconnect();
      observedSidebarFooter = sidebarFooter;
      sidebarFooterObserver = new ResizeObserver(() => {
        document.documentElement.style.setProperty("--mira-sidebar-footer-height", `${Math.ceil(sidebarFooter.getBoundingClientRect().height)}px`);
        requestAnimationFrame(alignRightPaneFooter);
      });
      sidebarFooterObserver.observe(sidebarFooter);
    }
    document.documentElement.style.setProperty("--mira-sidebar-footer-height", `${Math.ceil(sidebarFooter.getBoundingClientRect().height)}px`);
  }
  return {alignRightPaneFooter, configureSidebarFooterGeometry};
}

const createLabelKeys = {portfolio:"overview.newPortfolio", persona:"overview.newPersona", library:"overview.newSharedSource"};

export function mountSidebarCollections({
  navigationUi, collections, collectionOverviews, sections, projectDialog, projectsUi, userProjects,
  openProjectPage, openPortfolioMembership, showAppMessage, ui, knowledgeUi, projectOperations, personaOperations
}) {
  navigationUi.registerDomainCallbacks("project", projectOperations);
  navigationUi.registerDomainCallbacks("persona", personaOperations);
  navigationUi.registerDomainCallbacks("portfolio", knowledgeUi.actions.portfolio);
  navigationUi.registerDomainCallbacks("library", knowledgeUi.actions.library);

  function renderSidebarManagers() {
    navigationUi.renderCollections([
      collections.portfolio,
      {
        kind:"project", toggle:sections.projects.toggle, records:userProjects, open:openProjectPage,
        current:record => !projectDialog.hidden && record.id === projectsUi.currentId(),
        actions:record => [{label:ui("project.addToPortfolio"), run:() => openPortfolioMembership(record)}]
      },
      collections.persona, collections.library
    ], renderSidebarManagers, showAppMessage);
  }

  function bindCollectionLinks({sidebarProjects, showProjectSettings, showProjectsOverview, showCollectionOverview, bindNewThread}) {
    wireSidebarMenus(sidebarProjects, {
      project:showProjectSettings, persona:collections.persona.create, library:collections.library.create, portfolio:collections.portfolio.create
    });
    bindNewThread();
    navigationUi.wireCollectionLinks([
      {toggle:sections.projects.toggle, link:sections.projects.link, open:showProjectsOverview, create:showProjectSettings, createLabel:ui("project.new")},
      ...collectionOverviews.map(config => ({toggle:config.toggle, link:config.button, open:() => showCollectionOverview(config),
        create:config.create, createLabel:ui(createLabelKeys[config.kind])}))
    ], closeSidebarMenus, renderSidebarManagers);
  }
  return {renderSidebarManagers, bindCollectionLinks};
}
