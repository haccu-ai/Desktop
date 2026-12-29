import { buildChoice, dropdownItem } from "./style-central.js";
import { listActionChoices } from "./list-actions.js";

export function projectCheckbox(name) {
  const input = buildChoice({flush:true});
  input.setAttribute("aria-label", name);
  return input;
}

// A row menu always acts on its own thread, whatever else is checked.
export function projectThreadActions({record, menu, close, run, choices = listActionChoices}) {
  let busy = false;
  for (const [label, kind] of choices) {
    menu.append(dropdownItem(label, { variant:"action", action:async () => {
      if (busy) return;
      close();
      busy = true;
      try { await run(kind, [record]); }
      finally { busy = false; }
    }}));
  }
}
