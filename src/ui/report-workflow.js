import { mountReportForm } from "./report-form.js";
import { openReportPreview, openArchivedReport } from "./reader-pane.js";
import { reportStorage } from "./report-storage.js";
import { knownTags, ANNOTATIONS_CHANGED_EVENT } from "./annotation-store.js";
import { changed, missing, reportVersion, reportOutput, orderItems } from "./report-version.js";

// The brief is session state, never an annotation. A persisted version owns its
// exact selection and committed wording. Unapproved edits are kept separately.
export async function showReportBuilder(title, passages, exportSelection, generate, pane, scopeId, threadIds) {
  const store=reportStorage(scopeId,threadIds);
  const {host,signal,target,draft,selectedIds,personas=()=>[]}=pane;
  const initial=draft?.refs?.map(ref=>ref.id) ?? selectedIds;
  const byId=new Map(passages.map(p=>[p.id,p]));
  const selected=new Set(initial ? initial.map(id=>byId.get(id)).filter(Boolean) : pane.preselect ? passages : []);
  const brief={audience:"",aim:"",terms:[],perspectives:[],notes:Boolean(draft?.notes),match:"Any",
    ...structuredClone(draft?.brief ?? pane.brief ?? {})};
  const records=new Map();
  const initialBrief=JSON.stringify(brief);
  // Button availability only. Re-read and verify the actual material before reuse.
  const canResume=()=>Boolean(draft?.text && initial?.length && initialBrief===JSON.stringify(brief) &&
    selected.size===initial.length && initial.every(id=>selected.has(byId.get(id))));
  let preview, revision=0, busy=false, task;
  const invalid=initial && initial.length!==selected.size;
  if (invalid) selected.clear();
  const status=text=>{form.status.textContent=text;};
  const problem=()=>status("This report could not be saved on this device.");
  function invalidate() {
    revision++;
    task?.abort();
    preview?.close();
    preview=null;
    status("");
  }
  function persist(record) {
    try { store.saveDraft(record); return true; }
    catch { problem(); return false; }
  }
  function inspect(p) {
    if (signal.aborted) return;
    Promise.resolve(pane.inspect?.(p)).catch(e=>{if(!signal.aborted)status(e.message);});
  }
  const form=mountReportForm({host,signal,target,passages,selected,brief,personas:personas(),knownTags,
    canResume,onChange:invalidate,onInspect:inspect,onCancel:()=>{invalidate();pane.close();},
    onDraft:()=>run("draft"),onPreview:()=>run("preview"),onCreate:()=>run("create")});
  if (invalid) status(missing);
  document.addEventListener(ANNOTATIONS_CHANGED_EVENT,({detail})=>{
    if (!detail) return;
    const relevant=[...selected].some(p=>p.parentItem?.id===detail.id || (brief.notes && p.id===detail.id));
    if (relevant) { invalidate();status(changed); }
  },{signal});
  function edit(record) {
    preview?.close();
    preview=openReportPreview({
      title:"Report preview",signal,text:record.pending ?? record.text,dirty:record.pending!==undefined,
      onEdit(text) {
        if (text===record.text) delete record.pending; else record.pending=text;
        persist(record);
        return record.pending!==undefined;
      },
      onSave(text) {
        if (!text.trim()) return false;
        const next={...record,text};
        delete next.pending;
        if (!persist(next)) return false;
        record.text=text;delete record.pending;
        return true;
      },
      onUndo(){delete record.pending;persist(record);return record.text;}
    });
  }
  async function run(action) {
    if (busy || !selected.size || signal.aborted) return;
    const epoch=revision;
    task=new AbortController();
    const active=AbortSignal.any([signal,task.signal]);
    const items=orderItems(passages.filter(p=>selected.has(p)),draft?.refs);
    const input=structuredClone(brief);
    const check=()=>{
      active.throwIfAborted();
      if (epoch!==revision) throw new Error(changed);
      if (action!=="draft" && !canResume()) pane.checkTarget?.();
    };
    busy=true;form.setBusy(true);status("");
    try {
      check();
      const version=await reportVersion({items,brief:input,personas:personas(),target,signal:active,reload:pane.reload});
      check();version.validate();
      const {materialKey,evidenceSignature,refs,sources,instructions}=version;
      // A pre-version draft has no brief or model identity, so it is reused only while nothing has been edited.
      const legacy=draft && !draft.versionKey && !revision && draft.evidenceSignature===evidenceSignature ? draft : null;
      const reopening=draft?.materialKey===materialKey ? draft : legacy;
      // Keep explicit saved edits in their original model version across brief changes.
      const versionKey=reopening?.text && reopening.versionKey || version.versionKey;
      const previous=records.get(versionKey) ?? (draft && !revision ? reopening :
        store.drafts().find(r=>r.versionKey===versionKey));
      if (draft && !previous && !revision && action!=="draft") {
        if (action==="preview" && canResume() && !invalid) {
          preview?.close();
          preview=openArchivedReport(draft,signal);
        }
        status(missing);return;
      }
      const record={id:crypto.randomUUID(),name:input.aim.trim()||title,text:"",saved:false,
        ...previous,versionKey,materialKey,evidenceSignature,refs,brief:input,notes:input.notes};
      records.set(versionKey,record);
      if (action==="draft") {
        if (persist(record)) (pane.onSaved ?? pane.close)();
        return;
      }
      if (!record.text) {
        pane.checkTarget?.();
        status("Creating report…");
        const text=await generate("report",sources,active,instructions);
        check();
        const after=await reportVersion({items,brief:input,personas:personas(),target,signal:active,reload:pane.reload});
        check();after.validate();
        if (after.versionKey!==versionKey) throw new Error(changed);
        record.text=text;
        status("");
        persist(record);
      }
      if (action==="preview" || record.pending!==undefined) {edit(record);return;}
      if (!persist({...record,saved:true})) return;
      record.saved=true;
      await exportSelection(reportOutput(record.text,items),{generatedReport:true,caption:"Report from "+title});
    } catch(error) {
      if (!active.aborted) status(error.message);
    } finally {busy=false;if (!signal.aborted) form.setBusy(false);}
  }
}
