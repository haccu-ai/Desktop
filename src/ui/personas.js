import { checkPersonaModels } from "./persona-reconnect.js";
import { annotateHeading } from "./annotation-hosts.js";
import { sourcePanelMarkup, createSourcePanel } from "./source-panel.js";
import { buildStatus } from "./control-status.js";
import { styleForm } from "./control-form.js";
import { headingMarkup } from "./control-heading.js";
import { textFieldMarkup, descriptionFieldMarkup, editorMenuItems, infoButtonMarkup, buttonMarkup, mountEditorSettingsButton } from "./style-central.js";
import { wireManagementTitleMenu } from "./management-title-menu.js";
import { createSpeakerBudgets } from "./speaker-budgets.js";
import { confirmDiscussion, discussionTurn } from "./discussion.js";
import { createPersonaDots } from "./persona-dots.js";
import { connectTurnRoster, connectPersonaSelection } from "./conference-models.js";
import { addDescriptionGuide } from "./persona-description.js";
import { createColourPicker } from "./colour-picker.js";
import { buildDropdown } from "./style-central.js";
import { renderPriorityPicker } from "./persona-priority.js";
import { observePersonaReplies, personaColour } from "./persona-replies.js";
import { modelChoices } from "./conference-models.js";
// Persona-domain state. It intentionally exposes explicit snapshot operations
// rather than a shared mutable state object.
export function createPersonas({ storageKey, initialSelections = {} }) {
  let records = [];
  let assignments = {};
  let selections = Object.fromEntries(Object.entries(initialSelections && typeof initialSelections === "object" ? initialSelections : {}).map(([projectId, value]) => [projectId, Array.isArray(value) ? value.map(String) : value ? [String(value)] : []]));
  const save = () => localStorage.setItem(storageKey, JSON.stringify(selections));
  const draftKey = (chat, project) => storageKey + ".draft." + JSON.stringify([chat,project]);
  const activeIds = (projectId) => [...(selections[projectId] || [])];
  return Object.freeze({
    list: () => records.map((record) => ({ ...record })),
    find: (id) => { const record = records.find((candidate) => candidate.id === id); return record && { ...record }; },
    setList: (next) => { records = Array.isArray(next) ? next : []; },
    updateRecord: (record) => { const index = records.findIndex((candidate) => candidate.id === record.id); if (index >= 0) records[index] = record; else records.push(record); },
    stageSelection: (chat, project, ids) => localStorage.setItem(draftKey(chat,project), JSON.stringify(ids)),
    discardSelectionDraft: (chat, project) => localStorage.removeItem(draftKey(chat,project)),
    assignment: (conversationId, projectId) => {
      const draft = localStorage.getItem(draftKey(conversationId,projectId));
      if (draft !== null) {
        try {
          const ids = JSON.parse(draft);
          if (Array.isArray(ids) && ids.every(id => typeof id === "string")) return {projectId,personaIds:ids};
        } catch { /* Use the saved assignment if a draft cannot be read. */ }
      }
      const record = assignments[conversationId]; const selection = record?.selections && typeof record.selections === "object" ? record.selections[projectId] || null : record?.projectId === projectId ? record : null; return selection && { ...selection, personaIds: selection.personaIds ? [...selection.personaIds] : selection.personaIds }; },
    assignments: () => JSON.parse(JSON.stringify(assignments)),
    setAssignments: (next) => { assignments = next && typeof next === "object" ? next : {}; },
    recordSubmissionSelection: (conversationId, projectId, personaIds) => { const record = assignments[conversationId] || { selections: {} }; record.selections ||= {}; record.selections[projectId] = { personaIds: [...(personaIds || []).map(String)] }; assignments[conversationId] = record; },
    async ensureSubmissionSelection(conversationId, projectId, personaIds, api, signal) {
      const selected = [...(personaIds || [])];
      const previous = assignments[conversationId]?.selections?.[projectId]?.personaIds || [];
      if (previous.length !== selected.length || previous.some((id, index) => id !== selected[index])) {
        const result = await api(`/_runtime/chats/${encodeURIComponent(conversationId)}/personas`, {
          method: "PUT", headers: { "content-type": "application/json" },
          ...(signal ? { signal } : {}), body: JSON.stringify({ projectId, personaIds: selected })
        });
        assignments[conversationId] = result.assignment;
      }
      const key = draftKey(conversationId,projectId);
      if (localStorage.getItem(key) === JSON.stringify(selected)) localStorage.removeItem(key);
    },
    turnModels(projectId, chatDefault, ids = activeIds(projectId)) {
      const participants = ids.map(personaId => {
        const persona = records.find(row => row.id === personaId);
        const target = persona?.modelBinding || chatDefault;
        const connectionRevision = modelChoices().find(choice => choice.identity === target)?.revision;
        return { personaId, personaRevision: persona?.revision, target, connectionRevision };
      });
      return {
        modelIdentity: chatDefault || (participants.every(row => row.target) && participants[0]?.target) || null,
        personaTargets: participants.length ? { chatDefault, participants } : null,
      };
    },
    activeIds,
    setActiveIds: (projectId, personaIds, { persist = true } = {}) => { selections[projectId] = [...new Set((personaIds || []).map(String))]; if (persist) save(); },
    selected: (projectId) => { return activeIds(projectId).map(id => records.find(record => record.id === id)).filter(Boolean); },
    removeRecord: (id) => { records = records.filter((record) => record.id !== id); for (const projectId of Object.keys(selections)) selections[projectId] = activeIds(projectId).filter((personaId) => personaId !== id); save(); },
    save
  });
}

