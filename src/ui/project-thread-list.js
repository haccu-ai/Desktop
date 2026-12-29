import {bindWorkspaceSearch} from "./workspace-search.js";
import {styleActionButton} from "./control-button.js";
import { annotateHeading } from "./annotation-hosts.js";
import { createThreadSettings } from "./threads.js";
import { populateProjectChoices, membershipRows } from "./project-editor.js";
import { buildButton, buildListRow, buildMenuButton } from "./style-central.js";
import {openProjectDocument} from "./project-documents.js";
import { projectCheckbox, projectThreadActions } from "./project-selection.js";
import { eligibleAddThreads } from "./project-add-eligibility.js";
import { createAddTabAvailability } from "./project-add-tab.js";
export function renderProjectThreadList(projectDialog, projectId, {
  actions, allThreadRecords, threadInProject, openConversationId, ui, closeProjectThreadMenus, emptyText,
   selectionAction, configureMenuSurface, positionRowMenu, createRightPaneElement, enrolRightPane,
   openReaderThread, readThreadSnapshot, onBuildReport, openCode, canViewCode, choices
}) {
  const list = projectDialog.querySelector(".local-ui-project-thread-list");
  const records = allThreadRecords().filter((record) => threadInProject(record.id, projectId));
  const signature = JSON.stringify([projectId, Boolean(openCode), choices, ...records.map(record => [record.id, record.name, canViewCode?.(record.id)])]);
  if (list.dataset.signature === signature) return;
  const previous = list.dataset.projectId === projectId ? new Set([...list.querySelectorAll("input[data-thread-id]:checked")].map(b => b.dataset.threadId)) : new Set();
  list.dataset.projectId = projectId;
  list.dataset.signature = signature;
  list.replaceChildren(...records.map((record) => {
    const item = buildListRow("thread");
    // #514 line 4 (supersedes the earlier mapping): the row itself reads the
    // thread in the right-hand reading pane without leaving the project.
    // The explicit "Open" link is what enters the live conversation with
    // the composer focused.
    const title = buildButton("", {variant:"thread"});
    title.textContent = record.name;
    title.dataset.localUiFloatingItem = ui("project.readThreadTooltip");
    title.addEventListener("click", () => {
      if (typeof openReaderThread === "function") {
        void openReaderThread(record, {
          projectId, readThreadSnapshot, allThreadRecords,
          onOpen: () => openConversationId(record.id, projectId),
          onBuildReport
        });
      } else openConversationId(record.id, projectId);
    });
    const openLink = styleActionButton(buildButton(ui("common.open")),"text");
    openLink.title = ui("project.openThreadTooltip", { name: record.name });
    openLink.setAttribute("aria-label", ui("project.openThreadAriaLabel", { name: record.name }));
    openLink.classList.add("local-ui-project-thread-open-link");
    openLink.addEventListener("click", (event) => { event.stopPropagation(); openConversationId(record.id, projectId); });
    let openControls = openLink;
    if (typeof openCode === "function") {
      const view = styleActionButton(buildButton("Code"), "text");
      view.classList.add("local-ui-project-thread-open-link");
      view.disabled = canViewCode?.(record.id) === false;
      view.setAttribute("aria-label", "Code " + record.name);
      view.addEventListener("click", (event) => { event.stopPropagation(); openCode(record.id); });
      openControls = document.createElement("div");
      openControls.className = "mira-action-row";
      openControls.append(openLink, view);
    }
    const menuButton = buildMenuButton({ surface: "thread", label: ui("threads.options", { name: record.name }) });
    const menu = document.createElement("div");
    menu.className = "local-ui-sidebar-group-menu local-ui-project-thread-menu"; menu.setAttribute("role", "menu"); menu.hidden = true;
    menuButton.addEventListener("click", (event) => {
      event.stopPropagation();
      const opening = menu.hidden;
      closeProjectThreadMenus(opening ? menu : null);
      menu.hidden = !opening; menuButton.setAttribute("aria-expanded", String(opening));
      if (opening) positionRowMenu(menuButton, menu);
    });
    projectThreadActions({record, menu, close:closeProjectThreadMenus, choices,
      run:(kind, selected) => selectionAction(projectId, kind, selected)});
    item.addEventListener("click", (event) => { if (event.target === item) title.click(); });
    item.append(title, openControls, menuButton);
    if (records.length > 1) {
      const check = projectCheckbox("Select " + record.name);
      check.dataset.threadId = record.id;
      check.checked = previous.has(record.id);
      item.append(check);
    }
    item.append(menu);
    configureMenuSurface(menu);
    return item;
  }));
  const boxes = [...list.querySelectorAll("input[data-thread-id]")];
  actions.mount(list, records.map((record,i) => ({record,box:boxes[i]})), (kind,selected,current) =>
    selectionAction(projectId,kind,selected,current), {minimum:2, choices});
  if (!records.length) {
    const empty = createRightPaneElement("empty-state", { tag: "p", text: emptyText ?? ui("project.noThreads"), className: "local-ui-info-text" });
    list.append(empty);
  }
  enrolRightPane(projectDialog);
}

