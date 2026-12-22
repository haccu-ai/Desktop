import { buildChoice, buildFieldLabel, buildList, buildListRow, buildTextField, reflectBulkChoice, wireBulkChoice } from "./style-central.js";
import { buildDisclosureSummary } from "./control-dropdown.js";
import { buildTagsEditor } from "./annotation-tags.js";

let uid = 0;

function textArea(brief, key, label, onChange) {
  const wrap = document.createElement("div");
  wrap.className = "mira-stack mira-stack--compact";
  const input = buildTextField({variant:"framed", multiline:true, label});
  input.id = "report-form-" + key + "-" + (++uid);
  input.rows = 2;
  input.value = brief[key] || "";
  input.addEventListener("input", () => { brief[key] = input.value; onChange(); });
  wrap.append(buildFieldLabel(label, input), input);
  return {wrap, input};
}

// Audience, aim, perspectives, notes and report-only themes. All values live in `brief`.
export function buildBrief({brief, personas, knownTags, onChange, signal}) {
  const element = document.createElement("div");
  element.className = "mira-stack mira-stack--editor mira-report-form__brief";

  const audience = textArea(brief, "audience", "Intended audience", onChange);
  const aim = textArea(brief, "aim", "Report aim", onChange);
  const top = document.createElement("div");
  top.className = "mira-form-columns";
  top.append(audience.wrap, aim.wrap);

  const caption = document.createElement("span");
  const details = document.createElement("details");
  details.className = "mira-report-form__perspectives";
  const list = buildList({dense:true});
  const boxes = new Map();
  for (const persona of personas) {
    const row = buildListRow("thread");
    const box = buildChoice({flush:true});
    box.id = "report-form-perspective-" + (++uid);
    const label = document.createElement("label");
    label.htmlFor = box.id;
    label.textContent = persona.name;
    box.addEventListener("change", () => {
      const chosen = new Set(brief.perspectives);
      if (box.checked) chosen.add(persona.id); else chosen.delete(persona.id);
      brief.perspectives.splice(0, brief.perspectives.length, ...personas.filter(p => chosen.has(p.id)).map(p => p.id));
      paintCount();
      onChange();
    });
    boxes.set(persona.id, box);
    row.append(label, box);
    list.append(row);
  }
  details.append(buildDisclosureSummary(caption), list);

  const master = buildChoice({flush:true});
  const slot = document.createElement("span");
  slot.className = "mira-report-form__master-slot";
  slot.append(master);
  wireBulkChoice(master, [...boxes.values()], {completePartial:true});
  master.addEventListener("change", () => {
    const next = personas.filter(p => boxes.get(p.id).checked).map(p => p.id);
    brief.perspectives.splice(0, brief.perspectives.length, ...next);
    paintCount();
    onChange();
  });

  const notesChoice = document.createElement("label");
  notesChoice.className="local-ui-review-include";
  notesChoice.classList.add("mira-report-form__notes");
  const notes = buildChoice({flush:true});
  notes.addEventListener("change", () => { brief.notes = notes.checked; onChange(); });
  notesChoice.append("Include notes",notes);
  notesChoice.dataset.localUiTooltip = "Include notes attached to the selected passages.";

  const middle = document.createElement("div");
  middle.className = "mira-form-columns mira-report-form__options";
  middle.append(details, notesChoice, slot);

  const band = document.createElement("div");
  band.className = "mira-form-band";
  const filter = {allowNew:true, values:brief.terms, knownTags, label:"Tags", placeholder:"Type a tag and press Enter"};
  const dispose = buildTagsEditor(band, null, 0, () => 0, onChange, filter);
  band.querySelector(".mira-annotation__existing-tags")?.classList.add("mira-tooltip--below-end");

  function paintCount() {
    const count = brief.perspectives.length;
    caption.textContent = "Perspectives to include" + (count ? " (" + count + ")" : "");
  }
  function refresh() {
    audience.input.value = brief.audience || "";
    aim.input.value = brief.aim || "";
    notes.checked = Boolean(brief.notes);
    const chosen = new Set(brief.perspectives);
    for (const [id, box] of boxes) box.checked = chosen.has(id);
    reflectBulkChoice(master, [...boxes.values()].filter(box => box.checked).length, boxes.size, {completePartial:true});
    paintCount();
    filter.paint?.();
    filter.sync?.();
  }

  element.append(top, middle, band);
  filter.paint?.();
  refresh();
  signal?.addEventListener("abort", dispose, {once:true});
  return {element, refresh, dispose};
}
