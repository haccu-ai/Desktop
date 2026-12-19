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
