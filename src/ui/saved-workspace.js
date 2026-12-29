import { bindWorkspaceSearch, searchProgress } from "./workspace-search.js";
import { buildWorkspaceNav, WORKSPACE_SECTIONS } from "./workspace-nav.js";
import { workspaceReviewData, storageScope } from "./workspace-review-data.js";
import { createWorkspaceVisit } from "./workspace-visit.js";
import { renderWorkspaceThreads } from "./workspace-threads.js";

const REVIEW = new Set(["notes","tags","reports","search"]);

// Shared tabs, review hosts and scoped review for portfolios, shared sources and personas.
export function createSavedWorkspace({api, ui, readThreadSnapshot, allThreadRecords, threadProjectIds, openConversation,
  openProject, reportSession, showAppMessage, findProject, resolveThreadProject, currentProject}) {
  const data = workspaceReviewData({api,readThreadSnapshot,allThreadRecords,threadProjectIds,findProject,resolveThreadProject,currentProject});
  const mounted = new WeakMap();

  function render({dialog, form, kind, record, panels = {}, onSelect, lookup, coding}) {
    mounted.get(dialog)?.dispose();
    mounted.delete(dialog);
    for (const stale of dialog.querySelectorAll("[data-workspace-nav],[data-workspace-host]")) stale.remove();
    form.hidden = false;
    if (!record || !WORKSPACE_SECTIONS[kind]) return () => {};

    const isCoding = kind === "tasks" || kind === "workspaces";
    if (isCoding && !coding?.loadItems) throw Error("MIRA_CODESEAM_UNBOUND");
    const session = new AbortController();
    dialog.addEventListener("mira-heading-tag", event => select("tags",{headingTag:event.detail}), {signal:session.signal});
    let run;
    const trackSection = bindWorkspaceSearch(dialog, WORKSPACE_SECTIONS[kind][0],
      (name,query) => select(name,{query}), session.signal);
    const active = () => !session.signal.aborted;
    const host = name => {
      const element = document.createElement("section");
      element.className = "mira-form__panel";
      element.dataset.workspaceHost = name;
      element.hidden = true;
      return element;
    };
    const review = host("review"), threads = host("threads");
    const nav = buildWorkspaceNav(kind,name => select(name));
    form.before(nav.element);
    form.after(threads,review);

    const observer = typeof MutationObserver === "function" ? new MutationObserver(() => { if (dialog.hidden) dispose(); }) : null;
    observer?.observe(dialog,{attributes:true,attributeFilter:["hidden"]});
    function dispose() {
      observer?.disconnect();
      if (session.signal.aborted) return;
      session.abort();
      reportSession.cancel();
    }
    mounted.set(dialog,{dispose});

    const visit = createWorkspaceVisit({kind,record,active,readThreadSnapshot,allThreadRecords,openConversation,openProject,
      openProjectFor:isCoding ? () => "general" : data.openProjectFor,onBuildReport,
      showHeading:() => dialog.querySelector("[data-heading-annotations] button:last-child")?.click()});

    function onBuildReport(passages,thread,{title,branch,share,signal} = {}) {
      if (!active()) return;
      const own = kind === "personas" ? passages.filter(p => p.personaId === record.id) : passages;
      if (!own.length) return;
      if (share) return reportSession.shareReader({
        title, signal:AbortSignal.any([signal,session.signal]),
        personaId:kind==="personas"?record.id:null,
        thread, authorised:active
      },own);
      select("reports",{passages:own,title:title || thread.name,threadId:thread.id,branch});
    }

    async function showThreads(signal) {
      try {
        const own = await data.participation(record,signal);
        if (signal.aborted) return;
        const counts = new Map();
        for (const p of own.passages) counts.set(p.threadId,(counts.get(p.threadId) || 0) + 1);
        renderWorkspaceThreads(threads,{ui,threads:own.threads,counts,read:thread => visit.readThread(thread),open:visit.openThread});
      } catch (error) { if (!signal.aborted) await showAppMessage(error.message); }
    }

    async function showReview(name,signal,selection) {
      const progress = name === "search" ? searchProgress(review) : null;
      try {
        const fields = progress && kind === "personas" ? [
          ["instructions","Instructions",form.elements.instructions.value],
          ["model","Model",form.elements.modelBinding.selectedOptions[0]?.textContent]
        ] : [];
        const reviewItems = (request,section) => (isCoding ? coding.loadItems : data.reviewItems)(kind,record,request,section);
        const items = name === "reports" ? [] : await reviewItems(signal,name);
        if (signal.aborted) return;
        await reportSession.startWorkspace({api,host:review,fields,signal,kind,record,section:name,items,reviewItems,...selection,lookup,
          storageScope:storageScope(kind,record.id),visitItem:isCoding ? item => {
            const value=item.parentItem||item;
            if(active() && value.kind==="task" && value.record)return coding.openTask(value.record.id);
            return visit.visitItem(item);
          } : visit.visitItem,selectSection:select,home:()=>select(WORKSPACE_SECTIONS[kind][0])});
      } catch (error) { if (!signal.aborted && error.name !== "AbortError") await showAppMessage(error.message); }
      finally { progress?.remove(); }
    }

    function select(name,selection) {
      if (!active() || (name !== "search" && !WORKSPACE_SECTIONS[kind].includes(name))) return;
      if (name === "search" && !selection?.query) name = WORKSPACE_SECTIONS[kind][0];
      trackSection(name);
      run?.abort();
      reportSession.cancel();
      run = new AbortController();
      const signal = AbortSignal.any([session.signal,run.signal]);
      nav.activate(name);
      for (const [key,elements] of Object.entries(panels)) for (const element of elements) element.hidden = key !== name;
      threads.hidden = name !== "threads";
      review.hidden = !REVIEW.has(name);
      form.hidden = !review.hidden || !threads.hidden;
      threads.replaceChildren();
      review.replaceChildren();
      onSelect?.(name);
      if (name === "threads" && kind === "personas") void showThreads(signal);
      else if (REVIEW.has(name)) void showReview(name,signal,selection);
    }
    return select;
  }
  return {render};
}
