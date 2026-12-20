import { wireManagementTitleMenu } from "./management-title-menu.js";
import { dropdownItem } from "./style-central.js";
import { annotateHeading } from "./annotation-hosts.js";
import { openReaderThread } from "./reader-pane.js";
import { createProjectPresentation, refreshProjectViews } from "./projects.js";
import { createPersonaRecordOperations } from "./personas.js";
import { mountSidebarCollections } from "./navigation.js";
import { mountProjectPanes, mountProjectThreads } from "./project-thread-list.js";
import { wirePortfolioMembership } from "./knowledge.js";
import { setNavigationItemActive } from "./settings-shell.js";

export function mountProjectWorkspace({ actions, removeConfirmed,
  onBuildReport,
  projectsUi, personasUi, api, ui, pages, projectEditor, portfolioMembershipDialog, threadSettingsPage,
  sections, navigationUi, collections, collectionOverviews, knowledgeUi, personaDots, menuControls, styleCentral,
  showManagementPage, closeManagementPages, confirmManagedDeletion, showAppMessage, openProjectPage,
  openArchiveDialog, dateFormat, allThreadRecords, readThreadSnapshot, firstPrompts, threadInProject,
  openConversationId, activeConversationRow, chatMessageElements, openExportFormat, enterSelectionMode,
  conversationTitle, reportSession, onSourceSection, projectCreateForm, clearPendingProjectSources,
  markNewItemDraftPristine, renderAreaOverview
}) {
  const {projectsOverviewPage} = pages;
  const {projectDialog, projectDetailsPage} = projectEditor;
  const {configureEllipsisTrigger, configureMenuSurface, positionRowMenu} = menuControls;
  const {enrolRightPane, createRightPaneElement, enrolRightPaneElement} = styleCentral;
  const {userRecords: userProjects, current: currentProject, idsForConversation: threadProjectIds} = projectsUi;
  let refreshAddTab = () => {};
  const addThreadsPane = projectDialog.querySelector('[data-project-target="add"]');
  const projectReports = projectDialog.querySelector('[data-project-target="reports"]');
  const projectPresentation = createProjectPresentation({
    state: projectsUi, api, ui, overviewPage: projectsOverviewPage,
    detailsPage: projectDetailsPage, configureEllipsisTrigger, configureMenuSurface,
    enrolRightPane, showManagementPage, overviewNavigationButton: sections.projects.link,
    closeManagementPages, refresh: refreshProjectOptions,
    confirmDeletion: confirmManagedDeletion, showAppMessage,
    openProjectPage, openProjectSettings: showProjectSettings,
    openPortfolioMembership, openArchiveDialog,
    dateFormat
  });
  projectPresentation.start();
  const gear = projectDialog.querySelector(".local-ui-management-title-menu");
  const popup = gear.querySelector('[role="menu"]');
  const remove = popup.querySelector('[data-title-action="delete"]');
  for (const [label, share] of [["threads.export", false], ["export.share", true]]) {
    remove.before(dropdownItem(ui(label), {variant:"action", action:() => {
      const record = currentProject();
      if (!popup.hidden) gear.querySelector("button[aria-haspopup]").click();
      if (record) void openArchiveDialog("projects", record, share);
    }}));
  }
  wireManagementTitleMenu(projectDialog, () => {
    const record = currentProject();
    return {record, titleSelector:".local-ui-project-title",
      onRename:name => projectPresentation.operations.rename(record, name.trim()),
      onDelete:() => projectPresentation.operations.delete(record)};
  }, () => {
    const title = projectDialog.querySelector(".local-ui-project-title");
    const record = currentProject();
    if (!record || !title) return;
    title.textContent = record.name;
    annotateHeading(title,"project",record);
  }, showAppMessage);
  const {operations:personaRecordOperations, wireEditorMenu} = createPersonaRecordOperations({
    api, state:personasUi, refresh:refreshProjectOptions, confirmDeletion:confirmManagedDeletion, closeManagementPages
  });
  const {renderSidebarManagers, bindCollectionLinks} = mountSidebarCollections({
    navigationUi, collections, collectionOverviews, sections, projectDialog, projectsUi, userProjects,
    openProjectPage, openPortfolioMembership, showAppMessage, ui, knowledgeUi,
    projectOperations:projectPresentation.operations, personaOperations:personaRecordOperations
  });
  const projectThreads = mountProjectThreads({ actions, removeConfirmed,
    openReaderThread,onBuildReport,
    projectDialog, threadSettingsPage, projectsUi, allThreadRecords, threadProjectIds, threadInProject, openConversationId,
    ui, api, configureEllipsisTrigger, configureMenuSurface, positionRowMenu, createRightPaneElement, enrolRightPane,
    readThreadSnapshot, userProjects, showManagementPage, renderSidebarManagers, activeConversationRow, chatMessageElements,
    openExportFormat, enterSelectionMode, showAppMessage, conversationTitle
  });
  function renderProjectThreads(id) { const result = projectThreads.render(id); refreshAddTab(); return result; }
  function openThreadSettingsById(id, title) { return projectThreads.openById(id, title); }
  const { openThreadSettings } = projectThreads;

  const openMembership = wirePortfolioMembership({portfolioMembershipDialog, knowledgeUi, projectsUi,
    ui, api, showManagementPage, showProjectSettings, closeManagementPages, refreshProjectOptions});
  function openPortfolioMembership(project) { return openMembership(project); }

  const projectPanes = mountProjectPanes({
    addThreadsPane, currentProject, readThreadSnapshot, allThreadRecords, firstPrompts,
    threadInProject, projectsUi, api, projectDialog, renderProjectThreads, showAppMessage, ui, projectReports,
    setNavigationItemActive, reportSession, onSourceSection,
    projectCreateForm, knowledgeUi, enrolRightPaneElement, clearPendingProjectSources, markNewItemDraftPristine,
    showManagementPage, refreshProjectOptions
  });
  const {selectProjectSection} = projectPanes;
  refreshAddTab = projectPanes.refreshAddTab;
  function renderProjectCreateChoices() { return projectPanes.renderProjectCreateChoices(); }
  function showProjectSettings(...args) { return projectPanes.showProjectSettings(...args); }
  function refreshProjectOptions() {
    refreshAddTab();
    refreshProjectViews({projectsUi, personasUi, personaDots, renderSidebarManagers,
      projectsOverviewPage, renderProjectsOverview:projectPresentation.renderOverview, collectionOverviews, renderAreaOverview});
  }

  return {projectPresentation, personaRecordOperations, wireEditorMenu, renderSidebarManagers, bindCollectionLinks,
    renderProjectThreads, openThreadSettingsById, openThreadSettings, openPortfolioMembership,
    selectProjectSection, renderProjectCreateChoices, showProjectSettings, refreshProjectOptions};
}
