import { showWorkspaceSearch } from "./workspace-search.js";
import { reportStorage } from "./report-storage.js";
import { editSelectionReport, projectEvidence, resolveEvidence, showProjectReports } from "./project-review-reports.js";
import { showProjectNotes } from "./project-review-notes.js";
import { showHeadingTagResults } from "./heading-tag-results.js";
import { showProjectTags } from "./project-review-tags.js";

const singular = {portfolios:"portfolio", libraries:"library", personas:"persona"};

// Saved workspaces (portfolios, libraries, personas) reuse the project review and report renderers.
// Reports are saved locally under kind+"."+id and are only exported or added to real projects on request.
export function createWorkspaceReports({modelFor, showReportBuilder, openExportFormat, showAppMessage, userProjects, createHouseSelect}) {
  let request;
  const cancel = () => request?.abort();
  const storageScope = work => work.kind + "." + work.record.id;
  // A persona only ever reports on its own contributions, never on another speaker or a user prompt.
  const inScope = (work, item) => work.kind !== "personas" || item.kind || !item.threadId || item.personaId === work.record.id;
  const scoped = work => (work.items || []).filter(item => inScope(work, item));

  async function open(work, {host = work.host, close = () => work.selectSection?.("reports"), draft = null, passages, title} = {}) {
    request?.abort();
    request = new AbortController();
    const signal = work.signal ? AbortSignal.any([work.signal, request.signal]) : request.signal;
    const scope = storageScope(work);
    const onSaved = () => work.selectSection?.("reports");
    try {
      if (draft?.manual) {
        return editSelectionReport({draft, title: work.record.name, storageScope: scope, openExportFormat, onSaved, userProjects, createHouseSelect});
      }
      const explicit = Boolean(passages);
      if (explicit) passages = passages.filter(item => inScope(work, item));
      else {
        // Evidence is read only on explicit Open or Build. Section reports start with no items.
        const all = work.reviewItems ? await work.reviewItems(signal, "tags") : work.items || [];
        signal.throwIfAborted();
        const items = all.filter(item => inScope(work, item) && !item.unavailable);
        const named = draft?.refs?.some?.(ref => ref?.kind) ? new Set(draft.refs.map(ref => ref.id)) : null;
        // A new build offers source content; a draft without external evidence reloads only thread passages.
        const chosen = named ? items.filter(item => named.has(item.id)) :
          items.filter(item => (!item.kind && item.threadId) || (!draft && item.loadText));
        passages = (await resolveEvidence(chosen, signal)).map(projectEvidence);
      }
      if (signal.aborted) return;
      const lookup = work.kind === "personas" && work.lookup ? () => work.lookup(work.record.id) : undefined;
      const {target, generate} = modelFor(null, lookup);
      const name = title || work.record.name;
      const editSelection = rows => {
        if (signal.aborted) return;
        editSelectionReport({rows, title: name, storageScope: scope, openExportFormat, onSaved, userProjects, createHouseSelect});
      };
      const pane = {host, signal, target, close, draft, subset: true, preselect: explicit, onSaved, saveLabel: "Save", editSelection};
      await showReportBuilder(name, passages,
        (messages, settings) => openExportFormat(false, messages, name, "general", settings), generate, pane, scope, []);
    } catch (error) { if (error.name !== "AbortError") await showAppMessage(error.message); }
  }

  async function start(work) {
    request?.abort();
    const context = {ownerKind: singular[work.kind], label: work.record.name};
    try {
      if (work.section === "search") {
        await showWorkspaceSearch({...work,items:scoped(work),scope:storageScope(work),openDraft:draft=>open(work,{draft})});
      } else if (work.passages) {
        await open(work, {passages: work.passages, title: work.title});
      } else if (work.section === "reports") {
        showProjectReports(work.host, reportStorage(storageScope(work), []), work.record.name,
          draft => open(work, {draft}), {heading: "Saved reports", empty: {
            personas:"No reports have been created yet for this persona.",
            portfolios:"No reports have been created yet in this portfolio.",
            libraries:"No reports have been created yet for this shared source."
          }[work.kind]});
      } else if (work.section === "notes") {
        await showProjectNotes({host: work.host, signal: work.signal, items: scoped(work), visitItem: work.visitItem, context});
      } else if (work.section === "tags") {
        if (work.kind === "personas" && work.headingTag) return await showHeadingTagResults({...work,items:scoped(work),showAppMessage,clear:()=>work.selectSection("tags")});
        await showProjectTags({initialTag: work.headingTag, host: work.host, signal: work.signal, items: scoped(work), visitItem: work.visitItem, showAppMessage, context,
          openEvidenceFor: (title, passages) => open(work, {title, passages, close: () => work.selectSection?.("tags")})});
      }
    } catch (error) { if (error.name !== "AbortError") await showAppMessage(error.message); }
  }

  return {start, open, cancel};
}