export function showProjectSettingsPage(project, navigationButton, composerActive, {
  projectsUi, projectDialog, projectCreateForm, ui, renderProjectThreads, selectProjectSection,
   clearPendingProjectSources, renderProjectCreateChoices, readThreadSnapshot, markNewItemDraftPristine, showManagementPage, refreshProjectOptions
}) {
  if (project) {
    projectsUi.setCurrentId(project.id);
  }
  const projectTitle = projectDialog.querySelector(".local-ui-project-title");
  projectDialog.querySelector("[data-project-trail]").hidden = !project;
  annotateHeading(projectTitle,"project",project);
  projectTitle.textContent = project?.name || ui("project.new");
  if (project) {
    delete projectTitle.dataset.localUiTooltip;
    projectTitle.removeAttribute("aria-description");
  } else {
    projectTitle.dataset.localUiTooltip = ui("project.help");
    projectTitle.setAttribute("aria-description", ui("project.help"));
  }
  projectDialog.querySelector(".local-ui-management-title-menu").hidden = !project;
  if (!project) projectDialog.classList.remove("mira-page--fill-end");
  projectCreateForm.hidden = Boolean(project);
  projectDialog.querySelector(".local-ui-project-settings").hidden = !project;
  projectCreateForm.reset();
  projectDialog.querySelector(".local-ui-project-error").textContent = "";
  if (project) {
    renderProjectThreads(project.id);
    selectProjectSection("threads");
  } else {
    clearPendingProjectSources();
    renderProjectCreateChoices();
    readThreadSnapshot({catalogueOnly:true});
    markNewItemDraftPristine(projectCreateForm);
  }
  showManagementPage(projectDialog, navigationButton, composerActive);
  if (project && composerActive) document.documentElement.dataset.localUiProjectComposer = "true";
  refreshProjectOptions();
  if (!project) setTimeout(() => projectCreateForm.elements.name.focus(), 0);
}

export function wireAddThreadsPane({addThreadsPane, currentProject, readThreadSnapshot, allThreadRecords, firstPrompts, threadInProject, projectsUi, api, selectProjectSection, projectDialog, renderProjectThreads, showAppMessage, ui}) {
    const save = addThreadsPane.querySelector(".local-ui-thread-manager-save");
    const list = addThreadsPane.querySelector(".local-ui-thread-manager-list");
    let pending = false, opening = 0;
    function syncSave() {
      save.disabled = pending || !list.querySelector('label input[type="checkbox"]:checked');
    }
    list.addEventListener("change", syncSave);
    async function openThreadManager() {
      const project = currentProject();
      const request = ++opening;
      list.replaceChildren();
      syncSave();
      const snapshot = await readThreadSnapshot({catalogueOnly:true});
      if (request !== opening || addThreadsPane.hidden || currentProject()?.id !== project.id) return;
      const records = eligibleAddThreads({records:allThreadRecords(snapshot.records), firstPrompts, threadInProject, projectId:project.id});
      membershipRows(list,records,"No threads available to add.");
    }


    addThreadsPane.querySelector(".local-ui-thread-manager-cancel").addEventListener("click", () => selectProjectSection("threads"));
    addThreadsPane.querySelector(".local-ui-thread-manager-save").addEventListener("click", async () => {
      const projectId = projectsUi.currentId();
      const inputs = [...addThreadsPane.querySelectorAll('.local-ui-thread-manager-list label input[type="checkbox"]')];
      if (pending || !inputs.some(input=>input.checked)) return;
      const request = opening;
      pending = true;
      syncSave();
      try {
        for (const input of inputs) {
          if (input.checked) await projectsUi.ensureSubmissionMembership(input.value, projectId, api);
        }
        if (request === opening && projectsUi.currentId() === projectId && !addThreadsPane.hidden) selectProjectSection("threads");
        projectDialog.querySelector(".local-ui-project-thread-list").dataset.signature = "";
        renderProjectThreads();
      } catch (error) { await showAppMessage(ui("errors.updateProjectThreads", { error: error.message })); }
      finally { pending = false; syncSave(); }
    });
    return openThreadManager;
}

