import { buildButton } from "./control-button.js";
import { buildTextField, buildSearchLabel, buildSearchHost } from "./control-field.js";
import { iconMarkup } from "./icons.js";

// Keep the button in the layout. The field opens behind it, towards the title.
export function buildInlineSearch(label, onSubmit) {
  const host = buildSearchHost(Boolean(onSubmit));
  const field = buildSearchLabel();
  field.classList.add("local-ui-project-search");
  field.hidden = true;
  const input = buildTextField({variant:"areaSearch", type:"search", placeholder:label, label});
  field.append(input);
  const button = buildButton("", {variant:"icon",className:"local-ui-thread-search"});
  button.innerHTML = iconMarkup("search");
  button.setAttribute("aria-label",label);
  button.dataset.localUiTooltip = label;
  const expanded = active => button.setAttribute("aria-expanded",String(active));
  expanded(false);
  const submit = () => {
    if (onSubmit) onSubmit(input.value.trim());
    else input.dispatchEvent(new Event("input"));
  };
  const close = () => {
    field.hidden = true;
    expanded(false);
  };
  if (onSubmit) {
    host.addEventListener("mira-search-reset", () => { input.value = ""; close(); });
  }
  button.addEventListener("click", () => {
    if (!field.hidden) { submit(); return; }
    field.hidden = false;
    input.focus();
  });
  input.addEventListener("focus", () => expanded(true));
  host.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (input.value || onSubmit) { input.value = ""; submit(); }
      close();
      button.focus();
    } else if (event.target === input && event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      submit();
    }
  });
  host.addEventListener("focusout", event => {
    if (!host.contains(event.relatedTarget) && !input.value) close();
  });
  host.append(field,button);
  return host;
}
