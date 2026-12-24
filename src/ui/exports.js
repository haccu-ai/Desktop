import { configureReaderDashboard } from "./reader-footer.js";
import { createReportCapture } from "./report-capture.js";
import { transcriptAnnotations } from "./annotation-hosts.js";
import { archiveSelection } from "./archive-selection.js";
import { buildExportChoice } from "./style-central.js";
import { editSelectionReport } from "./project-review-reports.js";
import { createReportSession } from "./report-builder.js";
import { createReportDashboard, renderDashboardSelection } from "./report-dashboard.js";
import { renderProjectCopies, shareableFile, setupDestinations, setupReportDestinations, createExportSurfaces } from "./export-controls.js";

// Conversation export and collection archive presentation. Domain state remains
// with Threads, Projects and Knowledge and is read through explicit callbacks.
export function createExports({
  threadReportRoute, api, ui, createHouseSelect, exportButton, activeChatTitle, exportFormatDialog,
  archiveDialog, selectionBar, currentProject, userProjects, projects, portfolios,
  allThreadRecords, threadProjectIds, readThreadMessages, activeConversationRow,
  readThreadSnapshot, enrolRightPaneElement, showAppMessage
}) {
  let exportSelectionMode = false;
  let preparedFile, preparedShare, retry, sharedCopy, dialogRevision = 0;
  let pendingTitle, pendingProject, cancelComposition;
  let pendingExportMessages = [], generatedReport = false;
  let selectionSyncScheduled = false;
  let archiveContext = null, archiveOpening = 0, archivePending = false;

  const { selectionSummary, setPreset, selectedRole, setExceptions, exceptionEntries, chatMessageElements, hasExportableContent, selectionTargets, actionRow, choice, exportableMessages,
    speakerMessages, passageIds, unresolved, messageIdentity, annotatedId } = createReportCapture(activeConversationRow);
  const activeThreadId = () => activeConversationRow?.()?.dataset.conversationRow;
  const dashboard = createReportDashboard({
    capture:{selectedRole, setPreset, setExceptions, exceptionEntries, selectionTargets, choice, exportableMessages, passageIds, unresolved, annotatedId},
    activeThreadId, readThreadSnapshot, allThreadRecords, showAppMessage, ui,
    openReport: (...args) => threadReportRoute.openReport(...args),
    closeThreadPane: () => threadReportRoute.closeThreadPane(),
    enterSelectionMode: () => enterSelectionMode(), leaveSelectionMode: () => leaveSelectionMode()
  });
  const messagesFor = format => format === "pdf" || format === "docx"
    ? pendingExportMessages.map(message => speakerMessages.has(message)
      ? {...message, content:message.content.replace(/^\*\*([^\n]+)\*\*(?=\n|$)/, "$1")} : message)
    : pendingExportMessages;
  const lockExportChoices = locked => {
    for (const field of exportFormatDialog.querySelectorAll(".local-ui-export-formats,.local-ui-export-destinations,.mira-dialog__extras")) field.inert = locked;
  };
  const destinationUi = setupReportDestinations(exportFormatDialog, ui);

  const announce = async (status, message) => {
    status.textContent = message;
    await new Promise(resolve => setTimeout(resolve, 2200));
  };

  const archiveDestinations = setupDestinations(archiveDialog, resetArchiveShare);

  let selectionRoute, selectionThread;
  function updateSelectionCount() {
    dashboard.remember(selectionThread);
    renderDashboardSelection(selectionBar, selectionSummary(), ui);
  }
  function leaveSelectionMode() {
    setPreset(null);
    exportSelectionMode = false;
    selectionBar.hidden = true;
    for (const box of document.querySelectorAll("[data-local-ui-export-choice] input:checked")) box.checked = false;
  }
  function enterSelectionMode() {
    const composer = document.querySelector("form.conversation-chat-form");
    if (!composer) return;
    if (selectionBar.parentElement !== composer) composer.prepend(selectionBar);
    selectionRoute = location.hash;
    selectionThread = activeThreadId();
    exportSelectionMode = true;
    selectionBar.hidden = false;
    updateSelectionCount();
  }
  const syncAnnotations = transcriptAnnotations(activeConversationRow,readThreadMessages,activeChatTitle);
  function syncSelectionCheckboxes() {
    if (exportSelectionMode && selectionRoute !== location.hash) leaveSelectionMode();
    const strips = new Set(), entries = [];
    for (const target of selectionTargets()) {
      const strip = actionRow(target);
      if (!strip || !strip.isConnected) continue;
      strips.add(strip);
      entries.push({target,strip});
      if (!choice(target)) {
        strip.append(buildExportChoice(ui(target.classList.contains("chat-message-user")
          ? "export.selectPrompt" : "export.selectResponse"), enterSelectionMode, ui("export.addToReport")));
        dashboard.adopt(target);
      }
      dashboard.bind(target, exportSelectionMode);
    }
    syncAnnotations(entries);
    for (const label of document.querySelectorAll("[data-local-ui-export-choice]")) {
      if (!strips.has(label.parentElement)) label.remove();
    }
    if (exportSelectionMode) updateSelectionCount(); else dashboard.restorePending();
  }
  const scheduleSelectionSync = () => { if (selectionSyncScheduled) return; selectionSyncScheduled = true; requestAnimationFrame(() => { selectionSyncScheduled = false; syncSelectionCheckboxes(); }); };
  const openExportFormat = async (selectedOnly, messages, title, projectId, options = {}) => {
    ++dialogRevision;
    cancelComposition = options.onCancel;
    cancelReport.disabled = false;
    preparedFile = preparedShare = retry = sharedCopy = null;
    lockExportChoices(false);
    pendingTitle = title || activeChatTitle(); pendingProject = projectId || currentProject()?.id || "general";
    generatedReport = options.generatedReport === true;
    pendingExportMessages = messages || exportableMessages(selectedOnly);
    for (const index of options.speakerIndexes || []) speakerMessages.add(pendingExportMessages[index]);
    if (!pendingExportMessages.length) { await showAppMessage(selectedOnly ? ui("export.nothingSelected") : ui("export.noMessages")); return; }
    exportFormatDialog.querySelector(".local-ui-export-count").hidden = !options.caption;
    exportFormatDialog.querySelector(".local-ui-export-count").textContent = options.caption || ui("export.messageCount", { count: pendingExportMessages.length, chatName: pendingTitle });
    const memberships = options.projectIds ?? (!messages ? threadProjectIds(activeConversationRow()?.dataset.conversationRow) : null);
    const owners = memberships ? userProjects().filter(project => memberships.includes(project.id))
      : pendingProject !== "general" ? userProjects().filter(project => project.id === pendingProject) : userProjects();
    renderProjectCopies(exportFormatDialog,owners,ui);
    exportFormatDialog.querySelector(".local-ui-export-status").textContent = "";
    for (const button of exportFormatDialog.querySelectorAll("[data-format]")) button.checked = button.dataset.format === "pdf";
    exportFormatDialog.showModal();
    void destinationUi.reset(api,options.preferShare);
  };
  const storedContentText = (value) => typeof value === "string" ? value : Array.isArray(value) ? value.map(storedContentText).filter(Boolean).join("\n") : value && typeof value === "object" ? storedContentText(value.text ?? value.content ?? value.value ?? "") : "";
  const archiveThreadPayload = async ({id, name}, projectId) => {
    const candidates = await readThreadMessages(id);
    let messages = (Array.isArray(candidates) ? candidates : []).filter(message => !message?.extra?.some(extra => extra.type === "mira-discussion")).map((message) => ({ role: message?.role, content: storedContentText(message?.content ?? message?.text) })).filter((message) => ["user", "assistant"].includes(message.role) && message.content.trim());
    if (!messages.length && activeConversationRow()?.dataset.conversationRow === id) messages = exportableMessages();
    if (!messages.length) throw new Error(`The thread “${name}” has no exportable messages.`);
    return { id, projectId, title: name, messages };
  };
  const {archiveChoice,archiveRow,archiveHeader,archiveBulk,selection} = archiveSelection({
    ui, enrolRightPaneElement, archiveDialog, allThreadRecords, projects, threadProjectIds, archiveThreadPayload
  });
  const openArchiveDialog = async (kind, target, preferShare = false, rows = null) => {
    const record = {id:target.id, name:target.name, projectIds:target.projectIds?.slice()};
    const opening = ++archiveOpening;
    const current = () => opening === archiveOpening && archiveDialog.open;
    archiveContext = null;
    resetArchiveShare();
    archiveDialog.querySelector('[data-format="zip"]').checked = true;

    const titleKey = rows ? "archiveExport.sharedSourcesTitle" : kind === "projects" ? "archiveExport.projectTitle" : kind === "portfolios" ? "archiveExport.portfolioTitle" : "archiveExport.sharedSourcesTitle";
    archiveDialog.querySelector("h2").textContent = ui(titleKey); const list = archiveDialog.querySelector(".local-ui-archive-list"); const status = archiveDialog.querySelector(".local-ui-archive-status"); list.replaceChildren(); status.textContent = ui("common.loading"); if (!archiveDialog.open) archiveDialog.showModal();
    void archiveDestinations.reset(api, preferShare, kind);
    try {
      const snapshot = rows ? null : await readThreadSnapshot();
      if (!current()) return;
      if (rows) list.append(...rows.map(row => archiveRow(row.name)));
      else if (kind === "projects") {
        const records = allThreadRecords(snapshot.records).filter((thread) => threadProjectIds(thread.id).includes(record.id)); const sourceData = await api(`/_runtime/projects/${record.id}/sources`);
        if (!current()) return;
        const all = archiveChoice(ui("archiveExport.allThreads"), "local-ui-archive-all-threads");
        list.append(archiveHeader("", ui("archiveExport.threads")), archiveRow(ui("archiveExport.allThreads"), { first: all })); for (const thread of records) { const checkbox = archiveChoice(thread.name, "local-ui-archive-thread"); checkbox.dataset.threadId = thread.id; list.append(archiveRow(thread.name, { first: checkbox })); }
        archiveBulk(list, all, ".local-ui-archive-thread");
        const sources = archiveChoice(ui("archiveExport.sources"), "local-ui-archive-project-sources"); sources.disabled = !(sourceData.sources || []).length; list.append(archiveRow(ui("archiveExport.sources"), { first: sources }));
      } else if (kind === "portfolios") {
        const selectedProjects = projects.list().filter((project) => record.projectIds.includes(project.id)); const sourceResults = await Promise.all([api(`/_runtime/portfolios/${record.id}/sources`), ...selectedProjects.map((project) => api(`/_runtime/projects/${project.id}/sources`))]);
        if (!current()) return;
        const allThreads = archiveChoice(ui("archiveExport.threads"), "local-ui-archive-all-project-threads"); const allSources = archiveChoice(ui("archiveExport.sources"), "local-ui-archive-all-project-sources");
        list.append(archiveHeader("", ui("archiveExport.threads"), ui("archiveExport.sources")), archiveRow(ui("archiveExport.selectAll"), { first: allThreads, second: allSources })); selectedProjects.forEach((project, index) => { const threadCount = allThreadRecords(snapshot.records).filter((thread) => threadProjectIds(thread.id).includes(project.id)).length; const threads = archiveChoice(`${project.name}: ${ui("archiveExport.threads")}`, "local-ui-archive-project-threads"); threads.dataset.projectId = project.id; threads.disabled = !threadCount; const sources = archiveChoice(`${project.name}: ${ui("archiveExport.sources")}`, "local-ui-archive-project-sources"); sources.dataset.projectId = project.id; sources.disabled = !(sourceResults[index + 1].sources || []).length; list.append(archiveRow(project.name, { first: threads, second: sources })); });
        archiveBulk(list, allThreads, ".local-ui-archive-project-threads");
        archiveBulk(list, allSources, ".local-ui-archive-project-sources");
        const own = archiveChoice(ui("archiveExport.portfolioSources"), "local-ui-archive-portfolio-sources"); own.disabled = !(sourceResults[0].sources || []).length; list.append(archiveRow(ui("archiveExport.portfolioSources"), { first: own }));
      } else {
        const sourceData = await api(`/_runtime/libraries/${record.id}/sources`);
        if (!current()) return;
        const all = archiveChoice(ui("archiveExport.allSources"), "local-ui-archive-all-sources"); list.append(archiveHeader("", ui("archiveExport.sources")), archiveRow(ui("archiveExport.allSources"), { first: all })); for (const source of sourceData.sources || []) { const checkbox = archiveChoice(source.name, "local-ui-archive-source"); checkbox.dataset.sourceName = source.name; list.append(archiveRow(source.name, { first: checkbox })); }
        archiveBulk(list, all, ".local-ui-archive-source");
      }
      status.textContent = "";
      archiveContext = { kind, record, snapshot, titleKey, paths:rows?.map(row=>row.path) };
      resetArchiveShare();
    } catch (error) { if (current()) status.textContent = ui("archiveExport.failed", { error: error.message }); }
  };

  const openSelectedSources = (url, rows, sharing) => {
    const [, , kind, id] = url.split("/");
    return openArchiveDialog(kind,{id,name:ui("archiveExport.sources")},sharing,rows);
  };

  const dismissSelection = () => { dashboard.forget(selectionThread); leaveSelectionMode(); };
  exportButton.addEventListener("click", () => exportSelectionMode ? dismissSelection() : enterSelectionMode());
  const cancelReport = exportFormatDialog.querySelector(".local-ui-export-format-close");
  cancelReport.addEventListener("click", () => {
    cancelComposition?.();
    cancelComposition = undefined;
    exportFormatDialog.close();
  });
  exportFormatDialog.addEventListener("cancel", event => {
    // An accepted native handoff cannot be withdrawn by dismissing this dialog.
    if (cancelReport.disabled) event.preventDefault();
    else { cancelComposition?.(); cancelComposition = undefined; }
  });
  exportFormatDialog.querySelector(".local-ui-export-memory-list").addEventListener("change", ({target}) => {
    if (target.checked) for (const box of exportFormatDialog.querySelectorAll(".local-ui-export-memory")) if (box !== target) box.checked = false;
    exportFormatDialog.querySelector(".local-ui-memory-type").hidden = !target.checked;
  });
  selectionBar.querySelector(".local-ui-export-cancel").addEventListener("click", dismissSelection);
  selectionBar.querySelector(".local-ui-export-selected").addEventListener("click", () => dashboard.build());
  selectionBar.querySelector("[data-share-originals]").addEventListener("click", () => {
    const selected = exportableMessages(true);
    if (!selected.length) return showAppMessage(ui("export.nothingSelected"));
    const active = currentProject();
    const thread = activeConversationRow()?.dataset.conversationRow;
    const memberships = threadProjectIds(thread);
    const projectId = active && memberships.includes(active.id) ? active.id : "general";
    editSelectionReport({title:activeChatTitle(),projectId,projectIds:memberships,openExportFormat,userProjects,createHouseSelect,
      scope:[active?.id,thread,messageIdentity(chatMessageElements().at(-1))],
      rows:selected.map(message=>({...message,id:passageIds.get(message),
        speaker:speakerMessages.has(message) ? message.content.split("\n",1)[0] : undefined}))});
  });
  selectionBar.addEventListener("change", event => {
    const group = event.target.dataset.select;
    if (!group) return;
    const on = group !== "none" && event.target.checked;
    // Role presets rebuild the entire selection, including unmounted history.
    dashboard.forget(selectionThread);
    if (group === "none") setPreset(null); else setPreset(group, on);
    for (const target of selectionTargets()) {
      const box = choice(target), role = target.closest(".chat-message-user") ? "user" : "assistant";
      if (box && (group === "none" || group === role)) box.checked = on;
    }
    updateSelectionCount();
  });

  exportFormatDialog.addEventListener("report-submit", async () => {
    const status = exportFormatDialog.querySelector(".local-ui-export-status");
    const format = exportFormatDialog.querySelector("[data-format]:checked");
    const saveAs = destinationUi.save();
    const selected = destinationUi.selected();
    const pasteApp = /^(web|app)-/.test(selected[0]) ? destinationUi.appName() : null;
    const sheetCue = destinationUi.sheetName();
    const apps = destinationUi.sheet() ? ["sheet"] : selected;
    if (cancelReport.disabled || !exportFormatDialog.open || (!saveAs && !apps.length)) return;
    const system = apps.includes("system");
    const revision = dialogRevision;
    const current = () => revision === dialogRevision && exportFormatDialog.open;
    const savedStatus = text => preparedShare?.copied || retry?.copied ? ui("export.copiesSaved") + " " + text : text;
    let awaitingHandoff = false;
    cancelReport.disabled = true;
    lockExportChoices(true);
    try {
      if (preparedFile && system) {
        await navigator.share({files:[preparedFile],title:pendingTitle});
      } else if (!preparedShare) {
        const sourceProjectId = !sharedCopy && !retry && exportFormatDialog.querySelector(".local-ui-export-memory:checked")?.dataset.projectId || null;
        const addToProject = Boolean(sourceProjectId);
        if (addToProject && !userProjects().some(project => project.id === sourceProjectId)) throw new Error(ui("export.projectRequired"));
        const body = { title:pendingTitle,format:format.value,messages:messagesFor(format.value),addToProject,sourceProjectId,
          memoryType:exportFormatDialog.querySelector(".local-ui-memory-type").value,saveAs,email:false,...(generatedReport && {generatedReport}) };
        if (!saveAs && !system) body.destinations = apps;
        if (sheetCue) {
          await announce(status, ui("export.chooseWindows",{app:sheetCue}));
          if (!current()) return;
        } else status.textContent = ui("export.creating",{format:format.parentElement.textContent.trim()});
        awaitingHandoff = Boolean(body.destinations);
        const {export:receipt} = await api(`/_runtime/projects/${pendingProject}/exports`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
        if (!current()) return;
        if (body.saveAs && !receipt.savedAs) { status.textContent = ui("archiveExport.cancelled"); return; }
        // These copies have already been published. Retrying the file read or
        // the share sheet must never submit the export a second time.
        if (body.destinations) {
          const {failedDestinations:failed, uncertainDestinations:uncertain = []} = receipt;
          const valid = list => Array.isArray(list) && list.every(id => apps.includes(id));
          if (!valid(failed) || !valid(uncertain) || failed.some(id => uncertain.includes(id))) {
            throw new Error();
          }
          awaitingHandoff = false;
          if (receipt.cancelled && apps.length === 1 && apps[0] === "sheet") {
            retry ??= {copied:Boolean(addToProject), uncertain:[]};
            status.textContent = ui(retry.copied ? "export.copiesSavedCancelled" : "archiveExport.cancelled");
            return;
          }
          if (failed.length || uncertain.length) {
            retry ??= {copied:Boolean(addToProject || sharedCopy)};
            status.textContent = savedStatus(destinationUi.partial(failed.length ? selected : [], uncertain.length ? selected : []));
            destinationUi.explain(failed.length ? selected : [], {[selected[0]]:receipt.failureReasons?.[apps[0]]});
            return;
          }
          sharedCopy = Boolean(sharedCopy || addToProject || retry?.copied);
          retry = null;
          cancelComposition = undefined;
          destinationUi.clear();
          if ((pasteApp || apps[0] === "discord" || apps[0] === "whatsapp") && !receipt.cancelled) {
            exportFormatDialog.close();
            if (exportSelectionMode) dismissSelection();
            if (pasteApp) await showAppMessage(ui("export.fileReady",{app:pasteApp}));
            return;
          }
          status.textContent = sharedCopy ? ui("export.copiesSaved") : "";
          if (receipt.fileName && /^\/_runtime\/artifacts\/[0-9a-f-]{36}\/download$/.test(receipt.downloadUrl)) {
            const link = document.createElement("a");
            link.href = receipt.downloadUrl;
            link.download = link.textContent = receipt.fileName;
            status.append(" ", link);
          }
          return;
        }
        if (system) preparedShare = { receipt, format:format.value,
          copied:Boolean(addToProject) };
      }
      if (current() && preparedShare && !preparedFile) {
        const file = await shareableFile(preparedShare.receipt,preparedShare.format);
        if (!current()) return;
        preparedFile = file;
        status.textContent = savedStatus(file.name);
        return;
      }
      if (current()) { cancelComposition = undefined; exportFormatDialog.close(); if (exportSelectionMode) dismissSelection(); }
    } catch (error) {
      if (current() && awaitingHandoff) {
        // A missing receipt does not prove dispatch failed. Do not resend the batch.
        retry ??= {copied:Boolean(sharedCopy)};
        status.textContent = savedStatus(destinationUi.partial([], selected));
      } else if (current() && error.name === "AbortError") {
        status.textContent = preparedShare?.copied ? ui("export.copiesSavedCancelled") : ui("archiveExport.cancelled");
      } else if (current()) status.textContent = savedStatus(ui("errors.exportChat",{error:error.message}));
    } finally {
      if (current()) {
        cancelReport.disabled = false;
        const held = Boolean(preparedShare || retry);
        lockExportChoices(held);
        destinationUi.settle(held);
        if (sharedCopy) exportFormatDialog.querySelector(".mira-dialog__extras").inert = true;
      }
    }
  });
  const archiveButton = archiveDialog.querySelector(".local-ui-archive-create");
  let archiveFile, archiveRevision = 0;
  function resetArchiveShare() {
    archiveRevision++;
    archiveFile = null;
    const sharing = archiveDestinations.sharing();
    const heading = archiveDialog.querySelector("h2");
    if (sharing) heading.textContent = ui("export.share");
    else if (archiveContext) heading.textContent = ui(archiveContext.titleKey);
    archiveButton.disabled = archivePending || !archiveContext || !archiveDestinations.selected();
    if (archiveContext) archiveDialog.querySelector(".local-ui-archive-status").textContent = "";
    archiveButton.textContent = ui(sharing ? "export.next" : "export.exportAction");
  }
  // A queued close can arrive after a new opening.
  archiveDialog.addEventListener("close", () => { if (!archiveDialog.open) resetArchiveShare(); });
  archiveDialog.addEventListener("change", resetArchiveShare);
  archiveDialog.querySelector(".local-ui-archive-close").addEventListener("click", () => archiveDialog.close()); archiveDialog.querySelector(".local-ui-archive-cancel").addEventListener("click", () => archiveDialog.close()); archiveDialog.querySelector(".local-ui-archive-create").addEventListener("click", async () => {
    const status = archiveDialog.querySelector(".local-ui-archive-status"); const createButton = archiveDialog.querySelector(".local-ui-archive-create"); if (!archiveDialog.open || !archiveContext || archivePending || createButton.disabled) return;
    const revision = archiveRevision;
    const current = () => archiveDialog.open && revision === archiveRevision;
    let dispatched = false;
    try {
      createButton.disabled = true;
      if (archiveFile) {
        archivePending = dispatched = true;
        await navigator.share({files:[archiveFile],title:archiveContext.record.name});
        if (current()) archiveDialog.close();
        return;
      }
      status.textContent = ui("archiveExport.creating");
      const { kind, record } = archiveContext;
      const id = record.id;
      const format = archiveDialog.querySelector('input[name="local-ui-archive-format"]:checked').value;
      const destination = archiveDestinations.selected();
      if (!destination) return;
      const body = await selection(archiveContext, format, destination);
      if (!current()) return;
      const hasSelection = body.threads.length || body.includeSources || body.includePortfolioSources || body.sourceNames?.length || body.sourcePaths?.length || body.projects?.some(selection => selection.sources);
      if (!hasSelection) throw new Error(ui("archiveExport.empty"));
      const sheet = archiveDestinations.sheetName();
      if (sheet) {
        archivePending = dispatched = true;
        await announce(status, ui("export.chooseWindows",{app:sheet}));
        if (!current()) return;
      }
      archivePending = dispatched = true;
      const result = await api(`/_runtime/${kind}/${id}/archive-exports`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); if (!current()) return;
      if (destination === "system") {
        const file = await shareableFile(result.export,format);
        if (!current()) return;
        archiveFile = file;
        createButton.textContent = "Choose app";
        status.textContent = file.name;
      } else if (body.destination && (result.export.savedAs || result.export.uncertain) && result.export.shared === false) {
        status.textContent = archiveDestinations.savedFailure(result.export,ui);
      } else if (result.export.savedAs || result.export.shared) archiveDialog.close();
      else status.textContent = ui("archiveExport.cancelled");
    } catch (error) {
      if (current()) status.textContent = error.name === "AbortError" ? ui("archiveExport.cancelled") : ui("archiveExport.failed", { error: error.message });
    } finally {
      if (dispatched) archivePending = false;
      if (dispatched || current()) createButton.disabled = !archiveContext || !archiveDestinations.selected();
    }
  });
  return Object.freeze({ chatMessageElements, hasExportableContent, exportableMessages, openExportFormat, enterSelectionMode, leaveSelectionMode, scheduleSelectionSync, isSelectionMode: () => exportSelectionMode, openArchiveDialog, openSelectedSources });
}

export function mountReportExports({
  ui, uiHtml, createHouseSelect, userProjects, personas, api, projectReports, readThreadSnapshot, allThreadRecords,
  reviewSources, visitItem, threadProjectIds, exports, activeConversationRow, openThreadPane, closeThreadPane, chatModel, selectProjectSection, showAppMessage
}) {
  const reportSession = createReportSession({
    reviewSources, visitItem, createHouseSelect, userProjects, personas, projectReports, readThreadSnapshot, allThreadRecords, threadProjectIds,
    openExportFormat: (...args) => exports().openExportFormat(...args),
    api, openThreadPane, closeThreadPane, chatModel, selectProjectSection, showAppMessage
  });

  configureReaderDashboard(ui, uiHtml);
  const surfaces = createExportSurfaces(uiHtml, createHouseSelect, ui);
  return { reportSession, openReport:reportSession.openReport, ...surfaces };
}

export function mountConversationExports({
  threadReportRoute, api, ui, createHouseSelect, exportButton, threadsUi, threadNavigation, exportFormatDialog, archiveDialog, selectionBar,
  projectsUi, knowledgeUi, allThreadRecords, readThreadSnapshot, enrolRightPaneElement, showAppMessage
}) {
  return createExports({
    threadReportRoute, api, ui, createHouseSelect, exportButton, activeChatTitle: () => {
      const row = threadNavigation.activeConversationRow();
      return threadsUi.displayName(row?.dataset.conversationRow, threadNavigation.titleFor(row));
    }, exportFormatDialog,
    archiveDialog, selectionBar, currentProject:projectsUi.current, userProjects:projectsUi.userRecords, projects:projectsUi,
    portfolios: () => knowledgeUi.collection("portfolios"), allThreadRecords,
    threadProjectIds:projectsUi.idsForConversation, readThreadMessages: threadsUi.readConversationMessages,
    activeConversationRow:threadNavigation.activeConversationRow, readThreadSnapshot, enrolRightPaneElement,
    showAppMessage: (text) => showAppMessage(text)
  });
}
