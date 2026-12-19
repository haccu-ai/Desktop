import { fileDropMarkup } from "./control-field.js";
import { addDescriptionGuide } from "./persona-description.js";
import { sectionTabMarkup } from "./control-tab.js";
import { buildList, prependBulkChoice } from "./control-list.js";
import { buildStatus } from "./control-status.js";
import { styleForm } from "./control-form.js";
import { headingMarkup } from "./control-heading.js";
import { textFieldMarkup, descriptionFieldMarkup, editorMenuItems, infoButtonMarkup, buttonMarkup, buildListRow, mountEditorSettingsButton } from "./style-central.js";
import { buildChoice } from "./style-central.js";
export function wireProjectCreation({
  projectCreateForm, projectDialog, ui, api, projectSourceStaging, projectsUi, knowledgeUi,
  threadProjectIds, refreshProjectOptions, clearPendingProjectSources, openProjectPage, showProjectSettings
}) {
  function checkedProjectCreateValues(name) {
    return [...projectCreateForm.querySelectorAll(`input[name="${name}"]:checked`)].map((input) => input.value);
  }

  addDescriptionGuide(projectCreateForm.elements.summary, ui, "project");
  let submitting = false;
  projectCreateForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submitting) return;
    const nameField = projectCreateForm.elements.name;
    const nameLabel = nameField.closest("label");
    const name = nameField.value.trim();
    if (!name) {
      nameField.setAttribute("aria-invalid", "true");
      nameLabel.dataset.localUiTooltip = ui("project.nameRequired");
      nameField.focus();
      return;
    }
    nameField.removeAttribute("aria-invalid");
    delete nameLabel.dataset.localUiTooltip;
    submitting = true;
    try {
      const files = [...projectSourceStaging.selected()];
      const selection = {
        portfolioIds: checkedProjectCreateValues("portfolioIds"),
        libraryIds: checkedProjectCreateValues("libraryIds"),
        threadIds: checkedProjectCreateValues("threadIds")
      };
      const result = await api("/_runtime/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          summary: projectCreateForm.elements.summary.value.trim(),
          ...selection
        })
      });
      const paths = [];
      try {
        for (const file of files) {
          const upload = await api(`/_runtime/projects/${result.project.id}/sources?name=${encodeURIComponent(file.name)}`, {
            method: "POST",
            headers: { "content-type": file.type || "application/octet-stream", "if-none-match": "*", "x-mira-project-created": result.project.createdAt },
            body: await file.arrayBuffer()
          });
          paths.push(upload.source.path);
        }
      } catch (sourceError) {
        try {
          await api(`/_runtime/projects/${result.project.id}?rollback`, {
            method: "DELETE", headers: { "content-type": "application/json" },
            body: JSON.stringify({ project: result.project, ...selection, paths })
          });
        } catch (cleanupError) {
          if (!projectsUi.has(result.project.id)) projectsUi.updateRecord(result.project);
          refreshProjectOptions();
          throw new Error(`${sourceError.message}. The incomplete project could not be removed automatically: ${cleanupError.message}`);
        }
        throw sourceError;
      }
      if (!Array.isArray(result.threadIds)) {
        const attachKnowledge = async (kind, records, selectedIds) => Promise.all(records.map(async (record) => {
          if (!selectedIds.includes(record.id)) return record;
          const projectIds = [...new Set([...record.projectIds, result.project.id])];
          const response = await api(`/_runtime/${kind}/${record.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: record.name, projectIds }) });
          return response[kind === "portfolios" ? "portfolio" : "library"];
        }));
        const [portfolios, libraries] = await Promise.all([
          attachKnowledge("portfolios", knowledgeUi.collection("portfolios"), selection.portfolioIds),
          attachKnowledge("libraries", knowledgeUi.collection("libraries"), selection.libraryIds)
        ]);
        knowledgeUi.setData({ portfolios, libraries });
        await Promise.all(selection.threadIds.map(async (threadId) => {
          const projectIds = [...new Set([...threadProjectIds(threadId), result.project.id])];
          await api(`/_runtime/chats/${encodeURIComponent(threadId)}/projects`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectIds }) });
          projectsUi.recordSubmissionMembership(threadId, projectIds);
        }));
        result.threadIds = selection.threadIds;
      }
      projectsUi.updateRecord(result.project);
      knowledgeUi.setData({ portfolios: Array.isArray(result.portfolios) ? result.portfolios : knowledgeUi.collection("portfolios"), libraries: Array.isArray(result.libraries) ? result.libraries : knowledgeUi.collection("libraries") });
      for (const threadId of result.threadIds || []) projectsUi.recordSubmissionMembership(threadId, [...new Set([...threadProjectIds(threadId), result.project.id])]);
      clearPendingProjectSources();
      await openProjectPage(result.project);
      if (!projectDialog.hidden && !projectCreateForm.hidden) showProjectSettings(result.project);
    } catch (error) { projectDialog.querySelector(".local-ui-project-error").textContent = error.message; }
    finally { submitting = false; }
  });
  projectCreateForm.elements.name.addEventListener("input", (event) => {
    if (!event.currentTarget.value.trim()) return;
    event.currentTarget.removeAttribute("aria-invalid");
    delete event.currentTarget.closest("label").dataset.localUiTooltip;
  });
}

export function createProjectEditorSurfaces(uiHtml, ui) {
    const projectDetailsPage = document.createElement("section");
    projectDetailsPage.id = "local-ui-project-details";
    projectDetailsPage.className = "mira-page local-ui-management-page";
    projectDetailsPage.hidden = true;
    projectDetailsPage.innerHTML = `
      <div>
        <header class="mira-page__heading local-ui-right-pane-header">${headingMarkup("panel", uiHtml("project.editDetails"))}</header>
        <form class="mira-form--offset">
          <label><span>${uiHtml("project.name")}</span>${textFieldMarkup({type:"text"}, {"name":"name","maxlength":"80","required":""})}</label>
          <label><span>${uiHtml("project.summary")}</span>${textFieldMarkup({multiline:true}, {"name":"summary","maxlength":"1000","rows":"6"})}</label>
          ${buildStatus({tone:"error", role:"alert"}).outerHTML}
          <div class="mira-dialog-actions mira-action-row local-ui-create-actions">${buttonMarkup(uiHtml("project.saveDetails"), {variant:"save", type:"submit"})}</div>
        </form>
      </div>
    `;

    styleForm(projectDetailsPage.querySelector("form"));
    const projectDialog = document.createElement("section");
    projectDialog.id = "local-ui-project-dialog";
    projectDialog.className = "mira-page mira-page--workspace local-ui-management-page";
    projectDialog.hidden = true;
    projectDialog.innerHTML = `
      <div class="mira-dialog__body mira-page__shell--conversation local-ui-project-panel">
        <div class="mira-dialog__header local-ui-model-heading"><div><span class="mira-heading__meta mira-page__intro" data-project-trail hidden>${uiHtml("export.project")}</span><div class="mira-dialog__title-row local-ui-title-line">${headingMarkup("panel", uiHtml("project.new"), {className:"local-ui-project-title"})}${infoButtonMarkup(ui("project.about"), "local-ui-project-help", "projectInfo")}</div><p id="local-ui-project-help" class="mira-status__help local-ui-info-text" hidden>${uiHtml("project.help")}</p></div><div class="mira-menubar__end local-ui-management-title-menu" hidden><template data-editor-settings="${uiHtml("common.sectionSettings")}"></template><div class="local-ui-sidebar-group-menu" role="menu" hidden>${editorMenuItems(uiHtml)}</div></div></div>
        <form class="mira-form--new local-ui-create-form local-ui-project-create" hidden novalidate>
          <label><span>${uiHtml("project.name")}<span class="mira-field__required" aria-hidden="true">*</span></span>${textFieldMarkup({}, {"name":"name","maxlength":"80","required":"","autofocus":""})}</label>
          ${descriptionFieldMarkup({id:"local-ui-project-create-description", label:uiHtml("project.summary"), attributes:{name:"summary", maxlength:"1000", rows:"5"}})}
          <fieldset class="mira-form__group mira-form__group--sources"><legend class="local-ui-right-pane-subheading">${uiHtml("project.sources")}</legend>${fileDropMarkup(ui("sources.drag"), ui("sources.browse"))}${buildList({className:"local-ui-project-create-source-list local-ui-pane-list", dense:true}).outerHTML}</fieldset>
          <div class="mira-form__group--sections">
            <fieldset data-project-create-membership="portfolios"><legend class="local-ui-right-pane-subheading">${uiHtml("navigation.portfolios")}</legend><div></div></fieldset>
            <fieldset data-project-create-membership="libraries"><legend class="local-ui-right-pane-subheading">${uiHtml("navigation.sharedSources")}</legend><div></div></fieldset>
            <fieldset data-project-create-membership="threads"><legend class="local-ui-right-pane-subheading">${uiHtml("project.threads")}</legend><div></div></fieldset>
          </div>
          ${buildStatus({className:"local-ui-project-error", tone:"error"}).outerHTML}<div class="mira-dialog-actions mira-action-row local-ui-create-actions">${buttonMarkup(uiHtml("common.cancel"), {variant:"cancel"})}${buttonMarkup(uiHtml("common.save"), {variant:"save", type:"submit"})}</div>
        </form>
        <div class="mira-form__sections local-ui-project-settings">
          <nav class="mira-tabs mira-tabs--sections" aria-label="${uiHtml("project.contents")}">${sectionTabMarkup(`${buttonMarkup(uiHtml("project.threads"), {attributes:{"data-project-section":"threads","aria-current":"page","data-local-ui-tooltip":ui("project.threadsTooltip")}})}`, {active:true})}${sectionTabMarkup(`${buttonMarkup(uiHtml("project.sources"), {attributes:{"data-project-section":"sources","data-local-ui-tooltip":ui("project.sourcesTooltip")}})}`)}${sectionTabMarkup(`${buttonMarkup(uiHtml("project.addTab"), {attributes:{"data-project-section":"add","data-local-ui-tooltip":ui("project.addTabTooltip")}})}`, {trailing:true})}${sectionTabMarkup(buttonMarkup("Notes",{attributes:{"data-project-section":"notes","data-local-ui-tooltip":"Find notes and return to a passage"}}))}${sectionTabMarkup(buttonMarkup("Tags",{attributes:{"data-project-section":"tags","data-local-ui-tooltip":"Manage tags and find tagged passages"}}))}${sectionTabMarkup(`${buttonMarkup(uiHtml("project.reports"), {attributes:{"data-project-section":"reports","data-local-ui-tooltip":ui("project.reportsTooltip")}})}`)}</nav>
          <section data-project-target="add" hidden>${headingMarkup("section", uiHtml("project.addTabTooltip"))}${buildList({className:"local-ui-thread-manager-list local-ui-pane-list", scroll:"medium", dense:true}).outerHTML}<div class="mira-dialog-actions mira-dialog-actions--end mira-dialog-actions--after-list mira-action-row local-ui-dialog-actions">${buttonMarkup(uiHtml("common.cancel"), {variant:"membershipCancel"})}${buttonMarkup(uiHtml("project.addThreads"), {variant:"membershipAdd"})}</div></section>
          <section data-project-target="reports" hidden></section>
          <section class="mira-list--section" data-project-target="threads">${buildList({className:"mira-list--selection local-ui-project-thread-list local-ui-pane-list", scroll:"tall", dense:true}).outerHTML}</section>
          <section class="mira-form--drop-section local-ui-project-sources" data-project-target="sources" hidden>${fileDropMarkup(ui("sources.drag"), ui("sources.browse"))}${buildStatus({className:"local-ui-source-status", tag:"div"}).outerHTML}${buildList({className:"local-ui-source-list local-ui-pane-list", scroll:"medium"}).outerHTML}</section>
        </div>
      </div>
    `;
    styleForm(projectDialog.querySelector("form"));
    mountEditorSettingsButton(projectDialog);
    return {projectDetailsPage,projectDialog};
}

export function populateProjectChoices({projectCreateForm, knowledgeUi, allThreadRecords, enrolRightPaneElement}) {
      const groups = [
        ["portfolios", knowledgeUi.collection("portfolios").map((record) => ({ id: record.id, name: record.name }))],
        ["libraries", knowledgeUi.collection("libraries").map((record) => ({ id: record.id, name: record.name }))],
        ["threads", allThreadRecords()]
      ];
      for (const [kind, records] of groups) {
        const fieldset = projectCreateForm.querySelector(`[data-project-create-membership="${kind}"]`);
        const list = fieldset.querySelector("div");
        fieldset.hidden = records.length === 0;
        list.className = "mira-list mira-list--short local-ui-pane-list local-ui-selectable-list";
        list.replaceChildren(...records.map((record) => {
          const label = buildListRow("projectChoice");
          const input = buildChoice({flush:true});
          enrolRightPaneElement(input, "choice");
          input.name = kind === "portfolios" ? "portfolioIds" : kind === "libraries" ? "libraryIds" : "threadIds";
          input.value = record.id;
          input.checked = kind === "threads" && record.id === projectCreateForm.dataset.initialThread;
          const title = document.createElement("span");
          title.className = "mira-row__title local-ui-selectable-title";
          title.textContent = record.name;
          label.append(title, input);
          return label;
        }));
        prependBulkChoice(list);
      }
    }
