import { areaFileActions } from "./area-files.js";
import { wirePersonaFiles } from "./persona-files.js";
import { createAreaOverview, buildAreaCard, dropdownItem } from "./style-central.js";
function createAreaCards({
  formatProjectDate, personasOverviewPage, personaManageDialog, ui, wireAreaActions,
  configureMenuSurface, openArchiveDialog, showAppMessage, enrolRightPane
}) {
  function closeCollectionCardMenus(page, except = null) {
    for (const popup of page.querySelectorAll(".local-ui-project-card .local-ui-sidebar-group-menu,.local-ui-thread-overview-row .local-ui-sidebar-group-menu")) {
      if (popup === except) continue;
      popup.hidden = true;
      popup.parentElement.querySelector(".local-ui-project-card-menu-button,.local-ui-project-thread-menu-button")?.setAttribute("aria-expanded", "false");
    }
  }

  function renderCollectionOverview(page, records, { nameOf = (record) => record.name || record.title, openRecord, editRecord = openRecord, deleteRecord, archiveKind = null }) {
    const search = page.querySelector('.local-ui-project-search input')?.value.trim().toLocaleLowerCase();
    const sort = page.querySelector("select").value;
    const visible = records.filter((record) => !search || nameOf(record).toLocaleLowerCase().includes(search));
    visible.sort((left, right) => {
      if (sort === "name") return nameOf(left).localeCompare(nameOf(right), undefined, { sensitivity: "base" });
      const field = sort === "newest" ? "createdAt" : "updatedAt";
      return Date.parse(right[field] || right.createdAt || 0) - Date.parse(left[field] || left.createdAt || 0);
    });
    const grid = page.querySelector(".local-ui-project-card-grid");
    grid.replaceChildren(...visible.map((record) => {
      const name = nameOf(record);
      const items = [];
      const action = (label, run) => dropdownItem(ui(label), {
        variant: "action",
        action: () => { closeCollectionCardMenus(page); run(); }
      });
      if (page === personasOverviewPage) {
        items.push(action("common.edit", () => openRecord(record)));
      }
      items.push(action("common.rename", () => {
        editRecord(record);
        if (page === personasOverviewPage) personaManageDialog.querySelector('[data-title-action="rename"]').click();
      }));
      if (archiveKind) items.push(action("threads.export", () => openArchiveDialog(archiveKind, record)));
      items.push(action("common.delete", () => deleteRecord(record).catch(error => showAppMessage(error.message))));
      return buildAreaCard({
        name, date:page === personasOverviewPage ? undefined : formatProjectDate(record.updatedAt || record.createdAt),
        optionsLabel:ui("threads.options", {name}), onOpen:() => openRecord(record), items,
        closeMenus:except => closeCollectionCardMenus(page, except), configureMenuSurface
      });
    }));
    enrolRightPane(page);
  }
  function renderOverview(config) {
    renderCollectionOverview(config.page, config.records(), {
      openRecord: config.open, deleteRecord: config.deleteRecord, archiveKind: config.archiveKind
    });
  }
  function wireOverview(config, actions) {
    const page = config.page;
    const render = () => renderOverview(config);
    page.querySelector(".local-ui-project-search input")?.addEventListener("input", render);
    page.querySelector("select").addEventListener("change", render);
    wireAreaActions(page, actions);
    page.addEventListener("pointerdown", event => {
      if (!event.target.closest?.(".local-ui-project-card-menu-button,.local-ui-project-card .local-ui-sidebar-group-menu")) {
        closeCollectionCardMenus(page);
      }
    });
  }
  return {closeCollectionCardMenus, renderOverview, wireOverview};
}

export function createAreaPages({ui, uiHtml, createHouseSelect}) {
  const area = (name, icon, title, action, search) => createAreaOverview({
    id:"local-ui-" + name + "-overview", icon, title:uiHtml(title), action:ui(action), addTooltip:ui("overview.addNew"),
    search:search && uiHtml(search), inlineSearch:name === "threads", uiHtml, createHouseSelect
  });
  const projectsOverviewPage = area("projects", "projects", "navigation.projects", "project.newAction", "project.search");
  const portfoliosOverviewPage = area("portfolios", "portfolios", "navigation.portfolios", "overview.newPortfolio", "overview.searchPortfolios");
  const personasOverviewPage = area("personas", "personas", "navigation.personas", "overview.newPersona");
  const librariesOverviewPage = area("libraries", "sources", "navigation.sharedSources", "overview.newSharedSource", "overview.searchSharedSources");
  const threadsOverviewPage = area("threads", "threads", "navigation.allThreads", "overview.newThread", "overview.searchThreads");
  return {projectsOverviewPage, portfoliosOverviewPage, personasOverviewPage, librariesOverviewPage, threadsOverviewPage};
}

