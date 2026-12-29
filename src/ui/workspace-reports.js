import {collapseActiveReader} from "./reader-pane.js";
import { showWorkspaceSearch } from "./workspace-search.js";
import { reportStorage } from "./report-storage.js";
import { editSelectionReport, projectEvidence, showProjectReports } from "./project-review-reports.js";
import { showProjectNotes } from "./project-review-notes.js";
import { showHeadingTagResults } from "./heading-tag-results.js";
import { showProjectTags } from "./project-review-tags.js";

const singular = {workspaces:"workspace",tasks:"task",portfolios:"portfolio", libraries:"library", personas:"persona"};

// Saved workspaces (portfolios, libraries, personas) reuse the project review and report renderers.
// Reports are saved locally under kind+"."+id and are only exported or added to real projects on request.
export function createWorkspaceReports({contextFor,modelFor, showReportBuilder, openExportFormat, showAppMessage, userProjects, createHouseSelect}) {
  let request;
  const cancel = () => request?.abort();
  const storageScope = work => work.kind + "." + work.record.id;
  // A persona only ever reports on its own contributions, never on another speaker or a user prompt.
  const inScope = (work, item) => work.kind !== "personas" || item.kind || !item.threadId || item.personaId === work.record.id;
  const scoped = work => (work.items || []).filter(item => inScope(work, item));

  const tools=(work,signal,openEvidenceFor)=>contextFor?.({signal,openEvidenceFor,scope:storageScope(work),title:work.record.name,
    personaId:work.kind==="personas"?work.record.id:null,visitItem:work.visitItem,
    load:async request=>(work.reviewItems?await work.reviewItems(request,"tags"):work.items||[]).filter(item=>inScope(work,item))});
  async function open(work, {host = work.host, close = () => work.selectSection?.("reports"), draft = null, passages, title, brief} = {}) {
    request?.abort();
    request = new AbortController();
    const signal = work.signal ? AbortSignal.any([work.signal, request.signal]) : request.signal;
    collapseActiveReader();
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
        const named = new Set(draft?.refs?.map(ref=>ref.id));
        passages=items.filter(item=>named.has(item.id) || (!item.kind && item.threadId) || item.loadText).map(projectEvidence);
      }
      if (signal.aborted) return;
      const lookup = work.kind === "personas" && work.lookup ? () => work.lookup(work.record.id) : undefined;
      const {target, generate, checkTarget} = modelFor(null, lookup);
      const name = title || work.record.name;
      const pane = {...tools(work,signal),host,signal,target,checkTarget,close,draft,brief, subset: true, preselect: explicit, onSaved};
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
        await open(work, {passages: work.passages, title: work.title, brief:work.brief, close:work.close});
      } else if (work.section === "reports") {
        return showProjectReports(work.host, reportStorage(storageScope(work), []), work.record.name,
          draft => open(work, {draft,close:draft ? undefined : work.home}), {heading: "Saved reports", empty: {
            workspaces:"No reports have been created yet in this workspace.",
            tasks:"No reports have been created yet in this task.",
            personas:"No reports have been created yet for this persona.",
            portfolios:"No reports have been created yet in this portfolio.",
            libraries:"No reports have been created yet for this shared source."
          }[work.kind]});
      } else if (work.section === "notes") {
        await showProjectNotes({host: work.host, signal: work.signal, items: scoped(work), visitItem: work.visitItem, context});
      } else if (work.section === "tags") {
        if (work.kind === "personas" && work.headingTag) return await showHeadingTagResults({...work,items:scoped(work),showAppMessage,clear:()=>work.selectSection("tags")});
        const openEvidenceFor = (title, passages, brief) => work.selectSection("reports", {title, passages, brief, close: () => work.selectSection?.("tags")});
        await showProjectTags({...tools(work,work.signal,openEvidenceFor),initialTag: work.headingTag, host: work.host, signal: work.signal, items: scoped(work), visitItem: work.visitItem, showAppMessage, context,openEvidenceFor});
      }
    } catch (error) { if (error.name !== "AbortError") await showAppMessage(error.message); }
  }

  return {start, open, cancel};
}
