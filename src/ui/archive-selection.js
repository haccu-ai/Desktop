import { buildColumnCell, wireBulkChoice } from "./control-list.js";
import { buildListRow, buildChoice } from "./style-central.js";

export function archiveSelection({ui, enrolRightPaneElement, archiveDialog, allThreadRecords, projects, threadProjectIds, archiveThreadPayload}) {
  const archiveChoice = (label, className, checked = false) => { const input = buildChoice({className}); input.checked = checked; input.setAttribute("aria-label", label); return enrolRightPaneElement(input, "choice"); };
  const archiveRow = (label, { className = "", first = null, second = null } = {}) => { const row = buildListRow(second ? "archive" : "singleArchive"); if (className) row.classList.add(...className.split(/\s+/)); const text = document.createElement("span"); text.textContent = label; row.append(text); for (const item of [first, second]) if (item) { const cell = buildColumnCell(); cell.append(item); row.append(cell); } return row; };
  const archiveHeader = (label, first, second = null) => { const row = document.createElement("div"); row.className = `mira-row--columns local-ui-archive-row ${second ? "" : "local-ui-archive-row--single"} mira-row--heading-transparent local-ui-archive-header`; const title = document.createElement("strong"); title.textContent = label; row.append(title); for (const value of [first, second].filter((item) => item !== null)) { const cell = buildColumnCell(); cell.textContent = value; row.append(cell); } return row; };
  const archiveBulk = (list, master, selector) => {
    wireBulkChoice(master, list.querySelectorAll(selector));
    const row = master.closest(".local-ui-archive-row");
    if (![...row.querySelectorAll("input")].some(input => !input.hidden)) row.remove();
  };
  async function selection({kind,record,snapshot,paths}, format, destination) {
    const id = record.id;
      const body = { format, saveAs: destination === "save" || /^(app|web)-/.test(destination), threads: [] };
      if (destination !== "save") body.destination = destination;
      if (paths) {
        body.sourcePaths = paths.slice();
      } else if (kind === "projects") {
        body.selectedThreads = true;
        body.includeSources = archiveDialog.querySelector(".local-ui-archive-project-sources")?.checked === true;
        const ids = [...archiveDialog.querySelectorAll(".local-ui-archive-thread:checked")].map(input => input.dataset.threadId);
        const records = allThreadRecords(snapshot.records).filter(thread => ids.includes(thread.id));
        body.threads = await Promise.all(records.map(thread => archiveThreadPayload(thread, id)));
      } else if (kind === "portfolios") {
        body.includePortfolioSources = archiveDialog.querySelector(".local-ui-archive-portfolio-sources")?.checked === true;
        body.projects = projects.list().filter(project => record.projectIds.includes(project.id)).map(project => ({
          id: project.id,
          threads: archiveDialog.querySelector(`.local-ui-archive-project-threads[data-project-id="${CSS.escape(project.id)}"]`)?.checked === true,
          sources: archiveDialog.querySelector(`.local-ui-archive-project-sources[data-project-id="${CSS.escape(project.id)}"]`)?.checked === true
        })).filter(selection => selection.threads || selection.sources);
        body.threads = await Promise.all(body.projects.filter(selection => selection.threads).flatMap(selection =>
          allThreadRecords(snapshot.records).filter(thread => threadProjectIds(thread.id).includes(selection.id))
            .map(thread => archiveThreadPayload(thread, selection.id))));
      } else {
        body.sourceNames = [...archiveDialog.querySelectorAll(".local-ui-archive-source:checked")].map(input => input.dataset.sourceName);
      }
      return body;
  }
  return {archiveChoice,archiveRow,archiveHeader,archiveBulk,selection};
}
