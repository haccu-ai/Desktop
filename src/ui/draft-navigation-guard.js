export function installDraftNavigationGuard({
  projectCreateForm, projectDialog, personaForm, personaManageDialog,
  knowledgeForm, knowledgeDialog, messageDialog, projectSourceStaging,
  clearPendingProjectSources, closeManagementPages, openMessageDialog, ui, stagedPanels = new Map()
}) {
  const newItemDraftBaselines = new WeakMap();
  let draftNavigationBypass = false;
  let draftWarningPending = false;
  function newItemDraftSignature(form) {
    return JSON.stringify({
      fields: [...new FormData(form)].filter(([, value]) => typeof value === "string"),
      pendingSources: (form === projectCreateForm ? projectSourceStaging.list() : stagedPanels.get(form)?.staged() || []).map((file) => [file.name, file.size, file.lastModified])
    });
  }
  function markNewItemDraftPristine(form) {
    newItemDraftBaselines.set(form, newItemDraftSignature(form));
  }
  function cancelNewItemCreation(form) {
    if (form === projectCreateForm) clearPendingProjectSources();
    stagedPanels.get(form)?.reset();
    form.reset();
    markNewItemDraftPristine(form);
    closeManagementPages();
  }
  for (const form of [projectCreateForm, personaForm, knowledgeForm]) {
    form.querySelector(".local-ui-create-cancel").addEventListener("click", () => cancelNewItemCreation(form));
  }
  function activeDirtyNewItemDraft() {
    const candidates = [
      { page: projectDialog, form: projectCreateForm, isNew: !projectCreateForm.hidden },
      { page: personaManageDialog, form: personaForm, isNew: !personaForm.elements.id.value },
      { page: knowledgeDialog, form: knowledgeForm, isNew: knowledgeForm.dataset.new === "true" }
    ];
    return candidates.find(({ page, form, isNew }) => !page.hidden && isNew && newItemDraftBaselines.has(form) && newItemDraftBaselines.get(form) !== newItemDraftSignature(form)) || null;
  }
  function draftNavigationAction(target) {
    const action = target?.closest?.('a,button,[role="menuitem"],[role="link"]');
    if (!action || messageDialog.contains(action)) return null;
    if (action.closest(".local-ui-chat-tabs,.local-ui-history-controls")) return action;
    if (action.getAttribute("role") === "menuitem") return action;
    if (!action.closest("aside")) return null;
    if (action.matches(".local-ui-collection-toggle-button,.local-ui-sidebar-group-menu-button,.local-ui-sidebar-suboption-menu-button,.local-ui-sidebar-navigation-button")) return null;
    return action;
  }
  document.addEventListener("click", (event) => {
    if (draftNavigationBypass || draftWarningPending) return;
    const draft = activeDirtyNewItemDraft();
    const action = draftNavigationAction(event.target);
    if (!draft || !action || draft.page.contains(action)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    draftWarningPending = true;
    const message = document.createElement("p");
    message.textContent = ui("common.incompleteDraft");
    void openMessageDialog({ content: [message], confirmLabel: ui("common.ok"), variant: "confirm" }).then((leave) => {
      if (!leave || !action.isConnected) return;
      markNewItemDraftPristine(draft.form);
      draftNavigationBypass = true;
      action.click();
      queueMicrotask(() => { draftNavigationBypass = false; });
    }).finally(() => { draftWarningPending = false; });
  }, true);
  return markNewItemDraftPristine;
}