export function createProjectThreadView({ actions, removeConfirmed,
  projectDialog, projectsUi, allThreadRecords, threadProjectIds, threadInProject, openConversationId,
  ui, configureEllipsisTrigger, api, readThreadSnapshot, openExportFormat,
  showAppMessage, renderSidebarManagers, configureMenuSurface, positionRowMenu, createRightPaneElement, enrolRightPane,
  openReaderThread, onBuildReport
}) {
  async function removeProjectThreads(ids, project) {
    try {
      for (const id of ids) {
        const projectIds = threadProjectIds(id).filter((projectId) => projectId !== project);
        await api(`/_runtime/chats/${encodeURIComponent(id)}/projects`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectIds }) });
        projectsUi.recordSubmissionMembership(id, projectIds);
      }
    } catch (error) {
      await showAppMessage(ui("errors.updateProjectThreads", { error: error.message }));
    } finally {
      projectDialog.querySelector(".local-ui-project-thread-list").dataset.signature = "";
      renderProjectThreads(projectsUi.currentId());
      renderSidebarManagers();
    }
  }

  function renderProjectThreads(projectId = projectsUi.currentId()) {
    renderProjectThreadList(projectDialog, projectId, { actions, allThreadRecords, threadInProject, openConversationId, ui, configureEllipsisTrigger, closeProjectThreadMenus,
      selectionAction: async (id, action, records, current = () => true) => {
        try {
          if (action === "remove" || action === "delete") {
            if (!await actions.confirm(action,"threads") || !current() || projectsUi.currentId() !== id ||
                records.some(record => !threadInProject(record.id,id))) return;
          }
          if (action === "delete") {
            const {failed} = await removeConfirmed(records.map(record => record.id));
            renderProjectThreads(); renderSidebarManagers();
            if (failed.length) await showAppMessage(failed[0].reason);
            return;
          }
          if (action === "remove") {
            await removeProjectThreads(records.map(record => record.id), id);
          } else await openProjectDocument({project:projectsUi.find(id),records,share:action === "share",snapshot:readThreadSnapshot,openExportFormat});
        } catch (error) { await showAppMessage(error.message); }
      }, configureMenuSurface, positionRowMenu, createRightPaneElement, enrolRightPane,
      openReaderThread, readThreadSnapshot, onBuildReport });
  }
  function closeProjectThreadMenus(except = null) {
    for (const menu of projectDialog.querySelectorAll(".local-ui-project-thread-menu")) {
      if (menu === except) continue;
      menu.hidden = true;
      menu.parentElement.querySelector(".local-ui-project-thread-menu-button")?.setAttribute("aria-expanded", "false");
    }
  }
  return renderProjectThreads;
}

export function wireProjectSections({projectDialog, projectReports, setNavigationItemActive, reportSession,
  currentProject, openThreadManager, onSourceSection, refreshAddTab}) {
  projectDialog.addEventListener("mira-heading-tag", event => selectProjectSection("tags",event.detail));
  const trackSection = bindWorkspaceSearch(projectDialog,"threads",selectProjectSection);
  function selectProjectSection(name,headingTag) {
    trackSection(name);
    refreshAddTab();
    projectDialog.classList.toggle("mira-page--fill-end",name === "sources");
    for (const button of projectDialog.querySelectorAll("[data-project-section]")) {
      const active = button.dataset.projectSection === name;
      setNavigationItemActive(button, active);
      button.closest(".local-ui-project-tab")?.setAttribute("data-active", String(active));
    }
    for (const section of projectDialog.querySelectorAll("[data-project-target]")) section.hidden = section.dataset.projectTarget !== name;
    reportSession.cancel();
    projectReports.replaceChildren();
    if (name === "add") openThreadManager();
    if (["reports","tags","notes","search"].includes(name)) {
      projectReports.hidden = false;
      void reportSession.startProject(currentProject(),name,headingTag);
    }
    onSourceSection(name === "sources");
  }
  for (const button of projectDialog.querySelectorAll("[data-project-section]")) button.addEventListener("click", () => selectProjectSection(button.dataset.projectSection));
  return selectProjectSection;
}

