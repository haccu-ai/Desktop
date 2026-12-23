import {collapseActiveReader} from "./reader-pane.js";
import { searchProject } from "./workspace-search.js";
import {modelChoices} from "./conference-models.js";
import {reportStorage} from "./report-storage.js";
import {editSelectionReport, projectEvidence, showProjectReports} from "./project-review-reports.js";
import {showHeadingTagResults} from "./heading-tag-results.js";
import {showProjectTags} from "./project-review-tags.js";
import {showProjectNotes} from "./project-review-notes.js";
import {reportPassages} from "./report-passages.js";
import {createWorkspaceReports} from "./workspace-reports.js";

import {showReportBuilder} from "./report-workflow.js";
import {reportContext} from "./report-context.js";
export {reportPassages,showReportBuilder};

export function createReportSession({
  projectReports, readThreadSnapshot, allThreadRecords, threadProjectIds,
  openExportFormat, api, openThreadPane, closeThreadPane, chatModel, selectProjectSection, showAppMessage,
  reviewSources, visitItem, userProjects, createHouseSelect, personas
}) {
  let reportRequest;
  // A persona lookup reads its saved binding without loading, selecting or editing any model.
  function modelFor(threadId,lookup) {
    const recipient = () => {
      const choices = modelChoices();
      const primary = () => { const id = chatModel(threadId); return choices.find(row => row.identity === id); };
      if (!lookup) return {choice:primary()};
      const saved = lookup();
      if (!saved) return null;
      const binding = saved.modelBinding || null;
      return {binding,choice:choices.find(row => row.identity === binding) || primary()};
    };
    const first = recipient();
    const target = first?.choice;
    const checkTarget = () => {
      if (!target) throw new Error("Connect a chat model in Settings to generate reports or suggest tags.");
      const now = recipient(), current = now?.choice;
      if (!current || now.binding !== first.binding || current.identity !== target.identity || current.revision !== target.revision ||
          current.connection !== target.connection || current.name !== target.name)
        throw new Error("Selection changed. Create the report again.");
    };
    const generate = async (task,passages,signal,brief) => {
      signal.throwIfAborted();
      checkTarget();
      const body = JSON.stringify({identity:target.identity,connectionRevision:target.revision,task,passages,brief});
      if (new Blob([body]).size > 65536) throw new Error("Select fewer passages for this report.");
      return (await api("/_runtime/reports",{method:"POST",headers:{"content-type":"application/json"},signal,body})).text;
    };
    return {target,generate,checkTarget};
  }
  const contextFor=reportContext({readThreadSnapshot,allThreadRecords,openExportFormat,showAppMessage,createHouseSelect,personas});
  const workspaceReports = createWorkspaceReports({contextFor,modelFor,showReportBuilder,openExportFormat,showAppMessage,userProjects,createHouseSelect});
  async function openReport(threadId,project,options = {}) {
    try {
      reportRequest?.abort();
      workspaceReports.cancel();
      collapseActiveReader();
      const host = project ? projectReports : openThreadPane(threadId);
      reportRequest = new AbortController();
      const signal = reportRequest.signal;
      const scope = project ? "project."+project.id : "thread."+threadId;
      const close = options.close || (project ? () => selectProjectSection(options.draft ? "reports" : "threads") : closeThreadPane);
      let {draft,passages,title} = options;
      if (!project && !options.selectedIds && !passages && !draft) draft=reportStorage(scope,[threadId]).readDraft();
      if (project && draft?.manual) {
        return editSelectionReport({draft,projectId:project.id,title:project.name,openExportFormat,
          onSaved:()=>selectProjectSection("reports")});
      }
      const load=async request=>{
        if (project && reviewSources) return reviewSources(project,request,"tags");
        const snapshot=await readThreadSnapshot();
        request.throwIfAborted();
        const records=allThreadRecords(snapshot.records).filter(r=>project ? threadProjectIds(r.id).includes(project.id) : r.id===threadId);
        const index=new Map(records.map(r=>[r.id,r]));
        return reportPassages(snapshot,records).map(p=>({...p,record:index.get(p.threadId)}));
      };
      const subset=Boolean(passages);
      if (!passages) {
        const items=await load(signal);
        signal.throwIfAborted();
        const named=new Set(draft?.refs?.map(ref=>ref.id));
        passages=items.filter(p=>!p.unavailable && (!p.kind || p.loadText || named.has(p.id))).map(projectEvidence);
      }
      title ||= project?.name || passages[0]?.thread || "Thread";
      const context=contextFor({signal,load,scope,title,projectId:project?.id,visitItem});
      const {target,generate,checkTarget}=modelFor(threadId);
      const pane = {...context,host,signal,target,checkTarget,close,draft,subset,preselect:subset,
        selectedIds:options.selectedIds,brief:options.brief,onSaved:project && (()=>selectProjectSection("reports"))};
      await showReportBuilder(title,passages,(messages, settings) =>
        openExportFormat(false,messages,title,project?.id || "general",{...settings,projectIds:project ? [project.id] : threadProjectIds(threadId)}),generate,pane,scope,passages.map(p=>p.threadId).filter(Boolean));
    } catch (error) { if (error.name !== "AbortError") await showAppMessage(error.message); }
  }
  async function openProjectReview(project,section,headingTag) {
    try {
      reportRequest?.abort();
      workspaceReports.cancel();
      reportRequest = new AbortController();
      const signal = reportRequest.signal;
      projectReports.replaceChildren();

      if (section === "search") return await searchProject({project,host:projectReports,signal,api,query:headingTag,
        reviewSources,visitItem,openDraft:draft=>openReport(null,project,{draft})});
      const items = await reviewSources(project,signal,section);
      if (signal.aborted) return;
      const close = () => selectProjectSection(section);
      const openEvidenceFor = (evidenceTitle,passages,brief) => selectProjectSection("reports",{title:evidenceTitle,passages,close,draft:null,brief});
      const context = {...contextFor({signal,load:req=>reviewSources(project,req,"tags"),scope:"project."+project.id,
        title:project.name,projectId:project.id,visitItem,openEvidenceFor}),host:projectReports, signal, items, visitItem, openEvidenceFor, showAppMessage};
      if (headingTag) return await showHeadingTagResults({...context,headingTag,clear:()=>selectProjectSection("threads")});
      if (section === "notes") await showProjectNotes(context);
      else await showProjectTags(context);
    } catch (error) { if (error.name !== "AbortError") await showAppMessage(error.message); }
  }
  return {
    openReport,
    shareReader({thread, authorised, ...options}, rows) {
      // Recheck just this thread, not every source or note in its workspace.
      const load = async signal => {
        const snapshot = await readThreadSnapshot({only:thread.id});
        signal.throwIfAborted();
        if (snapshot.unavailable || !authorised()) return [];
        const selected = new Map(rows.map(row=>[row.id,row.text]));
        return reportPassages(snapshot,[thread]).filter(row=>selected.get(row.id)===row.text);
      };
      return contextFor({...options,load}).shareItems(rows);
    },
    cancel: () => { reportRequest?.abort(); workspaceReports.cancel(); },
    startWorkspace(work) {
      reportRequest?.abort();
      return workspaceReports.start(work);
    },
    startProject(project,section = "reports",headingTag) {
      workspaceReports.cancel();
      if (section !== "reports") return openProjectReview(project,section,headingTag);
      reportRequest?.abort();
      if (headingTag?.passages) return openReport(null,project,headingTag);
      return showProjectReports(projectReports,reportStorage("project."+project.id,[]),project.name,
        draft=>openReport(null,project,{draft}));
    }
  };
}
