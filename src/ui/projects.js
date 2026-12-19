import { buildAreaCard, dropdownItem, prependBulkChoice } from "./style-central.js";
// Project-domain state. UI rendering remains injected through main during the
// staged extraction; this controller is the sole browser owner of project and
// conversation-membership state.
export function createProjects({ storageKey, initialProjectId = "general" }) {
  let activeId = initialProjectId;
  let records = [];
  let memberships = {};
  let pendingConversationProjectId = null;
  // A project owns only the route to its unfinished conversation. Text and
  // attachments are not copied or stored in this routing table.
  const drafts = new Map();
  const draftProject = id => {
    for (const [project, chat] of drafts) if (chat === id && records.some(record => record.id === project)) return project;
  };
  function forgetDraft(id) {
    const project = draftProject(id);
    if (project) drafts.delete(project);
  }
  const idsForConversation = (conversationId) => {
    const value = memberships[conversationId];
    return [...new Set((Array.isArray(value) ? value : value && value !== "general" ? [value] : []).map(String))];
  };
  const setCurrentId = (id, { persist = true } = {}) => { activeId = id || "general"; if (persist) localStorage.setItem(storageKey, activeId); return activeId; };
  return Object.freeze({
    currentId: () => activeId,
    draftProject, forgetDraft,
    projectDraft: project => drafts.get(project),
    rememberDraft: (project, id) => drafts.set(project, id),
    setCurrentId,
    list: () => records.map((record) => ({ ...record })),
    find: (id) => { const record = records.find((candidate) => candidate.id === id); return record && { ...record }; },
    has: (id) => records.some((record) => record.id === id),
    setList(next) {
      records = Array.isArray(next) ? next : [];
      for (const project of drafts.keys()) if (!records.some(record => record.id === project)) drafts.delete(project);
    },
    updateRecord: (record) => { const index = records.findIndex((candidate) => candidate.id === record.id); if (index >= 0) records[index] = record; else records.push(record); },
    current: () => { const record = records.find((candidate) => candidate.id === activeId) || records[0]; return record && { ...record }; },
    userRecords: () => records.filter((record) => record.system !== true).map((record) => ({ ...record })),
    idsForConversation,
    recordSubmissionMembership: (conversationId, ids) => { forgetDraft(conversationId); memberships[conversationId] = [...new Set((ids || []).map(String))]; },
    async ensureSubmissionMembership(conversationId, projectId, api, signal) {
      const ids = idsForConversation(conversationId);
      if (!projectId || projectId === "general" || ids.includes(projectId)) return;
      const result = await api(`/_runtime/chats/${encodeURIComponent(conversationId)}/projects`, {
        method: "PUT", headers: { "content-type": "application/json" },
        ...(signal ? { signal } : {}),
        body: JSON.stringify({ projectIds: [...ids, projectId] })
      });
      forgetDraft(conversationId);
      memberships[conversationId] = result.projectIds;
    },
    memberships: () => Object.fromEntries(Object.keys(memberships).map((conversationId) => [conversationId, idsForConversation(conversationId)])),
    setMemberships(next) {
      memberships = next && typeof next === "object" ? next : {};
      for (const [project, id] of drafts) if (idsForConversation(id).length) drafts.delete(project);
    },
    removeRecord: (id) => { drafts.delete(id); records = records.filter((record) => record.id !== id); for (const conversationId of Object.keys(memberships)) memberships[conversationId] = idsForConversation(conversationId).filter((projectId) => projectId !== id); if (activeId === id) setCurrentId("general", { persist: false }); },
    pendingConversationProjectId: () => pendingConversationProjectId,
    setPendingConversationProjectId: (id) => { pendingConversationProjectId = id || null; },
    consumePendingConversationProjectId: () => { const id = pendingConversationProjectId; pendingConversationProjectId = null; return id; }
  });
}

