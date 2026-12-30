import { createSavedWorkspace } from "./saved-workspace.js";
import { projectReviewData } from "./project-review-data.js";
import { openReaderSource } from "./reader-pane.js";
import {installGoogleSearchSetup} from "./google-search-setup.js";
import { createChatTabStrip } from "./navigation-markup.js";
import { createSeamSurface, browserExtension } from "./seam-surface.js";
import {createSeamPage,mountCodeSeam} from "./seam-pages.js";
import {isCodingTranscript} from "./seam-membership.js";
import { createSeamCatalog } from "./seam-catalog.js";
import { bindTurnObservers } from "./turn-observers.js";
import { createConversationModelView, createPromptModelSelector } from "./conversation-model-view.js";
import { readUiConfiguration, readStoredObject, projectStorageKey, personaStorageKey, chatTabsStorageKey, sourceRemoveConfirmationStorageKey } from "./ui-constants.js";
import { createExportButton } from "./export-controls.js";
import { mountProjectWorkspace } from "./project-workspace.js";
import { createApi } from "./api.js";
import { createAccessController } from "./access.js";
import { createCopy } from "./copy.js";
import { createPromptSelectorSurfaces, createMountedComposer } from "./composer.js";
import { mountConversationExports, mountReportExports } from "./exports.js";
import { wireEditorSurfaces, installProviderFailureDialog, createAppModal, createDialogs, createMessageDialog } from "./dialogs.js";
import { createMenus } from "./menus.js";
import { createPortfolioMembershipSurface, createKnowledgeEditorSurface, createKnowledge } from "./knowledge.js";
import { createMcpPermissions } from "./mcp-permissions.js";
import { applyInitialTheme } from "./preferences.js";
import { createReasoningSelector } from "./reasoning-selector.js";
import { createResponseView } from "./response-view.js";
import { mountThreadSidebar, createMountedHistory, createSidebarRoutes, createMountLifecycle } from "./mounted-navigation.js";
import { createAbout } from "./about.js";
import { mountAttachments } from "./attachments.js";
import { createSidebarFooterGeometry, createSidebarElements, createNavigation } from "./navigation.js";
import { configureReplyActions, revisionTurn } from "./reply-actions.js";
import { createConferenceControls, createPersonaEditorSurface, createPersonas, createPersonaPresentation } from "./personas.js";
import { createProjectEditorSurfaces, wireProjectCreation, createProjectNavigation, createProjects, createProjectSourceStaging } from "./projects.js";
import { listActions } from "./list-actions.js";
import { createSources } from "./sources.js";
import { mountCollectionOverviews, createAreaPages, loadInitialCollections, installDraftNavigationGuard, createFrameReconciler, createShell } from "./shell.js";
import { createSettingsPages } from "./settings-composition.js";
import { setNavigationItemActive } from "./settings-shell.js";
import { installStyleCentral, measureListGutter } from "./style-central.js";
import { createThreadDeletion } from "./thread-deletion.js";
import { createThreadOverview } from "./thread-overview.js";
import { createThreadSettingsSurface, createThreads, mountThreadRecords, mountThreadNavigation } from "./threads.js";
import { createVendorDom, visibleChatId } from "./vendor-dom.js";

