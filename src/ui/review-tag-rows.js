import {buildButton, buildChoice, buildListRow, buildStatus} from "./style-central.js";
import {buildPopoverMenu} from "./review-tag-menu.js";
import {noteLabel} from "./review-tag-groups.js";

// One single-line parent card. Columns: copy, note metadata (always reserved), menu, selection.
// env: {selected(id), toggle(id,on), peek(group), open(group), build(group), share(group)|undefined, stale(group), hover(group)}
export function buildTagRow(group, env, registerCheck) {
  const row = buildListRow("review");
  row.classList.add("local-ui-review-tag-row", "mira-row--tag-result", "mira-card--level-1");

  const check = buildChoice({flush: true});
  check.setAttribute("aria-label", "Select " + group.name);
  check.checked = env.selected(group.id);
  check.onchange = () => env.toggle(group.id, check.checked);
  registerCheck(check, group.id);

  const copy = buildButton("", {variant: "thread", className: "local-ui-review-tag-copy"});
  copy.onclick = () => env.peek(group);
  const title = document.createElement("span");
  title.textContent = group.name;
  copy.append(title);
  if (env.stale(group)) {
    const warning = buildStatus({tone: "muted", collapse: true, tag: "span"});
    warning.textContent = "This item changed since it was annotated. Your note and tags are kept, but review them.";
    copy.append(warning);
  }

  const meta = buildStatus({tone: "muted", tag: "span"});
  meta.classList.add("local-ui-review-tag-meta");
  meta.textContent = noteLabel(group);

  const entries = [];
  if (env.open) entries.push(["Open", () => env.open(group)]);
  entries.push(["Build report", () => env.build(group)]);
  if (env.share) entries.push(["Save/Share", () => env.share(group)]);
  const [dots, menu] = buildPopoverMenu(group.name + " options", entries);

  row.title = env.hover(group);
  row.onclick = event => { if (!event.target?.closest?.("input,button,[popover]")) env.peek(group); };
  row.append(copy, meta, dots, check, menu);
  return row;
}
