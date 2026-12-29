import { paneThemes } from "./pane-theme.js";
import { originalTitle } from "./tooltip-title.js";
import { preferredGeometry } from "./reader-window.js";
import { styleChatLayout } from "./navigation-markup.js";
import { styleMenuBar } from "./control-action-menu.js";
import { buildNotice } from "./control-notice.js";
import { buttonMarkup, enrolMenuTriggers } from "./style-central.js";
import { managedToolGroups } from "./ui-constants.js";
import {installSearchVerification} from "./search-verification.js";
// Application chrome and window-shell policy. Domain controllers provide page
// and navigation callbacks; this controller never owns their records or APIs.
export function createWindowGeometrySaver({ api, currentGeometry }) {
  let lastWindowGeometry = "";
  async function save() {
    const geometry = currentGeometry();
    const signature = JSON.stringify(geometry);
    if (signature === lastWindowGeometry || geometry.width < 640 || geometry.height < 600) return;
    lastWindowGeometry = signature;
    try {
      await api("/_runtime/window-state", { method: "PUT", headers: { "content-type": "application/json" }, body: signature, keepalive: true });
    } catch { lastWindowGeometry = ""; }
  }
  return Object.freeze({ save });
}

export function createShell({ googleSignin, api, ui, uiHtml, productName, productWindowTitle, runtimeInfo, setNavigationItemActive, showAppMessage }) {
  const titleElement = document.querySelector("title");
  document.title = productWindowTitle;
  if (titleElement) new MutationObserver(() => {
    if (document.title !== productWindowTitle) document.title = productWindowTitle;
  }).observe(titleElement, { childList: true, characterData: true, subtree: true });

  const shellBar = document.createElement("header");
  styleMenuBar(shellBar);
  shellBar.id = "local-ui-shellbar";
  shellBar.innerHTML = `<div class="local-ui-file-menu">${buttonMarkup(uiHtml("common.file"), {variant:"fileMenu", attributes:{"aria-haspopup":"menu","aria-expanded":"false"}})}<div class="local-ui-file-popup" role="menu" hidden>${buttonMarkup(uiHtml("shell.googleSignin"), {variant:"googleSignIn", attributes:{"role":"menuitem"}})}${buttonMarkup(uiHtml("shell.exit"), {variant:"exit", attributes:{"role":"menuitem"}})}</div></div>`;
  const fileButton = shellBar.querySelector(".local-ui-file-button");
  const filePopup = shellBar.querySelector(".local-ui-file-popup");
  const exitButton = shellBar.querySelector(".local-ui-exit");
  installSearchVerification({ api, ui, showAppMessage });
  let about = null;

  const closeFileMenu = () => { filePopup.hidden = true; fileButton.setAttribute("aria-expanded", "false"); };
  fileButton.addEventListener("click", () => {
    const open = filePopup.hidden;
    filePopup.hidden = !open;
    fileButton.setAttribute("aria-expanded", String(open));
    about?.closeMenu();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!shellBar.querySelector(".local-ui-file-menu").contains(event.target)) closeFileMenu();
  });
  shellBar.querySelector(".local-ui-google-signin").addEventListener("click", async () => {
    closeFileMenu();
    await googleSignin();
  });
  exitButton.addEventListener("click", async () => {
    exitButton.disabled = true;
    exitButton.textContent = ui("shell.closing");
    try {
      await api("/_runtime/exit", { method: "POST", headers: { "x-ui-action": "exit" } });
      window.close();
    } catch (error) {
      exitButton.disabled = false;
      exitButton.textContent = ui("shell.exit");
      await showAppMessage(ui("errors.close", { productName, error: error.message }));
    }
  });

  let windowGeometryTimer = null;
  const currentWindowGeometry = () => preferredGeometry({ x: Math.round(window.screenX), y: Math.round(window.screenY), width: Math.round(window.outerWidth), height: Math.round(window.outerHeight) });
  const windowGeometrySaver = createWindowGeometrySaver({ api, currentGeometry: currentWindowGeometry });
  const saveWindowGeometry = () => windowGeometrySaver.save();
  const scheduleWindowGeometrySave = () => { clearTimeout(windowGeometryTimer); windowGeometryTimer = setTimeout(saveWindowGeometry, 350); };
  if (!new URLSearchParams(location.search).has("app_window_fallback")) {
    window.addEventListener("resize", scheduleWindowGeometrySave);
    window.addEventListener("pagehide", () => {
      const geometry = currentWindowGeometry();
      if (geometry.width >= 640 && geometry.height >= 600) navigator.sendBeacon("/_runtime/window-state", new Blob([JSON.stringify(geometry)], { type: "application/json" }));
    });
    setInterval(saveWindowGeometry, 2000);
    scheduleWindowGeometrySave();
  }

  const installFallbackNotices = () => {
    if (runtimeInfo?.browserOrigin?.temporary) {
      const notice = buildNotice({id:"local-ui-origin-notice", position:"top"});
      const usual = runtimeInfo.browserOrigin.usualPort ? `:${runtimeInfo.browserOrigin.usualPort}` : "";
      notice.innerHTML = `<p><strong>${uiHtml("shell.temporaryHeading", { productName })}</strong> ${uiHtml("shell.temporaryDetail", { productName, usualPort: usual })}</p>${buttonMarkup("×", {variant:"dismiss", attributes:{"aria-label":ui("shell.dismissTemporary")}})}`;
      notice.querySelector("button").addEventListener("click", () => notice.remove()); document.body.append(notice);
    }
    if (new URLSearchParams(location.search).get("app_window_fallback") === "1") {
      const notice = buildNotice({id:"local-ui-shell-notice", position:"top"});
      notice.innerHTML = `<p>${uiHtml("shell.browserFallback", { productName })}</p>${buttonMarkup("×", {variant:"dismiss", attributes:{"aria-label":ui("shell.dismissBrowser")}})}`;
      notice.querySelector("button").addEventListener("click", () => notice.remove()); document.body.append(notice);
    }
  };
  const createManagementCoordinator = ({ pages, aboutPage, sections, getHistory, cancelReport, projectDialog, personaManageDialog, personaForm, knowledgeDialog, knowledgeForm, projectCreateForm, currentProjectId }) => {
    const pageIdentity = page => {
      if (page.dataset.seamKind) return {kind:page.dataset.seamKind,id:page.dataset.seamId};
      if (page === personaManageDialog) return { id: personaForm.elements.id.value };
      if (page === knowledgeDialog) return { id: knowledgeForm.elements.id.value, kind: knowledgeForm.elements.kind.value };
      if (page === projectDialog) return { id: projectCreateForm.hidden ? currentProjectId() : "" };
      return { id: page.dataset.projectId || page.dataset.conversationId || "" };
    };
    const navigationButtons = () => [sections.projects.link, sections.portfolios.link, sections.personas.link, sections.libraries.link, document.querySelector(".local-ui-threads-page-link")];
    const afterClose = () => {
      for (const button of [sections.projects.toggle, sections.personas.toggle, sections.libraries.toggle, sections.portfolios.toggle]) {
        for (const item of button.closest(".local-ui-sidebar-group").querySelectorAll(".local-ui-sidebar-submenu [aria-current]")) setNavigationItemActive(item, false);
      }
    };
    for (const page of pages) {
      const pageShell = page.firstElementChild;
      pageShell?.classList.add("mira-page__shell", "local-ui-right-pane-shell");
      for (const header of pageShell?.querySelectorAll(":scope>.local-ui-model-heading,:scope>header") || []) header.classList.add("local-ui-right-pane-header");
    }
    const close = () => {
      for (const page of pages) page.hidden = true;
      aboutPage.hidden = true;
      delete document.documentElement.dataset.localUiProjectComposer;
      for (const button of navigationButtons()) setNavigationItemActive(button, false);
      afterClose();
    };
    const show = (page, navigationButton = null) => { close(); page.hidden = false; page.scrollTop = 0; setNavigationItemActive(navigationButton, true); };
    function leave() {
      cancelReport();
      close();
      const previous = getHistory()?.currentPage();
      if (previous) queueMicrotask(() => {
        const history = getHistory();
        if (history?.currentPage() === previous && aboutPage.hidden && pages.every(page => page.hidden)) history.visit(null);
      });
    }
    function visit(page, navigationButton = null, composerActive = false) {
      if (page !== projectDialog) cancelReport();
      show(page, navigationButton);
      const title = page.querySelector("h1,h2")?.textContent.trim() || page.getAttribute("aria-label") || page.id;
      const { id, kind = "" } = pageIdentity(page);
      getHistory()?.visit({page:page.id, id, kind, title, composerActive});
    }
    return { close, leave, visit, pages };
  };
  function reconcileStockChrome({ composer }) {
    // The product already renders its frozen project-aware tab strip.
    for (const tabs of document.querySelectorAll('nav[aria-label="Open conversations"]')) tabs.style.display = "none";
    for (const heading of document.querySelectorAll("h1")) {
      const message = heading.nextElementSibling;
      if (heading.textContent.trim() === "Hello there" && /type a message|upload files to get started/i.test(message?.textContent || "")) heading.parentElement.remove();
    }
    for (const button of document.querySelectorAll("button")) {
      if (button.closest("aside,dialog,#local-ui-controls,.local-ui-chat-tabs") || composer?.contains(button)) continue;
      const label = `${button.getAttribute("aria-label") || ""} ${originalTitle(button)}`.trim();
      if (/^(?:new|start)(?: a)? chat$/i.test(label)) button.style.display = "none";
    }
    for (const button of document.querySelectorAll(".chat-message-assistant .info button")) {
      if (button.querySelector("svg.lucide-whole-word,svg.lucide-clock")) {
        button.style.display = "none";
        button.dataset.localUiHiddenResponseStat = "true";
      }
    }
  }
  function bindPageDismissal({ accessUi, accessMenu, aboutUi, managementPages, closeManagementPages }) {
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]:modal, .local-ui-history-menu:popover-open, .local-ui-sidebar-record-menu:popover-open, #local-ui-colour-picker[open], #local-ui-message-dialog[open]")) return;
      if (accessMenu.matches(":popover-open")) accessUi.hide();
      else if (!aboutUi.popup.hidden) {
        aboutUi.popup.hidden = true;
        aboutUi.button.setAttribute("aria-expanded", "false");
      } else if (!aboutUi.page.hidden || managementPages.some(page => !page.hidden)) closeManagementPages();
    });
    aboutUi.installStorageNotice();
    installFallbackNotices();
  }
  return { refreshThemes:paneThemes(ui,shellBar), shellBar, filePopup, closeFileMenu, setAboutController: (value) => { about = value; shellBar.append(value.menu); }, bindPageDismissal, createManagementCoordinator, enforceTitle: () => { if (document.title !== productWindowTitle) document.title = productWindowTitle; }, reconcileStockChrome };
}