export async function start(dependencies) {
  document.documentElement.setAttribute("writingsuggestions", "false");
  const { earlyBridge } = dependencies;
  const {progress:bootstrapProgress, ready, begin} = createMountLifecycle(globalThis.__localUiBootstrap);

  const { uiText, managedToolNames, managedHostToolNames, managedServerId, productName, productWindowTitle } = readUiConfiguration();
  const { ui, uiHtml } = createCopy(uiText);
  const vendorDom = createVendorDom();
  const menuControls = createMenus({ ui });
  const { configureMenuSurface, createHouseSelect, syncHouseSelectAdapters, wirePromptPopover, configureEllipsisTrigger, positionRowMenu, wireAreaActions } = menuControls;
  applyInitialTheme();
  const projectsUi = createProjects({ storageKey: projectStorageKey, initialProjectId: localStorage.getItem(projectStorageKey) || "general" });
  const personasUi = createPersonas({ storageKey: personaStorageKey, initialSelections: readStoredObject(personaStorageKey) });
  const {current: currentProject, userRecords: userProjects, idsForConversation: threadProjectIds} = projectsUi;
  let showAppMessage = async (text) => { console.error(text); };
  let accessUi;
  let modelSelectorUi;
  let modelProvidersUi;
  let reasoningSelectorUi;
  let preferencesUi;
  let settingsShellUi;
  let exportsUi;
  let notifyManagedPermissionCards = () => {};
  let conversationModelView;
  let requestReconcile = () => {};
  const threadsUi = createThreads({ storageKey: chatTabsStorageKey, initialTabs: readStoredObject(chatTabsStorageKey) });
  const visibleConversationId = () => visibleChatId() || threadsUi.activeId();
  const managedConversationId = () => threadsUi.activeId() || earlyBridge?.getLatestCompletionConversationId?.() || "";
  let enterProjectConversation;
  const originalFetch = earlyBridge?.originalFetch || window.fetch.bind(window);
  const api = createApi(originalFetch);
  const seams = createSeamCatalog(api);
  bindTurnObservers({seams,
    enterProjectConversation: id => enterProjectConversation?.(id),
    earlyBridge, threadsUi, projectsUi, personasUi,
    model: () => modelSelectorUi, reasoning: () => reasoningSelectorUi,
    access: () => accessUi, getApi: () => api, requestReconcile: () => requestReconcile()
  });
  earlyBridge?.subscribeManagedCalls(() => notifyManagedPermissionCards());
  const attachmentsUi = mountAttachments({ api, ui, showAppMessage: text => showAppMessage(text) });

  async function addControls() {
    if (document.getElementById("local-ui-controls")) return;
    bootstrapProgress("dom-ready");
    const records = mountThreadRecords({state:threadsUi, vendorDom, ui});
    const {allThreadRecords, conversationTitle, readThreadSnapshot} = records;
    void readThreadSnapshot({catalogueOnly:true});
    const initialKnowledgeData = await loadInitialCollections({api, projectsUi, personasUi, productName, bootstrapProgress});
    modelSelectorUi = createPromptModelSelector({
      api, ui, uiHtml, productName, createHouseSelect, createAppModal, configureMenuSurface,
      providers: () => modelProvidersUi, openModelProvidersSettings: () => settingsShellUi?.open("models"),
      showModelSetupRequiredMessage: reason => dialogs.requestModelConnection(reason),
      showAppMessage: (...args) => showAppMessage(...args),
      clearPersonaSelection: id => personaPresentation.applySelection([], id),
      setReasoningResolution: value => reasoningSelectorUi?.setResolution(value),
      invalidateSnapshot: () => conversationModelView?.invalidateSnapshot(),
      requestLayout: () => requestReconcile(), onBootstrapProgress: bootstrapProgress
    });
    const { modelMenu, modelSubmenu, modelDialog, modelLoading, hasConfiguredModel, modelFullName, openModelMenu, openModelProvidersPage, showModelSetupRequired } = modelSelectorUi;
    const runtimeInfo = await modelSelectorUi.hydrate();
    if (runtimeInfo?.uiAssetRevision) document.documentElement.dataset.localUiAssetRevision = runtimeInfo.uiAssetRevision;
    if (!projectsUi.has(projectsUi.currentId())) projectsUi.setCurrentId(projectsUi.list()[0]?.id || "general", { persist: false });

    const {controls, reasoningMenu, personaMenu} = createPromptSelectorSurfaces(ui);
    const personaManageDialog = createPersonaEditorSurface(uiHtml, ui);

    const knowledgeDialog = createKnowledgeEditorSurface(uiHtml, ui);

    let pageHistory;
    const aboutUi = createAbout({ recordPage: page => pageHistory?.visit(page), api, fetchText: originalFetch, ui, uiHtml, productName, closeManagementPages: () => closeManagementPages() });
    const { page: aboutPage, popup: aboutPopup } = aboutUi;

    const {sidebarProjects, sidebarMain, sidebarNewThread, sidebarFooter, sidebarTooltip, sections} = createSidebarElements(ui, uiHtml);
    const {alignRightPaneFooter, configureSidebarFooterGeometry} = createSidebarFooterGeometry(sidebarFooter);
    const navigationUi = createNavigation({ ui, vendorDom, configureEllipsisTrigger, configureMenuSurface, positionRowMenu, setNavigationItemActive, sidebarMain, sidebarFooter });

    const pages = createAreaPages({ui, uiHtml, createHouseSelect});
    const {projectsOverviewPage, portfoliosOverviewPage, personasOverviewPage, librariesOverviewPage, threadsOverviewPage} = pages;

    const projectEditor = createProjectEditorSurfaces(uiHtml, ui);
    const {projectDetailsPage, projectDialog} = projectEditor;
    const threadSettingsPage = createThreadSettingsSurface(uiHtml);

    accessUi = createAccessController({ ui, uiHtml, api, showError: (...args) => showAppMessage(...args), confirmFullAccess: (...args) => confirmFullAccess(...args), wirePromptPopover });
    const signIn = installGoogleSearchSetup({api, ui, showAppMessage:(...args) => showAppMessage(...args)});
    const googleSignin = async () => {
      try { await signIn(); } catch (error) { await showAppMessage(error.message); }
    };
    const settings = createSettingsPages({
      seams,
      googleSignin,
      access: accessUi,
      api, ui, uiHtml, productName, createHouseSelect, syncHouseSelectAdapters, configureMenuSurface, positionRowMenu,
      modelSelectorUi, sidebarTooltip, alignRightPaneFooter, showAppMessage: (...args) => showAppMessage(...args), reconcileUi,
      createAppModal, openMessageDialog: (...args) => openMessageDialog(...args),
      onDateFormatChanged: () => { if (!projectsOverviewPage.hidden) workspace.projectPresentation.renderOverview(); }
    });
    ({ modelProvidersUi, settingsShellUi, preferencesUi } = settings);
    const { enrolRightPaneElement, enrolRightPane } = settings.styleCentral;

    const portfolioMembershipDialog = createPortfolioMembershipSurface(uiHtml);

    const messageDialog = createMessageDialog(ui);
    const shellUi = createShell({ googleSignin, api, ui, uiHtml, productName, productWindowTitle, runtimeInfo, setNavigationItemActive, showAppMessage: (...args) => showAppMessage(...args) });
    shellUi.setAboutController(aboutUi);
    const { shellBar, filePopup } = shellUi;
    const chatTabs = createChatTabStrip(ui);
    const exportButton = createExportButton(ui);
    const { button: accessButton, menu: accessMenu } = accessUi;

    const threadReportsPage = document.createElement("section");
    threadReportsPage.id = "local-ui-thread-reports";
    threadReportsPage.setAttribute("aria-label", "Reports");
    threadReportsPage.className = "mira-page local-ui-management-page";
    threadReportsPage.hidden = true;
    const threadReports = document.createElement("div");
    threadReports.className = "mira-page__shell local-ui-report-pane";
    threadReportsPage.append(threadReports);
    const projectReports = projectDialog.querySelector('[data-project-target="reports"]');
    const review = projectReviewData({shareReader:(...args)=>reportSession.shareReader(...args),api,readThreadSnapshot,allThreadRecords,threadProjectIds,projectDialog,
      currentProject:projectsUi.current, openConversation:(...args)=>openConversationId(...args),
      selectSection:(...args)=>selectProjectSection(...args),
      showAppMessage:message=>showAppMessage(message)});
    const {reportSession, openReport, exportFormatDialog, archiveDialog, selectionBar} = mountReportExports({
      ...review, personas:()=>personasUi.list().map(({id,title,revision})=>({id,name:title,revision})), ui, uiHtml, createHouseSelect, userProjects, api, projectReports, readThreadSnapshot, allThreadRecords, threadProjectIds,
      exports: () => exportsUi, activeConversationRow,
      chatModel(id) {
        if (!id || threadsUi.activeId() !== id) return modelSelectorUi.primaryIdentity();
        const project = projectsUi.currentId();
        const {personaIds} = personaDots.capture(personasUi.activeIds(project));
        return personasUi.turnModels(project, modelSelectorUi.currentResolution().identity, personaIds).modelIdentity;
      },
      openThreadPane: id => {
        threadReportsPage.dataset.conversationId = id;
        threadReports.replaceChildren();
        showManagementPage(threadReportsPage);
        return threadReports;
      },
      closeThreadPane: closeManagementPages,
      selectProjectSection: (...args) => selectProjectSection(...args), showAppMessage: message => showAppMessage(message)
    });

    const style = installStyleCentral();

    const reasoningButton = controls.querySelector("#local-ui-reasoning-button");
    const projectCreateForm = projectDialog.querySelector(".local-ui-project-create");
    const projectSourceStaging = createProjectSourceStaging({ form: projectCreateForm, renderStagedRow: (...args) => sourcesUi.createStagedRow(...args) });
    const personaButton = controls.querySelector(".local-ui-persona");
    const {personaDots, budgets, connectTurnSelection} = createConferenceControls({
      personaButton, ui, activeChat:threadsUi.activeId, currentProject:projectsUi.currentId,
      personas:personasUi, selectedPersonas, notify:() => {
        reasoningSelectorUi?.syncRoster();
        globalThis.__miraBrowserSourceBridge.notifyComposer();
      }
    });
    installProviderFailureDialog({api, personas:personasUi, selector:modelSelectorUi, createHouseSelect});
    configureReplyActions({projectIds:threadProjectIds, personas:personasUi, currentProject:projectsUi.currentId, error:text=>showAppMessage(text),
      async assign(id,projectIds) {
        const result = await api(`/_runtime/chats/${encodeURIComponent(id)}/projects`,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({projectIds})});
        projectsUi.recordSubmissionMembership(id, result.projectIds);
      } });
    connectTurnSelection(revisionTurn);
    const { personaForm, knowledgeForm } = wireEditorSurfaces({
      personaManageDialog, knowledgeDialog, projectCreateForm, projectDetailsPage, sidebarProjects,
      projectDialog, modelDialog, exportFormatDialog, configureMenuSurface
    });

    const dialogs = createDialogs({ messageDialog, ui, sourceFiletypeList: attachmentsUi.sourceFiletypeList, sourceRemoveConfirmationStorageKey, openModelProvidersPage, needsInitialModel: modelSelectorUi.needsInitialModel, browseForModel: () => modelSelectorUi.browseForModel() });
    const { openMessageDialog, showInvalidSourceDialog, confirmSourceRemoval, confirmManagedDeletion, confirmFullAccess } = dialogs;

    showAppMessage = dialogs.showAppMessage;
    const actions = listActions({createHouseSelect,openMessageDialog,showAppMessage,ui});
    const sourcesUi = createSources({ actions, openSelectedSources:(...args) => exportsUi.openSelectedSources(...args), openReaderSource, sourceScope(url) {
      const [, , kind, id] = url.split("/");
      const ids = kind === "projects" ? [id] : knowledgeUi.find(kind,id)?.projectIds || [];
      const persona = kind === "personas";
      return {
        projects: persona ? null : userProjects().filter(project => ids.includes(project.id)).map(project => project.name),
        project: kind === "projects", personaId: persona ? id : null,
        contains: thread => persona || threadProjectIds(thread).some(key => ids.includes(key))
      };
    }, readThreadSnapshot, allThreadRecords, formatDate: value => formatProjectDate(value),
    api, ui, configureEllipsisTrigger, configureMenuSurface, positionRowMenu, showAppMessage: (text) => showAppMessage(text), confirmSourceRemoval, attachments: attachmentsUi, showInvalidSourceDialog });

    const clearPendingProjectSources = () => projectSourceStaging.clear();

    for (const menu of [reasoningMenu, personaMenu, accessMenu]) configureMenuSurface(menu);
    for (const menu of [modelMenu, modelSubmenu]) configureMenuSurface(menu, "scroll");
    for (const menu of [filePopup, aboutPopup]) configureMenuSurface(menu, "menubar");

    const sidebarRoutes = createSidebarRoutes({
      projectsUi, closeManagementPages, refreshProjectOptions,
      isSettingsRoute: () => settingsShellUi.isSettingsRoute(), getHistory: () => pageHistory,
      hasFirstPrompt: id => threadsUi.firstPrompts.has(id)
    });
    const threadNavigation = mountThreadNavigation({
      state:threadsUi, vendorDom, projects:projectsUi, chatTabs, ui, uiHtml, prepareNewThread:sidebarRoutes.prepareNewThread,
      closeManagementPages, threadInProject, spellCheckEnabled:() => preferencesUi.spellCheckEnabled(),
      showAppMessage:text => showAppMessage(text), clearDraftLease:() => modelSelectorUi?.clearDraftModelLease(),
      recordRename:(id, name) => earlyBridge?.recordConversationRename?.(id, name),
      renderSidebar:renderAllThreadSidebar, renderOverview:renderThreadsOverview,
      isOverviewVisible:() => !threadsOverviewPage.hidden, displayTitle:navigationUi.displayTitle
    });
    const {openConversationId, rememberChatTab, renderChatTabs, beginInlineRename, beginStoredThreadRename} = threadNavigation;
    function activeConversationRow() { return threadNavigation.activeConversationRow(); }


    function threadInProject(id, projectId) { return threadProjectIds(id).includes(projectId); }
    function selectedPersonas() {
      return personasUi.selected(projectsUi.currentId());
    }
    const seamPage=createSeamPage(uiHtml);
    const managementPages = [seamPage,projectsOverviewPage, portfoliosOverviewPage, personasOverviewPage, librariesOverviewPage, threadsOverviewPage, projectDetailsPage, projectDialog, personaManageDialog, knowledgeDialog, threadSettingsPage, threadReportsPage, portfolioMembershipDialog];
    const managementCoordinator = shellUi.createManagementCoordinator({
      pages: managementPages, aboutPage, getHistory: () => pageHistory,
      cancelReport: reportSession.cancel, projectDialog,
      sections, personaManageDialog, personaForm, knowledgeDialog, knowledgeForm,
      projectCreateForm, currentProjectId: () => projectsUi.currentId()
    });
    let refreshSeamMenu = () => {};
    function closeManagementPages() { managementCoordinator.leave(); refreshSeamMenu(); }
    enterProjectConversation = id => {
      if (id === projectsUi.currentId() && document.documentElement.dataset.localUiProjectComposer === "true") closeManagementPages();
    };
    function showManagementPage(page, navigationButton, composerActive) {
      managementCoordinator.visit(page, navigationButton, composerActive);
      refreshSeamMenu();
    }
    const openProject = id => {
      const project = userProjects().find(row => row.id === id);
      if (project) return openProjectPage(project);
    };
    const savedWorkspace = createSavedWorkspace({
      api, ui, readThreadSnapshot, allThreadRecords, threadProjectIds, openConversation:openConversationId,
      openProject, reportSession, showAppMessage, findProject:id=>userProjects().find(row=>row.id===id), currentProject,
      resolveThreadProject(id) {
        const memberships = threadProjectIds(id);
        const current = projectsUi.currentId();
        return projectsUi.draftProject(id) || (memberships.includes(current) ? current : memberships[0] || "general");
      }
    });
    const knowledgeUi = createKnowledge({
      openProject, savedWorkspace,
      api, ui, uiHtml, form: knowledgeForm, dialog: knowledgeDialog, sources: sourcesUi,
      userProjects, enrolRightPaneElement, showManagementPage, closeManagementPages, confirmManagedDeletion, showAppMessage,
      pageLinkFor: (kind) => kind === "libraries" ? sections.libraries.link : sections.portfolios.link,
      markNewItemDraftPristine, refreshProjectOptions
    });
    knowledgeUi.setData(initialKnowledgeData);
    const stagedPanels = new Map();
    stagedPanels.set(knowledgeForm, knowledgeUi.sourcePanel);
    const {renderManager:renderKnowledgeManager} = knowledgeUi;

    function restoreComposerContext(id) {
      const project = projectsUi.currentId();
      const assignment = personasUi.assignment(id, project);
      personasUi.setActiveIds(project, assignment?.personaIds || (assignment?.personaId ? [assignment.personaId] : []));
    }
    const {openProjectPage, threadProjectActions} = createProjectNavigation({
      projectsUi, showProjectSettings, reconcileUi, api, showAppMessage,
      prepareComposer(id, fresh) {
        restoreComposerContext(id);
        if (fresh) modelSelectorUi.usePrimaryModel(id);
      },
      afterMembershipChange: () => { renderProjectThreads(); renderSidebarManagers(); }
    });

    const markDraft = installDraftNavigationGuard({
      projectCreateForm, projectDialog, personaForm, personaManageDialog,
      knowledgeForm, knowledgeDialog, messageDialog, projectSourceStaging,
      clearPendingProjectSources, closeManagementPages, openMessageDialog, ui, stagedPanels
    });
    function markNewItemDraftPristine(form) { markDraft(form); }

    const formatProjectDate = value => workspace.projectPresentation.formatDate(value);

    const {collections, collectionOverviews, renderAreaOverview, showCollectionOverview, closeCollectionCardMenus, openPersonaImport} = mountCollectionOverviews({
      pages, sections, knowledgeUi, personasUi, knowledgeDialog, knowledgeForm, personaManageDialog, personaForm,
      ui, wireAreaActions, formatProjectDate, configureMenuSurface, openArchiveDialog, showAppMessage, enrolRightPane,
      showManagementPage, renderKnowledgeManager, renderPersonaManager: id => renderPersonaManager(id), api,
      projectsUi, refreshProjectOptions, showProjectSettings, openPageExport: settings.openPageExport, openPageImport: settings.openPageImport,
      deletePersona: record => personaRecordOperations.delete(record)
    });

    function openArchiveDialog(kind, record, share) { return exportsUi.openArchiveDialog(kind, record, share); }
    const deletion = createThreadDeletion({vendorDom, threadsUi, ui, showAppMessage, readThreadSnapshot, renderChatTabs});
    const requestThreadDeletion = deletion.request;
    const threadsOverviewUi = createThreadOverview({
      allRecords: allThreadRecords, threadRecordDate:threadsUi.threadRecordDate, openConversationId, requestThreadDeletion,
      beginStoredRename: beginStoredThreadRename, openSettings: openThreadSettingsById,
      threadsOverviewPage, ui, formatProjectDate, configureEllipsisTrigger,
      configureMenuSurface, positionRowMenu, closeCollectionCardMenus,
      enrolRightPane, readThreadSnapshot, showManagementPage, wireAreaActions, openPageExport: settings.openPageExport, openPageImport: settings.openPageImport,
      showAppMessage: (text) => showAppMessage(text)
    });
    function renderThreadsOverview(snapshot) { return threadsOverviewUi.renderThreadsOverview(snapshot); }
    function showThreadsOverview(button) { return threadsOverviewUi.showThreadsOverview(button); }

    const workspace = mountProjectWorkspace({ actions, removeConfirmed:deletion.removeConfirmed,
      onBuildReport:review.onBuildReport,
      projectsUi, personasUi, api, ui, pages, projectEditor, portfolioMembershipDialog, threadSettingsPage,
      sections, navigationUi, collections, collectionOverviews, knowledgeUi, personaDots, menuControls, styleCentral:settings.styleCentral,
      showManagementPage, closeManagementPages, confirmManagedDeletion, showAppMessage, openProjectPage,
      openArchiveDialog, dateFormat:preferencesUi.dateFormat, allThreadRecords, readThreadSnapshot, firstPrompts:threadsUi.firstPrompts,
      threadInProject, openConversationId, activeConversationRow, chatMessageElements,
      openExportFormat:(...args) => exportsUi.openExportFormat(...args), enterSelectionMode, conversationTitle, reportSession,
      onSourceSection:active => active ? projectSourcesPoller.refresh() : projectSourcesPoller.stop(),
      projectCreateForm, clearPendingProjectSources, markNewItemDraftPristine, renderAreaOverview
    });
    const {personaRecordOperations, wireEditorMenu, renderSidebarManagers, bindCollectionLinks, renderProjectThreads,
      openThreadSettings, openPortfolioMembership, selectProjectSection, renderProjectCreateChoices} = workspace;
    function refreshProjectOptions() { return workspace.refreshProjectOptions(); }
    function showProjectSettings(...args) { return workspace.showProjectSettings(...args); }
    function openThreadSettingsById(...args) { return workspace.openThreadSettingsById(...args); }

    reasoningSelectorUi = createReasoningSelector({
      api, ui, showAppMessage, menu: reasoningMenu, trigger: reasoningButton, configureMenuSurface,
      wirePromptPopover, hasConfiguredModel
    });
    void reasoningSelectorUi.refresh();

    const coding = createSeamSurface({api,catalog:seams,access:accessUi,activeId:visibleConversationId,
      isImported:id=>isCodingTranscript(threadsUi.metadataFor(id)),
      ensureFolder:(id,valid)=>codeSeam.ensureFolder(id,valid),
      styleCentral:settings.styleCentral,extension:browserExtension,reconcile:()=>requestReconcile(),
      notify:error=>showAppMessage(error?.message==="MIRA_CODESEAM_UNBOUND"
        ?"Choose a folder for this workspace to view code."
        :"Check that the workspace folder is available and that Shield allows access.")});
    const codeSeam=mountCodeSeam({page:seamPage,confirmManagedDeletion,api,ui,uiHtml,catalog:seams,coding,
      restoreComposerContext,inConversation:()=>aboutPage.hidden&&managementPages.every(page=>page.hidden),
      sidebarProjects,navigationUi,prepareNewThread:sidebarRoutes.prepareNewThread,
      openCodingImport:settings.openCodingImport,showManagementPage,savedWorkspace,actions,
      allThreadRecords,readThreadSnapshot,openConversationId,styleCentral:settings.styleCentral,
      configureMenuSurface,positionRowMenu,showAppMessage,reportSession,
      openExportFormat:(...args)=>exportsUi.openExportFormat(...args)});
    refreshSeamMenu = codeSeam.refreshMenu;
    bindCollectionLinks({
      sidebarProjects, showProjectSettings, showProjectsOverview:workspace.projectPresentation.showOverview, showCollectionOverview,
      bindNewThread:() => sidebarRoutes.bindNewThread(sidebarNewThread)
    });
    wireProjectCreation({
      projectCreateForm, projectDialog, ui, api, projectSourceStaging, projectsUi, knowledgeUi,
      threadProjectIds, refreshProjectOptions, clearPendingProjectSources, openProjectPage, showProjectSettings
    });

    const personaPresentation = createPersonaPresentation({
      openMessageDialog, savedWorkspace, sources:sourcesUi,
      selector:modelSelectorUi, providers:modelProvidersUi,
      budgets, openPersonaImport, state: personasUi, projects: projectsUi, api, ui, menu: personaMenu, trigger: personaButton,
      form: personaForm, dialog: personaManageDialog, onRosterChange: personaDots.retain, activeConversationRow, createHouseSelect, configureMenuSurface,
      wirePromptPopover, showManagementPage, markNewItemDraftPristine,
      refresh: refreshProjectOptions, showAppMessage
    });
    const { renderManager: renderPersonaManager } = personaPresentation;
    stagedPanels.set(personaForm, personaPresentation.sourcePanel);
    personaPresentation.start();
    document.addEventListener("mira-new-thread", ({detail:id}) => {
      projectsUi.forgetDraft(id);
      modelSelectorUi.usePrimaryModel(id);
      void personaPresentation.applySelection([], id);
    });
    wireEditorMenu(personaManageDialog, personaForm, renderPersonaManager, showAppMessage);
    for (const button of projectDialog.querySelectorAll("[data-knowledge]")) button.addEventListener("click", () => knowledgeUi.openManager(button.dataset.knowledge));
    knowledgeUi.start();

    const mcpPermissionsUi = createMcpPermissions({ earlyBridge, vendorDom, managedHostToolNames, managedToolNames, managedConversationId, managedServerId, getAccessMode: () => accessUi.currentMode(), api, ui });
    notifyManagedPermissionCards = mcpPermissionsUi.reconcile;
    accessUi.refresh();
    void accessUi.publishToHost();
    exportsUi = mountConversationExports({
      threadReportRoute:{openReport,closeThreadPane:closeManagementPages},
      createHouseSelect,
      api, ui, exportButton, threadsUi, threadNavigation, exportFormatDialog, archiveDialog, selectionBar,
      projectsUi, knowledgeUi, allThreadRecords, readThreadSnapshot, enrolRightPaneElement, showAppMessage
    });
    function chatMessageElements() { return exportsUi.chatMessageElements(); }
    function enterSelectionMode() { return exportsUi.enterSelectionMode(); }
    const {scheduleSelectionSync, isSelectionMode:exportSelectionMode} = exportsUi;

    const projectSourcesPoller = sourcesUi.wireProjectSources({
      projectDialog, projectCreateForm, currentProject, projectSourceStaging,
      loadingHtml: `<p>${uiHtml("common.loading")}</p>`
    });

    shellUi.bindPageDismissal({ accessUi, accessMenu, aboutUi, managementPages, closeManagementPages });

    const threadSidebar = mountThreadSidebar({
      isSeam:(id,metadata)=>Boolean(seams.membership(id))||isCodingTranscript(metadata), showSeamsOverview:codeSeam.showRecent,
      openReport, threadProjectActions, allThreadRecords, threadsUi, activeConversationRow,
      threadNavigation, requestThreadDeletion, openThreadSettingsById, navigationUi,
      renderSidebarManagers, showThreadsOverview, sidebarMain, ui, uiHtml, readThreadSnapshot,
      sidebarProjects, closeManagementPages, threadsOverviewPage, openRoute:sidebarRoutes.openRoute, configureSidebarFooterGeometry
    });
    const {configureThreadSections, reconcileSidebar} = threadSidebar;
    seams.subscribe(()=>renderAllThreadSidebar());
    function renderAllThreadSidebar(snapshot) { return threadSidebar.renderAllThreadSidebar(snapshot); }

    conversationModelView = createConversationModelView({
      modelSelectorUi, threadsUi,
      setReasoningResolution: resolution => reasoningSelectorUi?.setResolution(resolution),
      requestLayout: () => reconcileUi()
    });
    const responseViewUi = createResponseView({ ui, chatTabs, costingSetting:preferencesUi.costingSetting, getActiveConversationId: visibleConversationId });
    const reconcileComposer = createMountedComposer({
      coding,
      openSpeechSettings: settings.openSpeechSettings,
      vendorDom, ui, modelSelectorUi, responseViewUi, hasConfiguredModel, showModelSetupRequired,
      closeManagementPages, showAppMessage, controls, exportButton, accessButton, modelMenu, attachmentsUi, openModelMenu
    });
    responseViewUi.bindRegeneration();
    const reconcileThreads = threadsUi.bindMountedRows({
      onConversationChange: () => {
        const id = threadsUi.activeId();
        if (id) {
          const scope = projectsUi.currentId();
          const project = projectsUi.draftProject(id) || (threadInProject(id, scope) ? scope : "general");
          if (project !== scope) projectsUi.setCurrentId(project);
          restoreComposerContext(id);
        }
        personaDots.render();
      }, onDraft: () => modelSelectorUi.armDraftModelLease(),
      refreshDeletion: () => deletion.refreshRemoved(), activeConversationRow, earlyBridge, vendorDom,
      threadProjectIds, projects: projectsUi, closeManagementPages, rememberChatTab,
      personas: personasUi, refreshProjectOptions, renderChatTabs, ui, configureEllipsisTrigger, beginInlineRename,
      openThreadSettings, configureMenuSurface, accessButton, configureThreadSections, projectDialog, renderProjectThreads
    });
    conversationModelView.bindDraftNavigation();
    const renderMountedFrame = createFrameReconciler({
      shellUi, settings, mcpPermissionsUi, productName, uiHtml, enrolRightPane, preferencesUi,
      configureMenuSurface, navigationUi, chatTabs, aboutPage, managementPages, responseViewUi,
      hasExportableContent:exportsUi.hasExportableContent, leaveSelectionMode:exportsUi.leaveSelectionMode, exportButton, reconcileThreads, conversationModelView, settingsShellUi,
      reconcileComposer, reconcileSidebar:(...args)=>{refreshSeamMenu();return reconcileSidebar(...args)}, modelSelectorUi, modelFullName, exportSelectionMode,
      scheduleSelectionSync, renderChatTabs
    });
    function reconcileUi() { return renderMountedFrame(); }

    refreshProjectOptions();
    document.head.append(style);
    measureListGutter();
    document.body.append(seamPage, shellBar, chatTabs, controls, reasoningMenu, personaMenu, modelMenu, modelSubmenu, exportButton, accessButton, projectsOverviewPage, portfoliosOverviewPage, personasOverviewPage, librariesOverviewPage, threadsOverviewPage, projectDetailsPage, projectDialog, threadSettingsPage, threadReportsPage, modelDialog, modelLoading, personaManageDialog, knowledgeDialog, messageDialog, accessMenu, portfolioMembershipDialog, exportFormatDialog, archiveDialog, selectionBar, sidebarTooltip, aboutPage);
    modelSelectorUi.showLoadingDialog();
    pageHistory = createMountedHistory({
      seamPage,restoreSeam:codeSeam.restore,
      shellBar, ui, configureMenuSurface, positionRowMenu,
      allThreadRecords, managementCoordinator, collectionOverviews, projectsUi,
      showCollectionOverview, pages, showThreadsOverview, personaManageDialog, personasUi,
      renderPersonaManager, showManagementPage, personasPageLink:sections.personas.link, knowledgeDialog,
      knowledgeUi, projectEditor, portfolioMembershipDialog, workspace, threadSettingsPage, aboutUi, threadReportsPage, openReport
    });
    pageHistory.resume();
    records.bindViews({threadsOverviewPage, projectDialog, projectCreateForm, renderThreadsOverview,
      renderProjectCreateChoices, renderAllThreadSidebar, reconcileUi});
    requestReconcile = reconcileUi;
    reconcileUi();
    ready(reconcileUi);
    const graphicsDecision = await earlyBridge.startupGraphicsDecision;
    if (await modelSelectorUi.needsRestoreChoice(graphicsDecision)) {
      void dialogs.promptForInitialModel();
      return;
    }
    dialogs.offerInitialModel({
      openedFreshDraft: earlyBridge.openedFreshDraft, activeConversationRow, hasPrompt: id => threadsUi.firstPrompts.has(id)
    });
  }

  begin(addControls);
}
