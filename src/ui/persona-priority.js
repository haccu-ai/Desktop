import { styleMenuFooterItem, styleMenuColumnHeading } from "./control-action-menu.js";
import { menuHeading, dropdownItem, buildDropdown } from "./style-central.js";
import { prioritySvg } from "./icons.js";

export function renderPriorityPicker({ budgets, menu, people, selected, ui, createHouseSelect, configureMenuSurface, positionMenu, onCreate, onImport, applySelection }) {
  const values = budgets.values();
  const order = selected.filter(id => people.some(person => person.id === id));
  const MASTER_FOCUS = {};
  const draw = (focusId, focusPriority = false) => {
    menu.replaceChildren();
    const action = (key, run) => {
      const item = dropdownItem(ui(key), {variant:"action", action:() => {
        if (menu.matches(":popover-open")) menu.hidePopover();
        run();
      }});
      styleMenuFooterItem(item);
      return item;
    };
    const create = action("persona.createNew", onCreate);
    create.classList.add("local-ui-persona-create");
    const importItem = action("persona.importFromPicker", onImport);
    importItem.classList.add("mira-divider");
    menu.append(create, importItem);
    let focus;
    if (people.length > 1) {
      const allSelected = order.length === people.length;
      const master = dropdownItem("", { variant: "participant", selected: allSelected });
      master.classList.add("local-ui-persona-select-all");
      master.setAttribute("aria-checked", allSelected ? "true" : order.length ? "mixed" : "false");
      const label = ui(order.length ? "persona.deselectAll" : "persona.selectAll");
      master.setAttribute("aria-label", label);
      master.dataset.localUiTooltip = label;
      master.addEventListener("click", () => {
        if (order.length) order.length = 0;
        else for (const person of people) if (!order.includes(person.id)) order.push(person.id);
        draw(MASTER_FOCUS);
      });
      menu.append(master);
      if (focusId === MASTER_FOCUS) focus = master;
    }
    const ranked = order.length > 1;
    if (ranked) {
      const icon = document.createElement("span");
      icon.className = "local-ui-priority-heading";
      styleMenuColumnHeading(icon);
      icon.tabIndex = 0;
      icon.setAttribute("role","img");
      icon.setAttribute("aria-label",ui("persona.priorityDescription"));
      icon.dataset.localUiTooltip = ui("persona.priorityHint");
      icon.innerHTML = prioritySvg({size:"md"});
      menu.append(icon);
    }
    if (order.length) {
      const header = menuHeading("Response", "Target length for this speaker’s replies in the next discussion.");
      header.classList.add("local-ui-token-heading", "mira-tooltip--below-end");
      menu.append(header);
    }
    for (const persona of [...order.map(id => people.find(person => person.id === id)), ...people.filter(person => !order.includes(person.id))]) {
      const button = dropdownItem(persona.title, { variant: "participant", selected: order.includes(persona.id) });
      button.setAttribute("aria-label",button.textContent);
      button.addEventListener("click", () => {
        const index = order.indexOf(persona.id);
        if (index >= 0) order.splice(index, 1);
        else order.push(persona.id);
        draw(persona.id);
      });
      menu.append(button);
      if (persona.id === focusId) focus = button;
      if (!order.includes(persona.id)) continue;
      const budget = budgets.field(createHouseSelect,persona,values,(id,value) => { values[id] = value; });
      if (!ranked) { menu.append(budget); continue; }
      const picker = buildDropdown(createHouseSelect, {variant:"priority", label:ui("persona.priorityFor",{name:persona.title})});
      const select = picker.select;
      select.setAttribute("aria-label", ui("persona.priorityFor",{name:persona.title}));
      order.forEach((_, index) => select.add(new Option(String(index + 1), String(index + 1))));
      select.value = String(order.indexOf(persona.id) + 1);
      menu.append(picker.control,budget);
      picker.sync();
      if (persona.id === focusId && focusPriority) focus = picker.trigger;
      select.onchange = () => {
        order.splice(order.indexOf(persona.id), 1);
        order.splice(Number(select.value) - 1, 0, persona.id);
        queueMicrotask(() => draw(persona.id, true));
      };
    }
    if (people.length) {
      const confirm = dropdownItem(ui("common.ok"), {variant:"action", action:async () => {
        if (await applySelection(order)) budgets.save(values);
      }});
      confirm.classList.add("local-ui-persona-confirm");
      styleMenuFooterItem(confirm, true);
      menu.append(confirm);
    }
    configureMenuSurface(menu);
    positionMenu();
    focus?.focus();
  };
  draw();
}
