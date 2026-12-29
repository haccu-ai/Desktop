import { openEmptyThread } from "./vendor-dom.js";
import { createThreadSidebar } from "./threads.js";
import { createPageHistory, followRoute } from "./page-history.js";

export function createMountedHistory({
  seamPage,restoreSeam,
  shellBar, ui, configureMenuSurface, positionRowMenu,
  allThreadRecords, managementCoordinator, collectionOverviews, projectsUi,
  showCollectionOverview, pages, showThreadsOverview, personaManageDialog, personasUi,
  renderPersonaManager, showManagementPage, personasPageLink, knowledgeDialog, knowledgeUi,
  projectEditor, portfolioMembershipDialog, workspace, threadSettingsPage, aboutUi, threadReportsPage, openReport
}) {
  const {projectsOverviewPage, threadsOverviewPage, personasOverviewPage, librariesOverviewPage, portfoliosOverviewPage} = pages;
  const {projectDialog, projectDetailsPage} = projectEditor;
  const {projectPresentation, showProjectSettings, openPortfolioMembership, openThreadSettingsById} = workspace;
  const {showOverview: showProjectsOverview} = projectPresentation;
  const {renderManager: renderKnowledgeManager} = knowledgeUi;
  const {page: aboutPage} = aboutUi;
  return createPageHistory({
    bar:shellBar, ui, configureMenuSurface, positionRowMenu,
    home: () => {
      managementCoordinator.leave();
      // Management pages overlay the composer. Leave its DOM and draft alone.
      if (location.hash.startsWith("#/chat/") || !location.hash || location.hash === "#/") {
        document.dispatchEvent(new CustomEvent("mira-home-thread", {cancelable:true, detail:location.hash}));
        return;
      }
      // Settings unloads the stock chat store. Its native history still has
      // the route of the last mounted composer, including an unsent draft.
      const nav = window.navigation;
      const previous = nav?.entries().slice(0, nav.currentEntry.index).findLast(entry => {
        if (!entry.url) return false;
        const url = new URL(entry.url);
        return url.origin === location.origin && url.pathname === location.pathname &&
          /^(?:#\/(?:chat\/[^/?#]+)?)?$/.test(url.hash);
      });
      const route = (previous && new URL(previous.url).hash) || "#/";
      if (!document.dispatchEvent(new CustomEvent("mira-home-thread", {cancelable:true, detail:route}))) return;
      followRoute(route);
    },
    routeLabel: () => {
      const [, section, slug] = location.hash.split("/");
      if (section === "chat" && slug) return allThreadRecords().find(record => record.id === slug)?.name || ui("threads.chat");
      if (section === "settings" && slug === "models") return ui("modelProviders.settings");
      return (slug || section || "").replace(/[-_]/g," ").replace(/^./, c => c.toUpperCase()) || ui("navigation.newChat");
    },
    restore: entry => {
      managementCoordinator.close();
      if (!entry) return;
      const target = document.getElementById(entry.page);
      if (target && target === seamPage) return restoreSeam(entry);
      const config = collectionOverviews.find(item => item.page === target);
      const project = projectsUi.find(entry.id);
      if (config) showCollectionOverview(config);
      else if (target === projectsOverviewPage) showProjectsOverview();
      else if (target === threadsOverviewPage) showThreadsOverview(document.querySelector(".local-ui-threads-page-link"));
      else if (target === personaManageDialog && entry.id && !personasUi.find(entry.id)) showCollectionOverview(collectionOverviews.find(item => item.page === personasOverviewPage));
      else if (target === personaManageDialog) { renderPersonaManager(entry.id); showManagementPage(target, personasPageLink); }
      else if (target === knowledgeDialog && entry.id && !knowledgeUi.find(entry.kind,entry.id)) showCollectionOverview(collectionOverviews.find(item => item.page === (entry.kind === "libraries" ? librariesOverviewPage : portfoliosOverviewPage)));
      else if (target === knowledgeDialog) { renderKnowledgeManager(entry.kind, entry.id); showManagementPage(target); }
      else if ([projectDetailsPage, portfolioMembershipDialog, projectDialog].includes(target) && entry.id && !project) showProjectsOverview();
      else if (target === projectDialog) showProjectSettings(project, null, entry.composerActive);
      else if (target === projectDetailsPage && project) projectPresentation.showDetails(project);
      else if (target === portfolioMembershipDialog && project) openPortfolioMembership(project);
      else if (target === threadReportsPage) void openReport(entry.id);
      else if (target === threadSettingsPage) openThreadSettingsById(entry.id,entry.title);
      else if (target === aboutPage) void aboutUi.showPage(entry.id,entry.title);
    }
  });
}

// Thinking lays out its own reply. Its disclosure state and optional price
// line cannot mount shell controls; unrelated mutations in the same batch can.
function needsShellPass(change) {
  const {target} = change;
  if (change.type === "attributes") {
    const current = target.getAttribute(change.attributeName);
    if (change.oldValue === current) return false;
    if (change.attributeName !== "class" || !target.matches(".chat-message-assistant")) return true;
    // classList.toggle also normalises duplicate class names in the stock markup.
    const previous = new Set((change.oldValue || "").split(/\s+/).filter(Boolean));
    const token = "local-ui-show-activity";
    const expanded = target.classList.contains(token);
    if (expanded) previous.add(token);
    else previous.delete(token);
    return previous.size !== target.classList.length || [...previous].some(name => !target.classList.contains(name));
  }
  const isPriceLine = node => node.nodeType === 1 && node.hasAttribute("data-mira-cost");
  const changed = [...change.addedNodes, ...change.removedNodes];
  return !changed.every(isPriceLine) || !target.closest?.(".chat-message-assistant");
}

function observeMountedControls(reconcileUi) {
  let scheduled = false;
  function schedule(settle = false) {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      controlsObserver.takeRecords(); // This pass is about to read the live DOM.
      reconcileUi();
      // Do not let the shell's own synchronous styling enqueue the shell again.
      // Newly inserted controls may need one mounting pass. Later stock renders
      // and user changes still arrive through the observer normally.
      const ownWrites = controlsObserver.takeRecords();
      if (!settle && ownWrites.some(change => [...change.addedNodes].some(node => node.nodeType === 1))) schedule(true);
    });
  }
  const controlsObserver = new MutationObserver(changes => {
    if (changes.some(needsShellPass)) schedule();
  });
  controlsObserver.observe(document.body, {childList:true, subtree:true, attributes:true, attributeOldValue:true, attributeFilter:["aria-label","aria-current","class","title"]});
  controlsObserver.observe(document.documentElement, {attributes:true, attributeOldValue:true, attributeFilter:["class","data-theme","style"]});
  window.addEventListener("resize", () => schedule());
  setTimeout(() => schedule(), 500);
}

