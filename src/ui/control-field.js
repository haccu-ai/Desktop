// Native inputs and textareas retain their browser editing and form behaviour.
export const textFieldClass = "mira-field";

const fieldStyles = {
  standard: textFieldClass,
  framed: "mira-field mira-field--framed",
  report: "mira-field mira-field--framed mira-field--report",
  resizable: "mira-field mira-field--framed mira-field--resizable",
  tagEntry: "mira-field mira-field--tag-entry",
  areaSearch: "mira-field--embedded",
  short: "mira-field mira-field--short",
  decimal: "mira-field mira-field--short mira-field--decimal",
  sidebarRename: "mira-field--sidebar-rename",
  titleRename: "mira-field--title-rename"
};

export function buildTextField({variant = "standard", multiline = false, type, placeholder, label} = {}) {
  const field = document.createElement(multiline ? "textarea" : "input");
  if (!Object.hasOwn(fieldStyles, variant)) throw new TypeError("Unknown text-field variant");
  if (fieldStyles[variant]) field.className = fieldStyles[variant];
  field.dataset.localUiField = variant;
  if (type !== undefined && !multiline) {
    field.type = type;
    if (type === "number") field.classList.add("mira-field--number");
    if (type === "password") field.classList.add("mira-field--secret");
  }
  if (placeholder !== undefined) field.placeholder = placeholder;
  if (label !== undefined) field.setAttribute("aria-label", label);
  return field;
}

export function textFieldMarkup(options, attributes) {
  const field = buildTextField(options);
  for (const [name, value] of Object.entries(attributes)) field.setAttribute(name, value);
  return field.outerHTML;
}

// One description box for every creation form; the guide button mounts in the heading row.
export function descriptionFieldMarkup({ id, label, required = false, options = {}, attributes = {} }) {
  const mark = required ? '<span class="mira-field__required" aria-hidden="true">*</span>' : "";
  const field = textFieldMarkup({ ...options, multiline: true }, { id, ...(required ? {required:""} : {}), ...attributes });
  return `<div class="mira-form__field"><div class="mira-heading--with-meta"><label for="${id}">${label}${mark}</label></div>${field}</div>`;
}

export function buildFieldLabel(text, control) {
  const label = document.createElement("label");
  label.className = "mira-field__label";
  label.textContent = text;
  if (control) label.htmlFor = control.id;
  return label;
}

// Keep the native file input and label activation for keyboard and pointer users.
export function fileDropMarkup(title, hint) {
  const label = document.createElement("label");
  label.className = "mira-field-drop local-ui-source-drop";
  label.tabIndex = 0;
  label.setAttribute("role", "button");
  const name = document.createElement("strong");
  name.textContent = title;
  const help = document.createElement("small");
  help.textContent = hint;
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.hidden = true;
  label.append(name, help, input);
  return label.outerHTML;
}

export function styleFieldGroup(control, variant, input) {
  if (!["key","code","range"].includes(variant)) throw new TypeError("Unknown field group");
  if (variant !== "range") control.classList.add("mira-field-group");
  control.classList.add("mira-field-group--" + variant);
  if (variant === "key" && input) input.classList.add("mira-field--secret");
  return control;
}

export function styleParameterWidths(container, uniform) {
  container.classList.toggle("mira-form--uniform", uniform);
  container.dataset.localUiUniformParameterInputs = String(uniform);
}

export function styleCompactNumber(input) {
  input.classList.add("mira-field--number");
  input.dataset.localUiSettingsNumeric = "true";
}

export const embeddedFieldClass = "mira-field--embedded";

export function styleFramedField(field, embedded) {
  field.classList.add("mira-field--framed");
  field.classList.toggle("mira-field--cell", Boolean(field.closest(".mira-card")));
  field.classList.toggle(embeddedFieldClass, embedded);
  if (field.type === "number") field.classList.add("mira-field--number");
}

export function buildSearchLabel() {
  const label = document.createElement("label");
  label.className = "mira-field-group--search";
  return label;
}

export function buildSearchHost(trailing) {
  const host = document.createElement("span");
  host.className = "mira-field-group--inline-search";
  if (trailing) host.classList.add("mira-field-group--trailing");
  return host;
}
