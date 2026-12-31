export function buildTooltip(id) {
  const tooltip = document.createElement("div");
  tooltip.id = id;
  tooltip.className = "mira-tooltip";
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;
  return tooltip;
}

export function hideInlineDescription(description) {
  description.classList.add("mira-visually-hidden");
}

export function markItemTooltip(row) {
  row.dataset.localUiItemTooltip = "true";
}

export function markSettingsTooltip(control, text) {
  control.classList.add("mira-tooltip--below");
  control.dataset.localUiSettingsTooltip = "true";
  control.dataset.localUiFloatingItem = text;
}

export function markInfoHeading(heading, description) {
  heading.tabIndex = 0;
  heading.dataset.localUiFloatingItem = description;
  heading.dataset.localUiSettingsTooltip = "true";
  heading.setAttribute("aria-description", description);
  const info = document.createElement("span");
  info.className = "mira-tooltip__info";
  info.setAttribute("aria-hidden", "true");
  heading.append(info);
}
