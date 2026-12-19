export function buildTab({kind = "thread", active = false} = {}) {
  const tab = document.createElement(kind === "thread" ? "div" : "span");
  tab.className = "mira-tab mira-tab--" + kind;
  tab.dataset.active = String(active);
  return tab;
}

export function sectionTabMarkup(contents, {active = false, trailing = false, className = ""} = {}) {
  const tab = buildTab({kind:"section", active});
  tab.classList.add("local-ui-project-tab");
  if (trailing) tab.classList.add("mira-tab--trailing");
  if (className) tab.classList.add(className);
  tab.innerHTML = contents;
  tab.querySelector("[data-project-section]")?.classList.add("mira-tab__trigger");
  return tab.outerHTML;
}