export function createSidebarRoutes({projectsUi, closeManagementPages, refreshProjectOptions, isSettingsRoute, getHistory, hasFirstPrompt}) {
  function prepareNewThread() {
    projectsUi.setCurrentId("general");
    closeManagementPages();
    refreshProjectOptions();
  }

  function openRoute(route) {
    if (route.startsWith("#/settings") && !isSettingsRoute()) {
      const id = location.hash.match(/^#\/chat\/([^/]+)$/)?.[1];
      const composer = document.querySelector("form.conversation-chat-form textarea");
      getHistory()?.rememberDraft(Boolean(composer && !composer.value && (!id || !hasFirstPrompt(id)) && !document.querySelector(".chat-message-user .chat-message-user-bubble")));
    }
    closeManagementPages();
    followRoute(route);
  }

  function bindNewThread(sidebarNewThread) {
    sidebarNewThread.addEventListener("click", async () => {
      if (isSettingsRoute() && await getHistory()?.returnToDraft()) return;
      prepareNewThread();
      await openEmptyThread();
    });
  }
  return {prepareNewThread, bindNewThread, openRoute};
}

export function mountThreadSidebar({
  isSeam,showSeamsOverview,
  openReport, threadProjectActions, allThreadRecords, threadsUi, activeConversationRow,
  threadNavigation, requestThreadDeletion, openThreadSettingsById, navigationUi,
  renderSidebarManagers, showThreadsOverview, sidebarMain, ui, uiHtml, readThreadSnapshot,
  sidebarProjects, closeManagementPages, threadsOverviewPage, openRoute, configureSidebarFooterGeometry
}) {
  const threadSidebarUi = createThreadSidebar({openReport,isSeam,showSeamsOverview,
    projectActions: threadProjectActions,
    allRecords: allThreadRecords, threadRecordDate:threadsUi.threadRecordDate, activeConversationRow,
    openConversationId:threadNavigation.openConversationId, requestThreadDeletion, beginStoredRename: threadNavigation.beginStoredThreadRename,
    openSettings: openThreadSettingsById, createSidebarSuboption: navigationUi.createSidebarSuboption,
    setCollectionToggleState: navigationUi.setCollectionToggleState,
    activateCollectionNavigation: (button, open) => navigationUi.activateCollectionNavigation(button, open, renderSidebarManagers), showThreadsOverview,
    sidebarMain, ui, uiHtml, state: threadsUi, readThreadSnapshot
  });
  const {configureThreadSections} = threadSidebarUi;
  function reconcileSidebar(aside, navigationButton) {
    return navigationUi.reconcileSidebar({
      aside, navigationButton, sidebarProjects, configureThreadSections,
      closeManagementPages, showThreadsOverview, threadsOverviewPage,
      openRoute,
      configureSidebarFooterGeometry
    });
  }

  return {...threadSidebarUi, reconcileSidebar};
}

export function createMountLifecycle(bootstrap) {
  const progress = step => bootstrap?.progress(step);
  function ready(reconcileUi) {
    observeMountedControls(reconcileUi);
    if (!document.getElementById("local-ui-controls")) throw new Error("Mira UI controls did not mount");
    progress("controls-reconciled");
    bootstrap?.ready();
  }
  function begin(mount) {
    const start = () => { void mount().catch(error => {
      console.error("Mira UI bootstrap failed", error);
      bootstrap?.failed();
    }); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, {once:true});
    else start();
  }
  return {progress, ready, begin};
}
