export function buildStatus({tone = "muted", collapse = false, className, tag = "p", role} = {}) {
  const line = document.createElement(tag);
  line.className = "mira-status mira-status--" + tone;
  if (className) line.classList.add(className);
  if (collapse) line.classList.add("mira-status--collapse");
  line.setAttribute("role", role || (tone === "error" ? "alert" : "status"));
  return line;
}

export function updateStatus(line, value, error = false) {
  line.classList.toggle("mira-status--error", error);
  line.classList.toggle("mira-status--muted", !error);
  line.setAttribute("role", error ? "alert" : "status");
  line.textContent = value;
}

export function buildProgressStatus(line, { stacked = false } = {}) {
  const group = document.createElement("div"), spinner = document.createElement("span");
  group.className = stacked ? "mira-dialog-actions mira-dialog-actions--center mira-dialog-actions--stack" : "mira-spinner--group";
  spinner.className = "mira-spinner mira-spinner--md";
  spinner.setAttribute("aria-hidden", "true");
  group.append(spinner, line);
  return group;
}

export function styleTurnActivity(node, active) {
  if (active) node.dataset.localUiTurnActive = "true";
  else delete node.dataset.localUiTurnActive;
}
