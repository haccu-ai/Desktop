import {nativeDropdown} from "./control-dropdown.js";
import {buildChoice, buildListRow, reflectBulkChoice} from "./style-central.js";
import {SORT_OPTIONS, sortGroups} from "./review-tag-groups.js";

function buildSortMenu({title, value, onChange}) {
  const select = nativeDropdown();
  select.classList.add("local-ui-review-tag-sort");
  select.setAttribute("aria-label", "Sort " + title.toLowerCase());
  for (const [value, caption] of SORT_OPTIONS) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = caption;
    select.append(option);
  }
  select.value = value;
  select.onchange = () => onChange(select.value);
  return select;
}

// A section header carries its own sort menu and master checkbox; sorting never touches `picks`.
// Returns {head, rows, refresh} where refresh re-reflects the master from the current selection.
export function buildSection({key, title, groups, order, picks, createHouseSelect, onOrder, onSelect}) {
  const head = buildListRow("thread");
  head.classList.add("local-ui-review-tag-head", "mira-row--tag-header");
  head.dataset.group = key;
  const caption = document.createElement("strong");
  caption.textContent = title;
  const sort = buildSortMenu({title, value: order, onChange: value => onOrder(key, value)});
  const master = buildChoice({flush: true});
  head.append(caption, sort, master);
  createHouseSelect?.(sort, "card");

  // A native checkbox clears indeterminate before "change": checked already holds the intended result,
  // so clicking a partial group selects all.
  master.onchange = () => {
    for (const group of groups) picks[master.checked ? "add" : "delete"](group.id);
    onSelect();
  };
  function refresh() {
    const count = groups.filter(group => picks.has(group.id)).length;
    const next = reflectBulkChoice(master, count, groups.length,{completePartial:true});
    master.dataset.localUiTooltip = next;
    master.setAttribute("aria-label", next + " · " + title);
  }
  return {head, rows: sortGroups(groups, order), refresh};
}