// Project-create source staging belongs to the project domain. The source list
// is a presentation detail injected from main, not a second persisted store.
export function createProjectSourceStaging({ form, renderStagedRow }) {
  let files = [];
  let inputs = new Map();
  const render = () => {
    const list = form.querySelector(".local-ui-project-create-source-list");
    const previous = inputs;
    inputs = new Map();
    list.replaceChildren(...files.map((file) => {
      const row = renderStagedRow(file, previous.get(file)?.checked ?? true);
      inputs.set(file, row.querySelector('input[type="checkbox"]'));
      return row;
    }));
    prependBulkChoice(list);
  };
  return Object.freeze({
    list: () => [...files],
    selected: () => files.filter((file) => inputs.get(file)?.checked),
    clear: () => { files = []; render(); },
    stage: (next) => { const staged = new Map(files.map((file) => [file.name, file])); for (const file of next) staged.set(file.name, file); files = [...staged.values()]; render(); }
  });
}

// Project-page presentation and project mutations belong with the project
// state controller. Cross-domain actions are injected by the composition root.
export function createProjectPresentation({
  state, api, ui, overviewPage, detailsPage,
  configureMenuSurface, enrolRightPane, showManagementPage, overviewNavigationButton, closeManagementPages,
  refresh, confirmDeletion, showAppMessage, openProjectPage, openProjectSettings,
  openPortfolioMembership, openArchiveDialog, dateFormat
}) {
  const closeCardMenus = (except = null) => {
    for (const popup of overviewPage.querySelectorAll(".local-ui-project-card .local-ui-sidebar-group-menu")) {
      if (popup === except) continue;
      popup.hidden = true;
      popup.parentElement.querySelector(".local-ui-project-card-menu-button")?.setAttribute("aria-expanded", "false");
    }
  };
  const formatDate = (value) => {
    const timestamp = typeof value === "number" ? value : Date.parse(value || "");
    if (!Number.isFinite(timestamp)) return "";
    const date = new Date(timestamp);
    const day = String(date.getDate()).padStart(2, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const year = String(date.getFullYear());
    if (dateFormat() === "dmy") return `${day}/${month}/${year}`;
    if (dateFormat() === "mdy") return `${month}/${day}/${year}`;
    if (dateFormat() === "ymd") return `${year}-${month}-${day}`;
    return new Intl.DateTimeFormat(undefined, { dateStyle: "short" }).format(date);
  };
  const showDetails = (project) => {
    const form = detailsPage.querySelector("form");
    detailsPage.dataset.projectId = project.id;
    form.elements.name.value = project.name;
    form.elements.summary.value = project.summary || "";
    form.querySelector('[role="alert"]').textContent = "";
    showManagementPage(detailsPage);
    setTimeout(() => form.elements.name.focus(), 0);
  };
  const operations = Object.freeze({
    rename: async (record, value) => {
      const result = await api(`/_runtime/projects/${record.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: value }) });
      state.updateRecord(result.project);
      refresh();
    },
    delete: async (record) => {
      if (!await confirmDeletion(record.name || record.title)) return;
      await api(`/_runtime/projects/${record.id}`, { method: "DELETE" });
      state.removeRecord(record.id);
      closeManagementPages();
      refresh();
    }
  });
  const renderOverview = () => {
    const search = overviewPage.querySelector('.local-ui-project-search input').value.trim().toLocaleLowerCase();
    const sort = overviewPage.querySelector("select").value;
    const records = state.userRecords().filter((project) => !search || project.name.toLocaleLowerCase().includes(search));
    records.sort((left, right) => {
      if (sort === "name") return left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
      const field = sort === "newest" ? "createdAt" : "updatedAt";
      return Date.parse(right[field] || right.createdAt || 0) - Date.parse(left[field] || left.createdAt || 0);
    });
    const grid = overviewPage.querySelector(".local-ui-project-card-grid");
    grid.replaceChildren(...records.map((project) => {
      const items = [];
      for (const [label, action] of [[ui("common.rename"), () => showDetails(project)], [ui("project.addToPortfolio"), () => openPortfolioMembership(project)], [ui("threads.export"), () => void openArchiveDialog("projects", project)], [ui("common.delete"), () => void operations.delete(project).catch((error) => showAppMessage(error.message))]]) {
        items.push(dropdownItem(label, {
          variant: "action", action: () => { closeCardMenus(); action(); }
        }));
      }
      return buildAreaCard({
        name:project.name, date:formatDate(project.updatedAt || project.createdAt), optionsLabel:ui("navigation.projectOptions"),
        onOpen:() => openProjectPage(project), items, closeMenus:closeCardMenus, configureMenuSurface
      });
    }));
    enrolRightPane(overviewPage);
  };
  const showOverview = () => { renderOverview(); showManagementPage(overviewPage, overviewNavigationButton); };
  const start = () => {
    overviewPage.querySelector('.local-ui-project-search input').addEventListener("input", renderOverview);
    overviewPage.querySelector("select").addEventListener("change", renderOverview);
    overviewPage.addEventListener("pointerdown", (event) => { if (!event.target.closest?.(".local-ui-project-card-menu-button,.local-ui-project-card .local-ui-sidebar-group-menu")) closeCardMenus(); });
    detailsPage.querySelector("form").addEventListener("submit", async (event) => {
      event.preventDefault(); const form = event.currentTarget; const project = state.find(detailsPage.dataset.projectId); if (!project) return;
      const save = form.querySelector('button[type="submit"]'); const error = form.querySelector('[role="alert"]'); save.disabled = true; error.textContent = "";
      try { const result = await api(`/_runtime/projects/${project.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: form.elements.name.value, summary: form.elements.summary.value }) }); state.updateRecord(result.project); refresh(); showOverview(); }
      catch (problem) { error.textContent = problem.message; } finally { save.disabled = false; }
    });
  };
  return Object.freeze({ closeCardMenus, formatDate, showDetails, renderOverview, showOverview, operations, start });
}