function defineCollections({
  pages, sections, knowledgeUi, personasUi, knowledgeDialog, knowledgeForm, personaManageDialog, personaForm,
  openKnowledge, openPersona, deletePersona, ui
}) {
  function knowledge(kind, key, page) {
    return {
      kind, page, button: sections[key].link, toggle: sections[key].toggle, archiveKind: key,
      records: () => knowledgeUi.collection(key),
      open: record => openKnowledge(key, record.id),
      create: () => openKnowledge(key),
      current: record => !knowledgeDialog.hidden && knowledgeForm.elements.kind.value === key && knowledgeForm.elements.id.value === record.id,
      deleteRecord: record => knowledgeUi.actions[kind].delete(record)
    };
  }
  const portfolio = knowledge("portfolio", "portfolios", pages.portfoliosOverviewPage);
  const library = knowledge("library", "libraries", pages.librariesOverviewPage);
  const persona = {
    kind: "persona", page: pages.personasOverviewPage, button: sections.personas.link, toggle: sections.personas.toggle,
    records: () => personasUi.list(), open: record => openPersona(record.id), create: () => openPersona(),
    current: record => !personaManageDialog.hidden && personaForm.elements.id.value === record.id,
    actions: (_record, open) => [{label: ui("common.edit"), run: open}],
    deleteRecord: deletePersona
  };
  return {portfolio, persona, library};
}

function wireCollectionActions({
  pages: {projectsOverviewPage, personasOverviewPage}, collectionOverviews, api, ui, showAppMessage,
  projectsUi, knowledgeUi, personasUi, refreshProjectOptions, wireAreaActions, showProjectSettings, wireOverview, openPageExport, openPageImport
}) {
  const setupActions = (page, kind) => areaFileActions(page, kind, {api, ui, openPageExport, openPageImport, showAppMessage,
    refresh: async () => {
      const [projects, knowledge] = await Promise.all([api("/_runtime/projects"),api("/_runtime/knowledge")]);
      projectsUi.setList(projects.projects); projectsUi.setMemberships(projects.chats);
      knowledgeUi.setData(knowledge); refreshProjectOptions();
    }
  });
  wireAreaActions(projectsOverviewPage, [{label:ui("overview.createNew"),run:() => showProjectSettings()}, ...setupActions(projectsOverviewPage,"projects")]);
  const {importAction, exportAction, importFromPrompt} = wirePersonaFiles(personasOverviewPage, {
    api, ui, state:personasUi, refresh:refreshProjectOptions, showAppMessage, openPageExport, openPageImport
  });
  for (const config of collectionOverviews) {
    const actions = [{label:ui("overview.createNew"), run:config.create}];
    if (config.page === personasOverviewPage) actions.push(importAction, exportAction);
    else actions.push(...setupActions(config.page, config.archiveKind));
    wireOverview(config, actions);
  }
  return importFromPrompt;
}

export function mountCollectionOverviews({
  pages, sections, knowledgeUi, personasUi, knowledgeDialog, knowledgeForm, personaManageDialog, personaForm,
  ui, wireAreaActions, formatProjectDate, configureMenuSurface, openArchiveDialog, showAppMessage, enrolRightPane,
  showManagementPage, renderKnowledgeManager, renderPersonaManager, api,
  projectsUi, refreshProjectOptions, showProjectSettings, deletePersona, openPageExport, openPageImport
}) {
  const {closeCollectionCardMenus, renderOverview: renderAreaOverview, wireOverview} = createAreaCards({
    wireAreaActions,
    formatProjectDate, personasOverviewPage: pages.personasOverviewPage, personaManageDialog, ui,
    configureMenuSurface, openArchiveDialog, showAppMessage, enrolRightPane
  });

  const collections = defineCollections({
    pages, sections, knowledgeUi, personasUi, knowledgeDialog, knowledgeForm, personaManageDialog, personaForm, ui,
    openKnowledge: (kind, id) => { renderKnowledgeManager(kind, id); showManagementPage(knowledgeDialog); },
    openPersona: id => { renderPersonaManager(id); showManagementPage(personaManageDialog); },
    deletePersona
  });
  const collectionOverviews = [collections.portfolio, collections.persona, collections.library];
  function showCollectionOverview(config) {
    renderAreaOverview(config);
    showManagementPage(config.page, config.button);
  }
  const openPersonaImport = wireCollectionActions({
    pages, collectionOverviews, api, ui, showAppMessage, projectsUi, knowledgeUi, personasUi,
    refreshProjectOptions, wireAreaActions, showProjectSettings, wireOverview, openPageExport, openPageImport
  });
  return {collections, collectionOverviews, renderAreaOverview, showCollectionOverview, closeCollectionCardMenus, openPersonaImport};
}
