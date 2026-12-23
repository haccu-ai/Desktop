import { describedItemClass } from "./control-action-menu.js";
import { buildButton } from "./control-button.js";
// Stock and authored triggers share their chrome. Stock triggers keep their native
// roles, event handlers and ownership of the expanded state.
export function enrolMenuTriggers(root) {
  const triggers = root.querySelectorAll('select,[data-slot="select-trigger"],[data-slot="dropdown-menu-trigger"],[data-slot="context-menu-trigger"]');
  for (const trigger of triggers) {
    if (trigger.matches('[data-slot="select-trigger"]') && trigger.closest(".mira-card")) {
      trigger.classList.add("mira-picker");
      trigger.firstElementChild?.classList.add("mira-picker__stock-value");
    }
    if (trigger.localName === "select") trigger.classList.add("mira-picker--native","mira-picker--mounted-native");
    trigger.classList.toggle("mira-menu-trigger", !trigger.matches("select,.mira-picker,.mira-menu-button"));
  }
}

// Application-owned selection controls use one renderer, including controls
// declared in static page templates. Keep upstream DOM adaptation separate.
export function dropdownTrigger({ button = buildButton(""), surface = "card", label, menu } = {}) {
  button.type = "button";
  button.dataset.localUiPickerTrigger = "true";
  button.classList.remove("mira-menu-trigger");
  button.classList.add("mira-picker");
  if (surface === "prompt") button.classList.add("mira-picker--prompt");
  if (label) button.setAttribute("aria-label", label);
  if (menu) {
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", menu);
  }
  return button;
}
export function alignPickerLabel(trigger) {
  trigger.classList.add("mira-picker--aligned-label");
}
export function dropdownItem(label, { variant = "option", selected = false, action } = {}) {
  const button = buildButton(label, {className:variant === "access" ? describedItemClass : undefined});
  const role = { option: "option", radio: "menuitemradio", access: "menuitemradio", participant: "menuitemcheckbox", action: "menuitem" }[variant];
  button.setAttribute("role", role);
  if (variant !== "action") button.setAttribute(variant === "option" ? "aria-selected" : "aria-checked", String(selected));
  if (variant === "option" || variant === "radio") button.classList.add("mira-picker__option");
  if (action) button.addEventListener("click", action);
  return button;
}
export function editorMenuItems(uiHtml) {
  return ["rename", "delete"].map(action => {
    const item = dropdownItem("", {variant:"action"});
    item.dataset.titleAction = action;
    item.innerHTML = uiHtml("common." + action);
    return item.outerHTML;
  }).join("");
}

export { menuHeading } from "./control-action-menu.js";
export function dropdownCaption(label) {
  const caption = document.createElement("span");
  caption.className = "mira-picker__caption";
  caption.dataset.localUiPickerCaption = "true";
  caption.append(label);
  return caption;
}
export function buildDropdownChevron(right = false) {
  const mark = document.createElement("span");
  mark.className = "mira-picker__chevron";
  if (right === true) mark.classList.add("mira-picker__chevron--right");
  mark.setAttribute("aria-hidden", "true");
  return mark;
}

// Keep the browser's disclosure semantics and keyboard handling. The same
// chevron used in pickers follows the parent details element's open state.
export function buildDisclosureSummary(label) {
  const summary = document.createElement("summary");
  summary.className = "mira-heading--disclosure";
  summary.append(buildDropdownChevron(), label);
  return summary;
}

export function dropdownField(variant) {
  const control = document.createElement("span");
  control.className = "mira-picker__field";
  if (variant === "bounded") control.classList.add("mira-picker__field--bounded");
  const trigger = dropdownTrigger({surface: variant === "priority" ? "prompt" : "card"});
  trigger.dataset.slot = "select-trigger";
  if (variant === "colour") {
    trigger.classList.add("mira-picker--swatch");
  }
  if (variant === "priority") control.classList.add("local-ui-priority-control");
  const label = document.createTextNode("");
  trigger.append(dropdownCaption(label));
  if (variant === "colour") {
    const dot = document.createElement("span");
    dot.className = "mira-picker__swatch-dot";
    trigger.append(dot);
    return { control, trigger, label, dot };
  }
  return { control, trigger, label };
}
export function nativeDropdown(attributes = {}) {
  const select = document.createElement("select");
  for (const [name,value] of Object.entries(attributes)) select.setAttribute(name,value);
  select.classList.add("mira-picker--native");
  return select;
}

export function buildDropdown(render, { label, options = [], attributes = {}, variant = "card" } = {}) {
  const select = nativeDropdown(attributes);
  if (label) select.setAttribute("aria-label", label);
  select.append(...options.map(([label, value]) => new Option(label, value)));
  return render(select, variant);
}

export function mountDropdowns(root, render) {
  for (const slot of root.querySelectorAll("template[data-dropdown]")) {
    const attributes = Object.fromEntries([...slot.attributes].filter(a => a.name !== "data-dropdown").map(a => [a.name,a.value]));
    const options = [...slot.content.querySelectorAll("option")].map(o => [o.textContent,o.value]);
    slot.replaceWith(buildDropdown(render, {attributes, options, variant:slot.dataset.dropdown || "card"}).control);
  }
}

export function stylePickerGroup(group, populated = false) {
  group.classList.add("mira-picker-group");
  group.classList.toggle("mira-picker-group--populated", populated);
}

export function enrolModelTrigger(button, vendorTrigger) {
  button.classList.add("mira-picker--model");
  button.dataset.localUiModelPicker = "true";
  button.dataset.localUiStockPickerAdopted = String(vendorTrigger);
}
