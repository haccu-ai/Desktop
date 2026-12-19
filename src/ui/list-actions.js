import { buildButton, buildChoice, buildDropdown } from "./style-central.js";
import { buildColumnRow, wireBulkChoice } from "./control-list.js";

// One descriptor for the bulk Actions picker and any single-row menu.
export const listActionChoices = Object.freeze([["Export","save"],["Share","share"],["Remove","remove"],["Delete","delete"]]);

// Share the controls, not ownership of the selected documents or conversations.
export function listActions({createHouseSelect, openMessageDialog, showAppMessage, ui}) {
  const pending = new WeakSet();
  function confirm(action, owner, locations = []) {
    const key = "mira-list-warning:" + owner + ":" + action;
    const skip = localStorage.getItem(key) === "true";
    const deleting = action === "delete";
    // Even after opting out of the warning, always disclose other affected locations.
    if (skip && !locations.length) return true;
    const content = [];
    if (!skip) {
      const text = document.createElement("p");
      text.textContent = deleting
        ? "Caution, continuing will delete these items from the app completely." + (owner === "threads" ? "" : " It will not delete or affect the file on disk.")
        : "This will remove these item(s) from this " + ({projects:"project",threads:"project",portfolios:"portfolio",personas:"persona",libraries:"library"})[owner] + " without deleting them.";
      content.push(text);
    }
    if (locations.length) {
      const list = document.createElement("ul"); list.className = "mira-list mira-list--short";
      for (const location of locations) {
        const item = document.createElement("li"); item.textContent = location; list.append(item);
      }
      content.push(list);
    }
    return openMessageDialog({content, confirmLabel:ui("common.ok"), rememberRemoval:skip ? false : key,
      variant:deleting ? "delete" : "confirm"});
  }
  function mount(list, rows, run, {minimum = 1} = {}) {
    if (list.nextElementSibling?.matches("[data-list-submit]")) list.nextElementSibling.remove();
    if (rows.length < minimum) return;
    const header = buildColumnRow({header:true,className:"mira-row--bulk-choice"});
    const master = buildChoice({flush:true});
    const picker = buildDropdown(createHouseSelect,{label:"Actions",variant:"bounded",
      options:[["Actions",""],...listActionChoices]});
    const footer = document.createElement("div");
    footer.className = "mira-dialog-actions mira-dialog-actions--end mira-action-row";
    footer.dataset.listSubmit = "";
    const ok = buildButton(ui("common.ok"),{variant:"primary"});
    footer.append(ok);
    const update = () => {
      const any = rows.some(({box}) => box.checked);
      footer.hidden = !any;
      ok.disabled = pending.has(list) || !any || !picker.select.value;
    };
    for (const {box} of rows) {
      box.dataset.localUiFloatingItem = "Select for actions";
      box.addEventListener("change",update);
    }
    wireBulkChoice(master, rows.map(row => row.box));
    master.addEventListener("change",update);
    picker.select.addEventListener("change",update);
    ok.onclick = async () => {
      if (ok.disabled || pending.has(list) || !list.contains(header)) return;
      const selected = rows.filter(row => row.box.checked);
      const current = () => list.contains(header) && list.isConnected && !list.closest("[hidden]") &&
        rows.every(row => row.box.checked === selected.includes(row));
      pending.add(list); update();
      try { await run(picker.select.value, selected.map(row => row.record), current); }
      catch (error) { if (current()) await showAppMessage(error.message); }
      finally {
        pending.delete(list);
        list.querySelector("[data-list-action]")?.dispatchEvent(new Event("change"));
      }
    };
    picker.select.dataset.listAction = "";
    header.append(picker.control,master);
    list.prepend(header); list.after(footer);
    update();
  }
  return {mount,confirm};
}