export {installDraftNavigationGuard} from "./draft-navigation-guard.js";

export {mountCollectionOverviews, createAreaPages} from "./area-overviews.js";

export async function loadInitialCollections({api, projectsUi, personasUi, productName, bootstrapProgress}) {
  let initialKnowledgeData = { libraries: [], portfolios: [] };
  try {
    const projectData = await api("/_runtime/projects");
    projectsUi.setList(projectData.projects || []);
    projectsUi.setMemberships(projectData.chats || {});
  } catch (error) {
    console.warn(`${productName} projects unavailable`, error);
  } finally { bootstrapProgress("projects"); }
  try {
    const personaData = await api("/_runtime/personas");
    personasUi.setList(personaData.personas || []);
    personasUi.setAssignments(personaData.chats || {});
  } catch (error) {
    console.warn(`${productName} personas unavailable`, error);
  } finally { bootstrapProgress("personas"); }
  try {
    const knowledgeData = await api("/_runtime/knowledge");
    initialKnowledgeData = knowledgeData;
  } catch (error) {
    console.warn(`${productName} shared knowledge unavailable`, error);
  } finally { bootstrapProgress("knowledge"); }
  return initialKnowledgeData;
}

export function createFrameReconciler({
  shellUi, settings, mcpPermissionsUi, productName, uiHtml, enrolRightPane, preferencesUi,
  configureMenuSurface, navigationUi, chatTabs, aboutPage, managementPages, responseViewUi,
  hasExportableContent, leaveSelectionMode, exportButton, reconcileThreads, conversationModelView, settingsShellUi,
  reconcileComposer, reconcileSidebar, modelSelectorUi, modelFullName, exportSelectionMode,
  scheduleSelectionSync, renderChatTabs
}) {
  return function reconcileUi() {
    const chatRoute = location.hash === "" || location.hash === "#/" || /^#\/chat(?:\/|$)/.test(location.hash);
    styleChatLayout(document.documentElement, chatRoute);
    shellUi.enforceTitle();
    settings.reconcileStockControls();
    mcpPermissionsUi.reconcileServerPage({
      productName,
      uiHtml,
      managedToolGroups
    });
    enrolRightPane(document);
    preferencesUi.applyHoverTips();
    preferencesUi.applySpellCheck();
    preferencesUi.syncDateFormat();
    mcpPermissionsUi.reconcile();
    enrolMenuTriggers(document);
    for (const menu of document.querySelectorAll('[role="menu"],[role="listbox"],[data-slot="select-content"],[data-slot="dropdown-menu-content"],[data-slot="context-menu-content"]')) configureMenuSurface(menu);
    const { aside, navigationButton } = navigationUi.reconcileFrame({
      chatTabs,
      aboutPage,
      managementPages,
      reconcile: reconcileUi,
      bindTranscriptScroller: responseViewUi.bindTranscriptScroller,
      hasExportableContent,
      exportButton
    });
    const activeId = reconcileThreads(aside, navigationButton);
    const modelResolution = conversationModelView.reconcile(activeId, settingsShellUi.isSettingsRoute());
    settings.refreshVisibleCapabilities();
    preferencesUi.budgetTargetChanged();
    const { composer } = reconcileComposer(modelResolution);
    if (aside && navigationButton) reconcileSidebar(aside, navigationButton);
    shellUi.refreshThemes();
    shellUi.reconcileStockChrome({ composer });
    responseViewUi.reconcilePresentation({
      modelSelector: modelSelectorUi,
      preferences: preferencesUi,
      modelFullName,
      composer
    });
    if (exportSelectionMode() && exportButton.disabled) leaveSelectionMode();
    scheduleSelectionSync();
    preferencesUi.applyHoverTips();
    renderChatTabs();
    responseViewUi.syncResponseAnchor();
  };
}
