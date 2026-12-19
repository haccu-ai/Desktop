import { styleActionButton } from "./control-button.js";
import { annotateHeading } from "./annotation-hosts.js";
import { buildList, prependBulkChoice } from "./control-list.js";
import { buildStatus } from "./control-status.js";
import { styleForm } from "./control-form.js";
import { headingMarkup } from "./control-heading.js";
import { sourcePanelMarkup, createSourcePanel } from "./source-panel.js";
import { textFieldMarkup, descriptionFieldMarkup, editorMenuItems, infoButtonMarkup, buttonMarkup, buildButton, buildListRow, mountEditorSettingsButton } from "./style-central.js";
import { addDescriptionGuide } from "./persona-description.js";
import { wireManagementTitleMenu } from "./management-title-menu.js";
import { buildChoice } from "./style-central.js";
// Libraries and portfolios share one browser-domain owner. Gateway routes stay
// authoritative for collection and source data; this module only coordinates
// the existing editor and its cached presentation state.
export function createKnowledge({ api, ui, uiHtml, form, dialog, sources, savedWorkspace, openProject, userProjects, enrolRightPaneElement, showManagementPage, closeManagementPages, confirmManagedDeletion, showAppMessage, pageLinkFor, markNewItemDraftPristine, refreshProjectOptions }) {
  let libraries = [];
  let portfolios = [];
  const collection = (kind) => kind === "libraries" ? libraries : portfolios;
  const replaceCollection = (kind, next) => { if (kind === "libraries") libraries = Array.isArray(next) ? next : []; else portfolios = Array.isArray(next) ? next : []; };
  const setData = (data = {}) => { replaceCollection("libraries", data.libraries); replaceCollection("portfolios", data.portfolios); };
  const updateRecord = (kind, saved) => { const next = [...collection(kind)]; const index = next.findIndex((item) => item.id === saved.id); if (index >= 0) next[index] = saved; else next.push(saved); replaceCollection(kind, next); };
  const removeRecord = (kind, id) => replaceCollection(kind, collection(kind).filter((item) => item.id !== id));
  function recordOperations(kind, resultKey) {
    return {
      async rename(record, name) {
        const result = await api(`/_runtime/${kind}/${record.id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name, projectIds: record.projectIds })
        });
        updateRecord(kind, result[resultKey]);
      },
      async delete(record) {
        await api(`/_runtime/${kind}/${record.id}`, { method: "DELETE" });
        removeRecord(kind, record.id);
      }
    };
  }
  const operations = Object.freeze({
    portfolio: recordOperations("portfolios", "portfolio"),
    library: recordOperations("libraries", "library")
  });
  function collectionActions(kind) {
    return {
      async rename(record, value) {
        await operations[kind].rename(record, value.trim());
        refreshProjectOptions();
      },
      async delete(record) {
        if (!await confirmManagedDeletion(record.name || record.title)) return;
        await operations[kind].delete(record);
        closeManagementPages();
        refreshProjectOptions();
      }
    };
  }
  const actions = {portfolio:collectionActions("portfolio"), library:collectionActions("library")};
  const sourcePanel = createSourcePanel({
    sources, api, ui, root: dialog, prefix: "knowledge", isVisible: () => !dialog.hidden,
    loadingHtml: `<p>${uiHtml("common.loading")}</p>`,
    endpoint: () => {
      const { kind, id } = form.elements;
      return id.value ? `/_runtime/${kind.value}/${id.value}/sources` : null;
    }
  });
  const loadSources = () => sourcePanel.refresh();
  addDescriptionGuide(form.elements.description, ui, () => form.elements.kind.value === "libraries" ? "library" : "portfolio");
  let active = null;
  function renderOpenList(kind, group) {
    const list = dialog.querySelector(".local-ui-knowledge-open-list"); list.replaceChildren();
    const members = new Set(group?.projectIds || []);
    for (const project of userProjects().filter((item) => members.has(item.id))) {
      const row = buildListRow("source");
      const label = buildButton("", { variant: "thread" }); const name = document.createElement("span"); name.textContent = project.name; label.append(name);
      const open = styleActionButton(buildButton(ui("common.open")), "text");
      label.addEventListener("click", () => openProject(project.id)); open.addEventListener("click", () => openProject(project.id));
      row.append(label, open); list.append(row);
    }
  }
  function renderEditor(kind, group = null, section = null) {
    sourcePanel.reset();
    form.elements.kind.value = kind; form.elements.id.value = group?.id || ""; form.elements.name.value = group?.name || ""; form.elements.description.value = group?.description || ""; form.dataset.new = String(!group);
    const title = dialog.querySelector(".local-ui-knowledge-title"); title.textContent = group?.name || (kind === "libraries" ? ui("knowledge.newSharedSource") : ui("knowledge.newPortfolio"));
    const record = group && { id: group.id, name: group.name, projectIds: [...(group.projectIds || [])] };
    annotateHeading(title, kind === "libraries" ? "library" : "portfolio", record);
    const help = kind === "libraries" ? ui("knowledge.sharedSourcesHelp") : ui("knowledge.portfoliosHelp"); title.dataset.localUiTooltip = help; title.setAttribute("aria-description", help);
    const nameLabel = dialog.querySelector(".local-ui-knowledge-name-label"); nameLabel.textContent = ui("common.title"); nameLabel.closest("label").hidden = Boolean(group);
    dialog.querySelector(".local-ui-management-title-menu").hidden = !group; form.querySelector(".local-ui-create-cancel").hidden = Boolean(group); form.elements.name.setAttribute("aria-label", ui("common.title"));
    const sourcesHeading = dialog.querySelector(".local-ui-knowledge-sources h3"); const sourcesHelp = kind === "portfolios" ? ui("knowledge.portfolioSourcesHelp") : ui("knowledge.sharedCollectionSourcesHelp"); sourcesHeading.dataset.localUiTooltip = sourcesHelp; sourcesHeading.setAttribute("aria-description", sourcesHelp);
    form.querySelector(".local-ui-save").textContent = ui("common.save");
    const assignments = dialog.querySelector(".local-ui-knowledge-projects"); assignments.replaceChildren(); const projects = userProjects(); const fieldset = dialog.querySelector(".local-ui-knowledge-project-fieldset"); fieldset.hidden = projects.length === 0;
    for (const project of projects) { const label = buildListRow("projectChoice"); const input = buildChoice({flush:true}); input.name = "projectIds"; input.value = project.id; input.checked = group?.projectIds.includes(project.id) || false; enrolRightPaneElement(input, "choice"); const text = document.createElement("span"); text.className = "mira-row__title local-ui-selectable-title"; text.textContent = project.name; label.append(text, input); assignments.append(label); }
    prependBulkChoice(assignments);
    const sourcesSection = dialog.querySelector(".local-ui-knowledge-sources"); const open = dialog.querySelector(".local-ui-knowledge-open"); const error = dialog.querySelector(".local-ui-knowledge-error");
    error.textContent = "";
    renderOpenList(kind, group);
    const editing = [form.elements.description.closest(".mira-form__field"), ...(projects.length ? [fieldset] : []), error, form.querySelector(".local-ui-create-actions")];
    const portfolio = kind === "portfolios";
    const panels = portfolio ? { projects: [open], sources: [sourcesSection], add: editing } : { sources: [sourcesSection], projects: [open, ...editing] };
    const fallback = portfolio ? "projects" : "sources";
    if (!group) {
      active = null; open.hidden = true;
      for (const panel of [sourcesSection, ...editing]) panel.hidden = false;
      savedWorkspace.render({ dialog, form, kind, record: null, panels, onSelect: () => {} });
      markNewItemDraftPristine(form); setTimeout(() => form.elements.name.focus(), 0); return;
    }
    const onSelect = (name) => { active = { id: group.id, section: name }; if (name === "sources") void loadSources(); else sourcePanel.invalidate(); };
    const select = savedWorkspace.render({ dialog, form, kind, record, panels, onSelect });
    select(section || (active?.id === group.id && active.section) || fallback);
  }
  const renderManager = (kind, selectedId = null, section = null) => renderEditor(kind, collection(kind).find((group) => group.id === selectedId) || null, section);
  const openManager = (kind) => { renderManager(kind); showManagementPage(dialog, pageLinkFor(kind)); };
  function start({ onSaved } = {}) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault(); const kind = form.elements.kind.value; const id = form.elements.id.value;
      const input = { name: form.elements.name.value, description: form.elements.description.value, projectIds: [...form.querySelectorAll('input[name="projectIds"]:checked')].map((item) => item.value) };
      const error = dialog.querySelector(".local-ui-knowledge-error"); error.textContent = "";
      const save = form.querySelector(".local-ui-save");
      if (save.disabled) return;
      save.disabled = true;
      const batch = sourcePanel.capture();
      try {
        const result = await api(id ? `/_runtime/${kind}/${id}` : `/_runtime/${kind}`, {
          method:id ? "PUT" : "POST", headers:{"content-type":"application/json"}, body:JSON.stringify(input)
        });
        const saved = result[kind === "libraries" ? "library" : "portfolio"];
        updateRecord(kind, saved);
        const issue = !id && await sourcePanel.flush(`/_runtime/${kind}/${saved.id}/sources`,batch);
        refreshProjectOptions();
        if (batch.current()) { renderManager(kind, saved.id); onSaved?.(saved); }
        if (issue) await showAppMessage(issue);
      } catch (caught) { if (batch.current()) error.textContent = caught.message; }
      finally { save.disabled = false; }
    });
    wireManagementTitleMenu(dialog, () => {
      const kind = form.elements.kind.value;
      const record = collection(kind).find(item => item.id === form.elements.id.value);
      const menu = actions[kind === "libraries" ? "library" : "portfolio"];
      return {record, titleSelector:".local-ui-knowledge-title", onRename:name => menu.rename(record,name), onDelete:() => menu.delete(record)};
    }, id => renderManager(form.elements.kind.value, id), showAppMessage);
  }
  return Object.freeze({ operations, actions, collection: (kind) => collection(kind).map((item) => ({ ...item })), find: (kind, id) => collection(kind).find((item) => item.id === id), setData, updateRecord, removeRecord, renderManager, openManager, loadSources, start, sourcePanel });
}

export function createKnowledgeEditorSurface(uiHtml, ui) {
    const knowledgeDialog = document.createElement("section");
    knowledgeDialog.id = "local-ui-knowledge-dialog";
    knowledgeDialog.className = "mira-page local-ui-management-page";
    knowledgeDialog.hidden = true;
    knowledgeDialog.innerHTML = `
      <div class="mira-dialog__body local-ui-persona-panel">
        <div class="mira-dialog__header local-ui-model-heading"><div><div class="mira-dialog__title-row local-ui-title-line">${headingMarkup("panel", uiHtml("knowledge.newSharedSource"), {className:"local-ui-knowledge-title"})}${infoButtonMarkup(ui("knowledge.aboutSharedSources"), "local-ui-knowledge-help", "knowledgeInfo")}</div><p id="local-ui-knowledge-help" class="mira-status__help local-ui-info-text" hidden></p></div><div class="mira-menubar__end local-ui-management-title-menu" hidden><template data-editor-settings="${uiHtml("common.sectionSettings")}"></template><div class="local-ui-sidebar-group-menu" role="menu" hidden>${editorMenuItems(uiHtml)}</div></div></div>
        <div class="mira-form mira-form--single-page local-ui-persona-layout">
          <form class="mira-form--new local-ui-create-form local-ui-knowledge-form" novalidate>
            <input type="hidden" name="kind"><input type="hidden" name="id">
            <label><span><span class="local-ui-knowledge-name-label">${uiHtml("common.title")}</span><span class="mira-field__required" aria-hidden="true">*</span></span>${textFieldMarkup({}, {"name":"name","maxlength":"80","required":""})}</label>
            ${descriptionFieldMarkup({id:"local-ui-knowledge-description", label:uiHtml("common.description"), attributes:{name:"description", maxlength:"1000", rows:"5"}})}
            ${sourcePanelMarkup({prefix:"knowledge", ui, uiHtml, help:uiHtml("knowledge.sharedSourcesIndexHelp"), helpLabel:ui("knowledge.aboutSharedSources")})}
            <section class="mira-form__group--plain local-ui-knowledge-open" hidden>${buildList({className:"local-ui-knowledge-open-list local-ui-pane-list", dense:true, scroll:"tall"}).outerHTML}</section>
            <fieldset class="local-ui-knowledge-project-fieldset"><legend class="local-ui-right-pane-subheading">${uiHtml("knowledge.projects")}</legend>${buildList({className:"local-ui-knowledge-projects local-ui-pane-list local-ui-selectable-list", scroll:"short"}).outerHTML}</fieldset>
            ${buildStatus({className:"local-ui-knowledge-error", tone:"error"}).outerHTML}
            <div class="mira-dialog-actions mira-action-row local-ui-create-actions">${buttonMarkup(uiHtml("common.cancel"), {variant:"cancel"})}${buttonMarkup(uiHtml("common.save"), {variant:"save", type:"submit"})}</div>
          </form>
        </div>
      </div>
    `;
    styleForm(knowledgeDialog.querySelector("form"));
    mountEditorSettingsButton(knowledgeDialog);
    return knowledgeDialog;
}

export function createPortfolioMembershipSurface(uiHtml) {
    const portfolioMembershipDialog = document.createElement("section");
    portfolioMembershipDialog.id = "local-ui-portfolio-membership-dialog";
    portfolioMembershipDialog.className = "mira-page local-ui-management-page";
    portfolioMembershipDialog.hidden = true;
    portfolioMembershipDialog.innerHTML = `<div class="mira-dialog__body local-ui-project-panel"><div class="mira-dialog__header local-ui-model-heading">${headingMarkup("panel", uiHtml("project.portfolioMembership"))}</div>${buildList({className:"local-ui-portfolio-membership-list", scroll:"medium", dense:true}).outerHTML}${buildStatus({tone:"error", className:"local-ui-dialog-error"}).outerHTML}<div class="mira-dialog-actions mira-dialog-actions--end mira-dialog-actions--after-list mira-action-row local-ui-dialog-actions">${buttonMarkup(uiHtml("common.save"), {variant:"portfolioSave"})}</div></div>`;
    return portfolioMembershipDialog;
}

export function wirePortfolioMembership({portfolioMembershipDialog, knowledgeUi, projectsUi, ui, api, showManagementPage, showProjectSettings, closeManagementPages, refreshProjectOptions}) {
    function openPortfolioMembership(project) {
      portfolioMembershipDialog.dataset.projectId = project.id;
      const list = portfolioMembershipDialog.querySelector(".local-ui-portfolio-membership-list");
      const portfolios = knowledgeUi.collection("portfolios");
      list.replaceChildren(...portfolios.map((portfolio) => {
        const label = buildListRow("projectChoice");
        const input = buildChoice({flush:true}); input.value = portfolio.id; input.checked = portfolio.projectIds.includes(project.id);
        const name = document.createElement("span");
        name.className = "mira-row__title";
        name.textContent = portfolio.name;
        label.append(name, input);
        return label;
      }));
      prependBulkChoice(list);
      if (!portfolios.length) list.textContent = ui("knowledge.newPortfolio");
      portfolioMembershipDialog.querySelector(".local-ui-dialog-error").textContent = "";
      showManagementPage(portfolioMembershipDialog);
    }
    portfolioMembershipDialog.querySelector(".local-ui-portfolio-membership-save").addEventListener("click", async () => {
      const projectId = portfolioMembershipDialog.dataset.projectId;
      const selected = new Set([...portfolioMembershipDialog.querySelectorAll("label input:checked")].map((input) => input.value));
      const save = portfolioMembershipDialog.querySelector(".local-ui-portfolio-membership-save");
      const portfolios = knowledgeUi.collection("portfolios");
      save.disabled = true;
      try {
        const updated = [];
        for (const portfolio of portfolios) {
          const projectIds = new Set(portfolio.projectIds);
          if (selected.has(portfolio.id)) projectIds.add(projectId); else projectIds.delete(projectId);
          if (JSON.stringify([...projectIds]) === JSON.stringify(portfolio.projectIds)) { updated.push(portfolio); continue; }
          const result = await api(`/_runtime/portfolios/${portfolio.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: portfolio.name, projectIds: [...projectIds] }) });
          updated.push(result.portfolio);
        }
        knowledgeUi.setData({ libraries: knowledgeUi.collection("libraries"), portfolios: updated });
        const project = projectsUi.find(projectId);
        if (project) showProjectSettings(project);
        else closeManagementPages();
        refreshProjectOptions();
      } catch (error) { portfolioMembershipDialog.querySelector(".local-ui-dialog-error").textContent = error.message; }
      finally { save.disabled = false; }
    });
    return openPortfolioMembership;
}