export {wireProjectCreation,createProjectEditorSurfaces} from "./project-editor.js";

export {populateProjectChoices} from "./project-editor.js";

export function createProjectNavigation({projectsUi, showProjectSettings, reconcileUi, api, afterMembershipChange, showAppMessage,
  store: injectedStore, prepareComposer}) {
  let opening = false;
  async function openProjectPage(project) {
    if (!project) return showProjectSettings();
    if (opening || !projectsUi.has(project.id)) return;
    opening = true;
    try {
      const store = injectedStore ?? globalThis.__miraReplyHistory;
      const draft = projectsUi.projectDraft(project.id);
      const saved = draft && await store.chat(draft);
      if (!projectsUi.has(project.id) || projectsUi.projectDraft(project.id) !== draft) return;
      const resume = saved && !saved.currNode;
      const id = resume ? draft : await store.create();
      if (resume && (store.active()?.id !== id || location.hash !== "#/chat/" + id)) await store.open(id);
      // The stock router commits the hash before it hydrates the reopened chat.
      if (!projectsUi.has(project.id) || location.hash !== "#/chat/" + id || projectsUi.projectDraft(project.id) !== draft) return;
      projectsUi.rememberDraft(project.id, id);
      projectsUi.setCurrentId(project.id);
      prepareComposer(id, !resume);
      showProjectSettings(project, null, true);
      reconcileUi();
    } catch (error) { await showAppMessage(error.message); }
    finally { opening = false; }
  }
  function threadProjectActions(id) {
    return [
      {label: "New Project...", run: () => showProjectSettings(null, null, false, id)},
      ...projectsUi.userRecords().map(project => ({
        label: project.name,
        disabled: projectsUi.idsForConversation(id).includes(project.id),
        run: async () => {
          try {
            await projectsUi.ensureSubmissionMembership(id, project.id, api);
            afterMembershipChange();
          } catch (error) { await showAppMessage(error.message); }
        }
      }))
    ];
  }
  return {openProjectPage, threadProjectActions};
}

export function refreshProjectViews({
  projectsUi, personasUi, personaDots, renderSidebarManagers,
  projectsOverviewPage, renderProjectsOverview, collectionOverviews, renderAreaOverview
}) {
  const projectId = projectsUi.currentId();
  const selected = personasUi.selected(projectId).map(persona => persona.id);
  if (JSON.stringify(selected) !== JSON.stringify(personasUi.activeIds(projectId))) {
    personasUi.setActiveIds(projectId, selected);
  }
  personaDots.render();
  renderSidebarManagers();
  if (!projectsOverviewPage.hidden) renderProjectsOverview();
  for (const config of collectionOverviews) if (!config.page.hidden) renderAreaOverview(config);
}
