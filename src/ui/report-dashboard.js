import { reportPassages } from "./report-passages.js";
import { createSelectionStore, stableSelection } from "./report-dashboard-selection.js";

// Routes the in-thread selection toolbar to the shared report session and keeps
// each thread's selection until it is cancelled.
export function createReportDashboard({
  capture, activeThreadId, readThreadSnapshot, allThreadRecords, openReport, closeThreadPane,
  showAppMessage, ui, enterSelectionMode, leaveSelectionMode
}) {
  const store = createSelectionStore();
  const opened = new Set();
  const roles = () => ["user", "assistant"].filter(role => capture.selectedRole(role));

  const roleOf = target => target.closest(".chat-message-user") ? "user" : "assistant";

  // Strips mount before their annotation identity arrives. Until a strip is
  // bound, only a complete role preset is safe; its box is not trusted
  // to describe an exception; only the reader's own clicks count meanwhile.
  const waiting = new WeakSet();
  const touched = new WeakSet();

  function adopt(target) {
    const box = capture.choice(target);
    if (!box || waiting.has(box)) return;
    waiting.add(box);
    box.addEventListener?.("change", () => touched.add(box));
  }

  const isWaiting = target => {
    const box = capture.choice(target);
    return Boolean(box && waiting.has(box));
  };

  function shouldTick(target) {
    return Boolean(capture.annotatedId(target) && (isSaved(target) || roles().includes(roleOf(target)) && !isExcluded(target)));
  }

  function bind(target, selecting) {
    const box = capture.choice(target);
    if (!box || !waiting.has(box)) return false;
    if (!capture.annotatedId(target)) {
      // An entire role has no identity-dependent decisions. Keep its count
      // stable as a history page moves from the snapshot into the DOM.
      const role = roleOf(target);
      if (selecting && !touched.has(box) && !box.checked && capture.selectedRole(role)
          && !capture.exceptionEntries().some(([, owner]) => owner === role)) box.checked = true;
      return false;
    }
    waiting.delete(box);
    if (selecting && !touched.has(box) && !box.checked && shouldTick(target)) box.checked = true;
    return true;
  }

  // Turns a role preset covers that the reader unticked, kept by id so they
  // stay excluded after unmounting, remounting, or a round trip to the builder.
  function exceptions(threadId, targets, mounted, active) {
    const unticked = targets.filter(target => {
      const box = capture.choice(target);
      return box && !box.checked && !waiting.has(box) && active.includes(roleOf(target)) && capture.annotatedId(target);
    }).map(target => [capture.annotatedId(target), roleOf(target)]);
    const carried = [...store.get(threadId)?.excluded || [], ...capture.exceptionEntries()]
      .filter(([id, role]) => !mounted.has(id) && active.includes(role));
    return [...new Map([...carried, ...unticked])];
  }

  function current(threadId, persist = false) {
    const targets = capture.selectionTargets();
    const mounted = new Set(targets.filter(target => !isWaiting(target)).map(capture.annotatedId).filter(Boolean));
    const picked = capture.exportableMessages(true)
      .filter(message => !persist || !capture.unresolved?.has(message))
      .map(message => capture.passageIds.get(message)).filter(Boolean);
    const carried = [...store.get(threadId)?.ids || []].filter(id => !mounted.has(id));
    const active = roles();
    return {ids:[...new Set([...picked, ...carried])], roles:active, excluded:exceptions(threadId, targets, mounted, active)};
  }

  function remember(threadId) {
    if (!threadId || activeThreadId() !== threadId) return;
    const picked = current(threadId, true);
    store.save(threadId, picked);
    capture.setExceptions(picked.excluded);
  }

  function isSaved(target) {
    const id = capture.annotatedId(target);
    return Boolean(id && store.get(activeThreadId())?.ids.has(id));
  }

  function isExcluded(target) {
    const id = capture.annotatedId(target);
    return Boolean(id && store.get(activeThreadId())?.excluded.has(id));
  }

  function restore(threadId) {
    const saved = store.get(threadId);
    if (!saved || opened.has(threadId) || activeThreadId() !== threadId) return false;
    const boxes = capture.selectionTargets().map(target => ({target, box:capture.choice(target)})).filter(entry => entry.box);
    const hit = ({target}) => Boolean(capture.annotatedId(target)) && (isSaved(target) || saved.roles.has(roleOf(target)) && !isExcluded(target));
    if (!boxes.some(hit) && !saved.roles.size) return false;
    for (const role of saved.roles) capture.setPreset(role);
    capture.setExceptions(saved.excluded);
    for (const entry of boxes) if (hit(entry)) entry.box.checked = true;
    enterSelectionMode();
    return true;
  }

  function restorePending() {
    const thread = activeThreadId();
    for (const id of opened) if (id !== thread) opened.delete(id);
    if (thread && store.get(thread)) restore(thread);
  }

  async function build() {
    const thread = activeThreadId();
    if (!thread) return false;
    // Annotation strips trigger another shell sync when mounted. Do not poll
    // the database or delay a click when the visible choices are already bound.
    for (const target of capture.selectionTargets()) bind(target, true);
    const picked = current(thread);
    if (!picked.ids.length) { await showAppMessage(ui("export.nothingSelected")); return true; }
    let passages;
    try {
      const snapshot = await readThreadSnapshot();
      passages = reportPassages(snapshot, allThreadRecords(snapshot.records).filter(record => record.id === thread));
    } catch (error) { await showAppMessage(error.message); return true; }
    if (activeThreadId() !== thread) return true;
    const {selectedIds} = stableSelection(picked.ids, passages, thread);
    const known = new Set(passages.map(passage => passage.id));
    store.save(thread, {ids:selectedIds, roles:picked.roles, excluded:picked.excluded.filter(([id]) => known.has(id))});
    if (!selectedIds.length) { await showAppMessage(ui("export.nothingSelected")); return true; }
    opened.add(thread);
    leaveSelectionMode();
    await openReport(thread, null, {selectedIds, close:() => {
      opened.delete(thread);
      closeThreadPane();
      restore(thread);
    }});
    return true;
  }

  return Object.freeze({build, remember, restorePending, adopt, bind, isSaved, isExcluded, forget:threadId => store.clear(threadId)});
}

export function renderDashboardSelection(selectionBar, summary, ui) {
  const {count} = summary;
  const names = {user:"Prompts", assistant:"Responses"};
  for (const box of selectionBar.querySelectorAll("[data-select]")) {
    const role = box.dataset.select;
    box.checked = role === "none" ? !count : summary[role];
    box.parentElement.title = role === "none" ? ui(box.checked ? "export.deselectNone" : "export.selectNone")
      : ui((box.checked ? "export.deselectAll" : "export.selectAll") + names[role]);
  }
  const counter = selectionBar.querySelector(".local-ui-export-selected-count");
  if (counter.textContent !== String(count)) counter.textContent = String(count);
  const build = selectionBar.querySelector(".local-ui-export-selected");
  if (build.disabled !== !count) build.disabled = !count;
  const share = selectionBar.querySelector("[data-share-originals]");
  if (share.disabled !== !count) share.disabled = !count;
}