export function mountProjectPanes({
  addThreadsPane, currentProject, readThreadSnapshot, allThreadRecords, firstPrompts,
  threadInProject, projectsUi, api, projectDialog, renderProjectThreads, showAppMessage, ui,
  projectReports, setNavigationItemActive, reportSession, onSourceSection, projectCreateForm,
  knowledgeUi, enrolRightPaneElement, clearPendingProjectSources, markNewItemDraftPristine,
  showManagementPage, refreshProjectOptions
}) {
  const openThreadManager = wireAddThreadsPane({
    addThreadsPane, currentProject, readThreadSnapshot, allThreadRecords, firstPrompts, threadInProject,
    projectsUi, api, selectProjectSection: name => selectProjectSection(name), projectDialog, renderProjectThreads, showAppMessage, ui
  });
  const addTab = createAddTabAvailability({
    projectDialog, currentProject, readThreadSnapshot, allThreadRecords, firstPrompts, threadInProject,
    selectProjectSection: name => selectProjectSection(name)
  });
  const selectProjectSection = wireProjectSections({
    projectDialog, projectReports, setNavigationItemActive, reportSession, currentProject, openThreadManager, onSourceSection,
    refreshAddTab: addTab.refresh
  });
  function renderProjectCreateChoices() {
    populateProjectChoices({projectCreateForm, knowledgeUi, allThreadRecords, enrolRightPaneElement});
  }
  function showProjectSettings(project = null, navigationButton = null, composerActive = false, threadId = "") {
    projectCreateForm.dataset.initialThread = threadId;
    showProjectSettingsPage(project, navigationButton, composerActive, {
      projectsUi, projectDialog, projectCreateForm, ui, renderProjectThreads, selectProjectSection, clearPendingProjectSources,
      renderProjectCreateChoices, readThreadSnapshot, markNewItemDraftPristine, showManagementPage, refreshProjectOptions
    });
  }
  return {selectProjectSection, renderProjectCreateChoices, showProjectSettings, refreshAddTab:addTab.refresh};
}

export function mountProjectThreads({ actions, removeConfirmed,
  projectDialog, threadSettingsPage, projectsUi, allThreadRecords, threadProjectIds, threadInProject, openConversationId,
  ui, api, configureEllipsisTrigger, configureMenuSurface, positionRowMenu, createRightPaneElement, enrolRightPane,
  readThreadSnapshot, userProjects, showManagementPage, renderSidebarManagers, activeConversationRow, chatMessageElements,
  openExportFormat, enterSelectionMode, showAppMessage, conversationTitle, openReaderThread, onBuildReport
}) {
  const render = createProjectThreadView({ actions, removeConfirmed,
    projectDialog, projectsUi, allThreadRecords, threadProjectIds, threadInProject, openConversationId,
    ui, configureEllipsisTrigger, api, readThreadSnapshot, openExportFormat, showAppMessage, renderSidebarManagers,
    configureMenuSurface, positionRowMenu, createRightPaneElement, enrolRightPane,
    openReaderThread, onBuildReport
  });
  const settings = createThreadSettings({
    threadSettingsPage, ui, api, projects: projectsUi, threadProjectIds, userProjects,
    showManagementPage, renderProjectThreads:render, renderSidebarManagers, openConversationId,
    activeConversationRow, chatMessageElements, openExportFormat:selectedOnly => openExportFormat(selectedOnly),
    enterSelectionMode, showAppMessage
  });
  return { render, openById:settings.openThreadSettingsById, openThreadSettings:row => settings.openThreadSettings(row, conversationTitle) };
}
