// Native inputs retain their keyboard, form and assistive technology behavior.
export function buildChoice({ type = "checkbox", surface = "standard", className, attributes = {}, row = false, flush = false } = {}) {
  if (type !== "checkbox" && type !== "radio") throw new TypeError("Unknown choice type");
  if (surface !== "standard" && surface !== "native") throw new TypeError("Unknown choice surface");
  const input = document.createElement("input");
  input.type = type;
  if (surface === "standard") styleChoice(input);
  else input.classList.add("mira-choice--native");
  if (flush) input.classList.add("mira-choice--flush");
  if (className) input.classList.add(...className.trim().split(/\s+/));
  for (const [name, value] of Object.entries(attributes)) input.setAttribute(name, value);
  if (row) {
    const label = document.createElement("label");
    label.className = "mira-choice-row";
    if (row === "option") label.classList.add("mira-choice-row--option");
    label.append(input);
    return label;
  }
  return input;
}

export function styleChoice(input) {
  if (input.type === "checkbox") input.classList.add("mira-choice--checkbox");
  if (input.type === "radio") input.classList.add("mira-choice--radio");
  return input;
}

export function buildExportChoice(label, onChange, tooltip = label, {transcript=true}={}) {
  const wrapper = document.createElement("label");
  wrapper.className = "mira-choice--export";
  if (transcript) wrapper.dataset.localUiExportChoice = "";
  wrapper.title = tooltip;
  const input = buildChoice({attributes:{"aria-label":label}});
  if (onChange) input.addEventListener("change", onChange);
  wrapper.append(input);
  return wrapper;
}

// Enrol mounted stock controls without replacing their native event handlers.
export function styleSettingChoice(control, kind) {
  if (kind === "checkbox") control.dataset.localUiSettingsCheckbox = "true";
  else if (kind === "radio") control.dataset.localUiSettingsRadio = "true";
  else throw new TypeError("Unknown setting choice");
  control.classList.add("mira-choice--mounted-" + kind);
}

export function styleSettingChoiceRow(row) {
  row.classList.add("mira-choice-row","mira-choice-row--mounted");
  row.dataset.localUiSettingsChoiceRow = "true";
}
