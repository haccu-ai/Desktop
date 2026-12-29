import { buildChoice } from "./control-choice.js";
export function buildList({scroll, choices = false, dense = false, className = ""} = {}) {
  const list = document.createElement("div");
  list.className = "mira-list" + (scroll ? " mira-list--" + scroll : "");
  if (dense) list.classList.add("mira-list--dense");
  if (choices) list.classList.add("mira-list--choices");
  if (className) list.classList.add(...className.split(/\s+/));
  return list;
}

export function buildRowMeta(text) {
  const meta = document.createElement("span");
  meta.className = "mira-row__meta";
  meta.textContent = text;
  return meta;
}

export function buildColumnRow({ header = false, className = "" } = {}) {
  const row = document.createElement("div");
  row.className = "mira-row--columns" + (header ? " mira-row--heading" : "");
  if (className) row.classList.add(className);
  return row;
}

export function buildColumnCell() {
  const cell = document.createElement("span");
  cell.className = "mira-row__column-caption";
  return cell;
}

export function reserveRowActions(row) {
  row.classList.add("mira-row--with-actions");
}

export function styleChoiceSection(list, section) {
  list.classList.add("mira-choice-list");
  list.dataset.localUiSettingsChoiceList = "true";
  section.dataset.localUiSettingsSubsection = "true";
}

// Native checkboxes clear indeterminate before "change". Derive the next
// action from the rows, not from the browser's newly toggled header value.
export function reflectBulkChoice(master, count, total, {preserveLabel = false, completePartial = false} = {}) {
  master.hidden = total < (completePartial ? 1 : 2);
  master.checked = total > 0 && count === total;
  master.indeterminate = count > 0 && count < total;
  const label = (completePartial ? master.checked : count) ? "Deselect all" : "Select all";
  master.classList.add("mira-tooltip--below-end");
  master.dataset.localUiTooltip = label;
  if (preserveLabel) master.setAttribute("aria-description", label);
  else master.setAttribute("aria-label", label);
  return label;
}

export function toggleBulkRows(rows, isSelected, setSelected, completePartial = false) {
  const select = completePartial ? !rows.every(isSelected) : !rows.some(isSelected);
  for (const row of rows) setSelected(row, select);
}

export function wireBulkChoice(master, inputs, {completePartial = false} = {}) {
  const rows = [...inputs].filter(box => !box.disabled);
  const reflect = () => reflectBulkChoice(master, rows.filter(box => box.checked).length, rows.length, {completePartial});
  master.addEventListener("change", () => {
    toggleBulkRows(rows, box=>box.checked, (box,value)=>{box.checked=value;}, completePartial);
    reflect();
  });
  for (const box of rows) box.addEventListener("change", reflect);
  reflect();
}

export function buildBulkHeader() {
  const header = buildColumnRow({header:true, className:"mira-row--bulk-choice"});
  const master = buildChoice({flush:true});
  return {header, master};
}

export function prependBulkChoice(list) {
  const rows = list.querySelectorAll('input[type="checkbox"]:enabled');
  if (rows.length < 2) return;
  const {header, master} = buildBulkHeader();
  wireBulkChoice(master, rows);
  header.append(master);
  list.prepend(header);
}

export const wireRecentSection = (button, toggle, list, overview) => {
  button.addEventListener("click", () => overview(button));
  toggle.addEventListener("click", () => {
    if (toggle.closest("aside")?.dataset.localUiExpanded === "false") return overview(button);
    list.hidden = !list.hidden;
    toggle.setAttribute("aria-expanded",String(!list.hidden));
  });
};
