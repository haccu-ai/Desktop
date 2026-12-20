import { eligibleAddThreads } from "./project-add-eligibility.js";

// Present only while the open project has threads it could still receive.
export function createAddTabAvailability({projectDialog, currentProject, readThreadSnapshot, allThreadRecords,
  firstPrompts, threadInProject, selectProjectSection}) {
  const tab = projectDialog.querySelector('[data-project-section="add"]')?.closest(".local-ui-project-tab");
  if (!tab) return {refresh() {}};
  const pane = projectDialog.querySelector('[data-project-target="add"]');
  const next = tab.nextElementSibling;
  let shown = true, ticket = 0;

  function show(value) {
    if (value === shown) return;
    shown = value;
    tab.hidden = !value;
    if (tab.classList.contains("mira-tab--trailing")) {
      next?.classList.toggle("mira-tab--trailing", !value);
    }
    if (!value && pane && !pane.hidden) selectProjectSection("threads");
  }
  const available = (project, snapshot) => eligibleAddThreads({
    records:allThreadRecords(snapshot?.records), firstPrompts, threadInProject, projectId:project.id
  }).length > 0;

  async function refresh() {
    const project = currentProject();
    if (!project) return;
    const mine = ++ticket;
    if (firstPrompts.size) return show(available(project));
    let snapshot;
    try { snapshot = await readThreadSnapshot({catalogueOnly:true}); } catch { return; }
    if (mine === ticket && currentProject()?.id === project.id) show(available(project, snapshot));
  }
  show(false);
  document.addEventListener("mira-new-thread", () => { void refresh(); });
  return {refresh};
}
