import { buildHeading, buildButton, buildStatus } from "./style-central.js";
import { buildDisclosureSummary } from "./control-dropdown.js";
import { buildBrief } from "./report-form-brief.js";
import { buildEvidence } from "./report-form-evidence.js";

const NO_MODEL = "Connect a chat model in Settings to generate reports or suggest tags.";

function action(label, variant, tip) {
  const wrap = document.createElement("span");
  wrap.className = "mira-report-form__action";
  const button = buildButton(label, {type:null, variant});
  if (tip) { wrap.classList.add("mira-tooltip--below-end"); wrap.dataset.localUiTooltip = tip; button.setAttribute("aria-label", label); }
  wrap.append(button);
  return {wrap, button};
}

// Presentation only: mutates `selected` and `brief` in place and reports through callbacks.
export function mountReportForm({host, signal, passages, selected, brief, personas = [], knownTags, onChange,
    onCancel, onDraft, onPreview, onCreate, onInspect, target, canResume=()=>false}) {
  brief.terms ||= [];
  brief.perspectives ||= [];
  const root = document.createElement("section");
  root.className = "mira-report-form";
  root.setAttribute("aria-label", "Build report");

  const heading = document.createElement("div");
  heading.className = "mira-review-heading";
  const title = buildHeading("page");
  title.tabIndex = -1;
  title.textContent = "Build report";
  const tools = document.createElement("div");
  tools.className = "mira-report-form__actions";
  const cancel = action("Cancel", "action");
  const draft = action("Save draft", "action");
  const modelTip = target ? "Model: " + [target.connection, target.name || target.identity].filter(Boolean).join(" / ") : NO_MODEL;
  const preview = action("Preview", "action", "Preview and edit a report based on the selected material.");
  const create = action("Create report", "primary", modelTip);
  tools.append(cancel.wrap, draft.wrap, preview.wrap, create.wrap);
  heading.append(title, tools);

  const status = buildStatus({collapse:true});
  if (!target && !canResume()) status.textContent = "Connect a model to create a report.";

  const body = document.createElement("div");
  body.className = "mira-stack mira-stack--editor mira-report-form__body";

  let busy = false;
  const notify = () => { sync(); onChange(); };
  const form = buildBrief({brief, personas, knownTags, onChange:notify, signal});
  const evidence = buildEvidence({passages, selected, personas, onChange: notify, onInspect});

  const materials = document.createElement("details");
  materials.className = "mira-report-form__materials";
  materials.open = true;
  const caption = document.createElement("span");
  materials.append(buildDisclosureSummary(caption), evidence.element);
  const note = document.createElement("p");
  note.className = "mira-heading__meta";
  note.textContent = "* Only the selected material will be used. The originals won’t change.";
  body.append(form.element, materials, note);
  root.append(heading, status, body);

  function sync() {
    const count = selected.size;
    caption.textContent = count ? count + " selected · review sources" : "Choose material to include";
    draft.button.disabled = !count || busy;
    preview.button.disabled = create.button.disabled = !count || (!target && !canResume()) || busy;
  }
  const bind = (control, callback) => control.button.addEventListener("click", () => { if (!signal.aborted) callback(); });
  bind(cancel, onCancel);
  bind(draft, onDraft);
  bind(preview, onPreview);
  bind(create, onCreate);

  sync();
  host.replaceChildren(root);
  return {
    status,
    setBusy(value) { busy = Boolean(value); sync(); },
    refresh() { form.refresh(); evidence.refresh(); sync(); }
  };
}