// DOM presentation is kept separate from the persona state controller. All
// cross-domain values are supplied as narrow callbacks by main, the composition
// root; this module never imports a stateful peer controller.
export function createPersonaPresentation({ openMessageDialog, savedWorkspace, sources, selector, providers, budgets, openPersonaImport, state, projects, api, ui, menu, trigger, form, dialog, onRosterChange, activeConversationRow, createHouseSelect, configureMenuSurface, wirePromptPopover, showManagementPage, markNewItemDraftPristine, refresh, showAppMessage }) {
  let generation = 0;
  const applySelection = async (personaIds, chatId, fromPicker = false) => {
    const projectId = projects.currentId();
    const hash = location.hash, ticket = ++generation;
    const current = () => ticket === generation && hash === location.hash && projectId === projects.currentId();
    const selectedIds = [...new Set(personaIds.map(String))];
    if (menu.matches(":popover-open")) menu.hidePopover();
    trigger.disabled = true;
    menu.setAttribute("aria-busy", "true");
    try {
      if (fromPicker && selectedIds.length && (!await confirmDiscussion(openMessageDialog) || !current())) return false;
      const conversationId = chatId || location.hash.match(/^#\/chat\/([^/]+)$/)?.[1] || activeConversationRow()?.dataset.conversationRow;
      if (selectedIds.length && (!await checkPersonaModels({ids:selectedIds,state,selector,providers,api,ui,current}) || !current())) return false;
      // The catalogue is captured by the running round. Apply the saved
      // draft at the next Send, before that round acquires its own capture.
      if (conversationId) state.stageSelection(conversationId, projectId, selectedIds);
      onRosterChange(selectedIds);
      state.setActiveIds(projectId, selectedIds);
      refresh();
      return true;
    } catch (error) {
      await showAppMessage(error.message);
    } finally {
      if (ticket === generation) { trigger.disabled = false; menu.removeAttribute("aria-busy"); }
    }
  };
  addDescriptionGuide(form.elements.instructions,ui,"persona");
  const redraw = observePersonaReplies(state.list, ui);
  const field = document.createElement("div");
  field.className = "mira-form__actions--compact local-ui-persona-options";
  const colour = createColourPicker(ui, () => form.dispatchEvent(new Event("input")));
  const adapter = buildDropdown(createHouseSelect, {label:ui("persona.model")});
  const modelSelect = adapter.select;
  modelSelect.name = "modelBinding";
  modelSelect.setAttribute("aria-label",ui("persona.model"));
  field.append(colour.control, adapter.control);
  const missingBinding = buildStatus({collapse:true,className:"mira-status__help"});
  const actions = form.querySelector(".local-ui-create-actions");
  actions.before(field, missingBinding);
  const sourcePanel = createSourcePanel({
    sources, api, ui, root: dialog, prefix: "persona", isVisible: () => !dialog.hidden,
    loadingHtml: `<p>${ui("common.loading")}</p>`,
    endpoint: () => form.elements.id.value ? `/_runtime/personas/${form.elements.id.value}/sources` : null
  });
  const sourcesSection = dialog.querySelector(".local-ui-persona-sources");
  const instructionsPanel = [form.elements.instructions.closest(".mira-form__field")];
  const personaError = dialog.querySelector(".local-ui-persona-error");
  let active = null, selectCurrent = null;
  const feedback = buildStatus({tag:"span", className:"mira-status--saved"});
  let clearFeedback;
  const saveButton = form.querySelector('button[type="submit"]');
  saveButton.after(feedback);
  const renderEditor = (persona = null) => {
    clearTimeout(clearFeedback); feedback.textContent = ""; saveButton.hidden = false;
    colour.set(personaColour(persona || {id:String(state.list().length)}));
    saveButton.textContent = ui("common.save");
    form.dataset.new = String(!persona);
    form.elements.id.value = persona?.id || "";
    const select = form.elements.modelBinding;
    const inherited = new Option(ui("persona.inheritModel"), "");
    const choices = modelChoices();
    select.replaceChildren(inherited);
    const groups = new Map();
    for (const choice of choices) {
      let group = groups.get(choice.connection);
      if (!group) {
        group = document.createElement("optgroup");
        group.label = choice.connection;
        groups.set(choice.connection, group);
        select.append(group);
      }
      group.append(new Option(choice.connection + " / " + choice.name, choice.identity));
    }
    const missing = persona?.modelBinding && !choices.some(choice => choice.identity === persona.modelBinding);
    if (missing) select.add(new Option(ui("persona.unavailableModel"), persona.modelBinding));
    select.onchange = () => {
      if (missing && select.value === persona.modelBinding) selector.describeBinding(missingBinding,select.value);
      else missingBinding.replaceChildren();
    };
    select.value = persona?.modelBinding || ""; adapter.sync(); select.onchange();
    form.elements.title.value = persona?.title || "";
    form.elements.instructions.value = persona?.instructions || "";
    form.elements.title.closest("label").hidden = Boolean(persona);
    form.querySelector(".local-ui-create-cancel").hidden = Boolean(persona);
    dialog.querySelector(".local-ui-management-title-menu").hidden = !persona;
    dialog.querySelector(".local-ui-persona-error").textContent = "";
    const heading = dialog.querySelector("h2");
    heading.textContent = persona?.title || ui("persona.new");
    const record = persona && { id: persona.id, name: persona.title };
    annotateHeading(heading, "persona", record);
    sourcePanel.reset();
    const panels = { instructions: instructionsPanel, model: [missingBinding, field], sources: [sourcesSection] };
    if (!persona) {
      active = null; selectCurrent = null;
      for (const panel of [...instructionsPanel, missingBinding, field, sourcesSection, actions, personaError]) panel.hidden = false;
      savedWorkspace.render({ dialog, form, kind: "personas", record: null, panels, onSelect: () => {} });
      markNewItemDraftPristine(form);
      return;
    }
    const onSelect = (name) => {
      active = { id: persona.id, section: name };
      actions.hidden = personaError.hidden = !["instructions", "model"].includes(name);
      if (name === "sources") void sourcePanel.refresh(); else sourcePanel.invalidate();
    };
    const selectSection = savedWorkspace.render({ dialog, form, kind: "personas", record, panels, onSelect, lookup: id => state.find(id) });
    selectCurrent = selectSection;
    selectSection(active?.id === persona.id ? active.section : "instructions");
    markNewItemDraftPristine(form);
  };
  const renderManager = (selectedId = null) => renderEditor(state.find(selectedId) || null);
  const positionMenu = () => {
    if (!menu.matches(":popover-open")) return;
    const anchor = trigger.getBoundingClientRect();
    const bounds = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(innerWidth - bounds.width - 8, anchor.right - bounds.width));
    const above = anchor.top - bounds.height - 7;
    const top = Math.min(innerHeight - bounds.height - 8, above >= 8 ? above : anchor.bottom + 7);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(Math.max(8, top))}px`;
  };
  const renderMenu = () => renderPriorityPicker({
    budgets, menu, people:state.list(), selected:state.activeIds(projects.currentId()), ui,
    createHouseSelect, configureMenuSurface, positionMenu, applySelection: ids => applySelection(ids, undefined, true),
    onImport:openPersonaImport,
    onCreate:() => { renderManager(); showManagementPage(dialog); }
  });
  const start = () => {
    menu.addEventListener("toggle", () => { const open = menu.matches(":popover-open"); trigger.setAttribute("aria-expanded", String(open)); if (open) positionMenu(); });
    wirePromptPopover(trigger, menu, { prepare: renderMenu, position: positionMenu });
    new ResizeObserver(positionMenu).observe(menu);
    window.addEventListener("resize", positionMenu);
    form.addEventListener("input", () => { clearTimeout(clearFeedback); feedback.textContent = ""; saveButton.hidden = false; });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (saveButton.disabled) return;
      if (!form.elements.instructions.value.trim() && selectCurrent) {
        selectCurrent("instructions");
        form.elements.instructions.focus();
      }
      saveButton.disabled = true;
      const batch = sourcePanel.capture();
      const id = form.elements.id.value;
      const input = { title: form.elements.title.value, instructions: form.elements.instructions.value, colour:colour.value, modelBinding: form.elements.modelBinding.value || null };
      const error = dialog.querySelector(".local-ui-persona-error");
      error.textContent = "";
      try {
        const result = await api(id ? `/_runtime/personas/${id}` : "/_runtime/personas", { method: id ? "PUT" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
        state.updateRecord(result.persona);
        const issue = !id && await sourcePanel.flush(`/_runtime/personas/${result.persona.id}/sources`,batch);
        if (!batch.current()) { refresh(); if (issue) await showAppMessage(issue); return; }
        renderManager(result.persona.id);
        if (issue) { refresh(); await showAppMessage(issue); return; }
        saveButton.hidden = true; feedback.textContent = ui("persona.saved"); redraw();
        clearFeedback = setTimeout(() => { feedback.textContent = ""; saveButton.hidden = false; }, 1800);
        refresh();
      } catch (reason) { if (batch.current()) error.textContent = reason.message; }
      finally { saveButton.disabled = false; }
    });
  };
  return Object.freeze({ start, applySelection, renderMenu, positionMenu, renderEditor, renderManager, sourcePanel });
}

export function createPersonaEditorSurface(uiHtml, ui) {
    const personaManageDialog = document.createElement("section");
    personaManageDialog.id = "local-ui-persona-manage-dialog";
    personaManageDialog.className = "mira-page local-ui-management-page";
    personaManageDialog.hidden = true;
    personaManageDialog.innerHTML = `
      <div class="mira-dialog__body local-ui-persona-panel">
        <div class="mira-dialog__header local-ui-model-heading"><div><div class="mira-dialog__title-row local-ui-title-line">${headingMarkup("panel", uiHtml("persona.new"))}${infoButtonMarkup(ui("persona.about"), "local-ui-persona-manage-help")}</div><p id="local-ui-persona-manage-help" class="mira-status__help local-ui-info-text" hidden>${uiHtml("persona.manageHelp")}</p></div><div class="mira-menubar__end local-ui-management-title-menu" hidden><template data-editor-settings="${uiHtml("common.sectionSettings")}"></template><div class="local-ui-sidebar-group-menu" role="menu" hidden>${editorMenuItems(uiHtml)}</div></div></div>
        <div class="mira-form mira-form--single-page local-ui-persona-layout">
          <form class="mira-form--new local-ui-create-form local-ui-persona-form" novalidate>
            <input type="hidden" name="id">
            <label><span>${uiHtml("persona.title")}<span class="mira-field__required" aria-hidden="true">*</span></span>${textFieldMarkup({placeholder:ui("persona.titlePlaceholder")}, {"name":"title","maxlength":"80","required":""})}</label>
            ${descriptionFieldMarkup({id:"local-ui-persona-description", label:uiHtml("persona.instructions"), required:true, options:{placeholder:ui("persona.instructionsPlaceholder")}, attributes:{name:"instructions", maxlength:"20000", required:"", rows:"12"}})}
            ${sourcePanelMarkup({prefix:"persona", ui, uiHtml})}
            ${buildStatus({className:"local-ui-persona-error", tone:"error"}).outerHTML}
            <div class="mira-dialog-actions mira-action-row local-ui-create-actions">${buttonMarkup(uiHtml("common.cancel"), {variant:"cancel"})}${buttonMarkup(uiHtml("common.save"), {variant:"save", type:"submit"})}</div>
          </form>
        </div>
      </div>
    `;
    styleForm(personaManageDialog.querySelector("form"));
    mountEditorSettingsButton(personaManageDialog);
    return personaManageDialog;
}

export function createConferenceControls({
  personaButton, ui, activeChat, currentProject, personas, selectedPersonas, notify
}) {
  const scope = (id = activeChat()) => JSON.stringify([currentProject(), id]);
  const personaDots = createPersonaDots({trigger:personaButton, ui, scope, roster:selectedPersonas, changed:notify});
  const budgets = createSpeakerBudgets(scope);
  connectTurnRoster(() => {
    const people = selectedPersonas();
    const {personaIds} = personaDots.capture(people.map(person => person.id));
    return people.filter(person => personaIds.includes(person.id));
  });
  function connectTurnSelection(revisionTurn) {
    connectPersonaSelection((chatDefault, initialConversationId) => {
      const project = currentProject();
      const turn = revisionTurn(initialConversationId) ||
        discussionTurn(personaDots.capture(personas.activeIds(project), initialConversationId));
      return {...budgets.capture(turn, initialConversationId), ...personas.turnModels(project, chatDefault, turn.personaIds)};
    });
  }
  return {personaDots, budgets, connectTurnSelection};
}

export function createPersonaRecordOperations({api, state, refresh, confirmDeletion, closeManagementPages}) {
  const operations = Object.freeze({
    async rename(record, title) {
      const result = await api(`/_runtime/personas/${record.id}`, {
        method: "PUT", headers: {"content-type":"application/json"},
        body: JSON.stringify({title, instructions:record.instructions})
      });
      state.updateRecord(result.persona);
      refresh();
    },
    async delete(record) {
      if (!await confirmDeletion(record.name || record.title)) return;
      await api(`/_runtime/personas/${record.id}`, {method:"DELETE"});
      state.removeRecord(record.id);
      closeManagementPages();
      refresh();
    }
  });
  function wireEditorMenu(dialog, form, render, showError) {
    wireManagementTitleMenu(dialog, () => {
      const record = state.find(form.elements.id.value);
      return {
        record, titleSelector:"h2",
        onRename: name => operations.rename(record, name.trim()),
        onDelete: () => operations.delete(record)
      };
    }, render, showError);
  }
  return {operations, wireEditorMenu};
}
