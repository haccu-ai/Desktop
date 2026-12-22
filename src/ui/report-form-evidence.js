import { buildButton, buildChoice, buildList, buildListRow, wireBulkChoice } from "./style-central.js";

import { excerpt, groupPassages, speakerName } from "./report-form-text.js";

// Builds one card per parent thread or source; selection is mutated in place.
export function buildEvidence({passages, selected, personas, onChange, onInspect}) {
  const list = buildList({dense:true, className:"mira-report-form__evidence"});

  function draw() {
    list.replaceChildren();
    for (const group of groupPassages(passages)) {
      const card = document.createElement("div");
      card.className = "mira-report-form__group";
      const header = buildListRow("thread");
      const title = document.createElement("strong");
      title.textContent = title.title = group.title;
      const master = buildChoice({flush:true});
      master.classList.add("mira-report-form__master");
      header.append(title, master);
      card.append(header);
      const boxes = new Map();
      for (const passage of group.items) {
        const row = buildListRow("review");
        row.classList.add("mira-report-form__passage", "mira-card--level-1");
        const who = document.createElement("span");
        who.className = "mira-report-form__speaker";
        who.textContent = who.title = speakerName(passage, personas);
        const open = buildButton(excerpt(passage.text), {variant:"thread"});
        open.title = passage.text;
        open.onclick = () => onInspect(passage);
        const box = buildChoice({flush:true});
        box.checked = selected.has(passage);
        box.setAttribute("aria-label", [group.title, who.textContent, passage.text].join(" · "));
        box.addEventListener("change", () => {
          if (box.checked) selected.add(passage); else selected.delete(passage);
          onChange();
        });
        boxes.set(passage, box);
        row.append(who, open, box);
        card.append(row);
      }
      wireBulkChoice(master, boxes.values(), {completePartial:true});
      master.addEventListener("change", () => {
        for (const [passage, box] of boxes) {
          if (box.checked) selected.add(passage); else selected.delete(passage);
        }
        onChange();
      });
      list.append(card);
    }
  }
  draw();
  return {element:list, refresh:draw};
}
