import { buildButton, buildFieldLabel, buildTextField } from "./style-central.js";
import { styleActionButton } from "./control-button.js";
import { openReaderContent } from "./reader-pane.js";
import { previewState } from "./reader-preview-state.js";

// Editable report text in the standard reader. Undo changes and Save changes
// sit right of the title and only appear while the text differs from the
// last saved wording; the caller owns persistence and per-brief drafts.
export function openReportPreview({title = "Report preview", text = "", onEdit, onSave, onUndo, dirty = false, signal} = {}) {
  const state = previewState({text,dirty,onEdit,onSave,onUndo});
  let paint = () => {};
  let field = null;
  const session = openReaderContent({
    id:"report-preview", title, signal,
    build({scroll, actions, status}) {
      field = buildTextField({variant:"report",multiline:true,label:"Report text"});
      field.classList.add("local-ui-reader-report");
      field.value = state.text;
      const undo = styleActionButton(buildButton("Undo changes"),"text");
      const save = styleActionButton(buildButton("Save changes"),"text");
      actions.append(undo,save);
      paint = () => {
        undo.hidden = save.hidden = !state.dirty;
        status.textContent = state.failed ? "Could not save changes." : "";
      };
      field.addEventListener("input",() => { state.edit(field.value); paint(); });
      save.onclick = () => { state.save(); paint(); };
      undo.onclick = () => { field.value = state.undo(); paint(); field.focus(); };
      scroll.append(field);
      paint();
    }
  });
  return {
    setText(next, flag = false) {
      state.reset(next,flag);
      if (field) field.value = state.text;
      paint();
    },
    close() { session.close(); }
  };
}

// Only after the workspace has re-authorised every reference. Superseded
// wording is readable, but is never an editable or exportable current report.
export function openArchivedReport({text,pending},signal) {
  return openReaderContent({
    id:"report-archive", title:"Saved report", signal,
    build({scroll}) {
      for (const [label,value] of [["Saved report",text],["Draft",pending]]) {
        if (typeof value !== "string") continue;
        const field=buildTextField({variant:"report",multiline:true,label});
        field.readOnly=true;
        field.value=value;
        field.classList.add("local-ui-reader-report");
        if (pending!==undefined) {
          field.id=label==="Saved report" ? "report-archive-saved" : "report-archive-pending";
          scroll.append(buildFieldLabel(label,field));
        }
        scroll.append(field);
      }
    }
  });
}
