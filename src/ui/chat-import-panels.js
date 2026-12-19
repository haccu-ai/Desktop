import { buildDisclosureSummary } from "./control-dropdown.js";
import { buildFieldLabel, buildProgressStatus, buildEditorStack, buildChoice, buildHeading, buildLineItemCard, cardActionColumn, buildList, buildStatus, fileDropMarkup } from "./style-central.js";
import { formatSize, longDate, withoutZeros } from "./chat-import-backup.js";
import { fillText, identityOf } from "./chat-import-select.js";

// The simple panels of the import dialog (O23, Appendix F): source, file and backupFile, progress, report and undoReport.
// Each builder returns {element, ...}; the dialog frame owns the footer and the route.
export function sourceChoices(apps, ui) {
  const routes = new Set(apps.flatMap((app) => app.routes));
  const list = [{ id: "file", label: ui("chatImport.source.file") }];
  if (routes.has("local") || routes.has("folder")) list.push({ id: "program", label: ui("chatImport.source.program") });
  // An app is offered by name only when it has steps for getting its export; an app that is recognised by its files alone is not.
  for (const app of [...apps].filter((row) => row.getExport?.steps?.length).sort((a, b) => (a.getExport.sourceOrder??a.order) - (b.getExport.sourceOrder??b.order))) list.push({ id: `app:${app.id}`, label: app.label, app: app.id });
  if (routes.has("site")) list.push({ id: "site", label: ui("chatImport.source.site") });
  return list;
}

// Every file under what was dropped or chosen, with the path it has inside a dropped folder.
export async function filesOf(transfer, signal) {
  const out = [];
  const read = async start => {
    signal?.throwIfAborted();
    let abort;
    try {
      return await new Promise((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal?.addEventListener("abort", abort, { once: true });
        start(resolve, reject);
      });
    } finally { signal?.removeEventListener("abort", abort); }
  };
  const walk = async (entry, base) => {
    if (entry.isFile) { const file = await read((resolve, reject) => entry.file(resolve, reject)); out.push({ path: `${base}${entry.name}`, file }); return; }
    const reader = entry.createReader();
    for (;;) {
      const batch = await read((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await walk(child, `${base}${entry.name}/`);
    }
  };
  const entries = [...(transfer.items ?? [])].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length) { for (const entry of entries) await walk(entry, ""); return out; }
  return [...(transfer.files ?? [])].map((file) => ({ path: file.webkitRelativePath || file.name, file }));
}

// An empty native backup is not an unrecognised third-party chat export.
export async function prepareInput(files, { state, panel, text, say, host, check, resetInput }) {
  const empty = state.group === "backupFile" && files.length === 1 && files[0].file.size === 0;
  if (!empty && !state.preview?.manifest) return true;
  const old = state.job;
  resetInput(state);
  if (old) await host.cancel(old);
  check();
  if (!empty) return true;
  panel.show([{ name: files[0].path, text: text("reason.empty"), layout: "stacked" }], null);
  say(text("backupFile.empty"), true);
  return false;
}

// Only an incomplete result or a required next step needs review.
// Chosen overwrites, merges, copies and unchanged records are normal outcomes.
const LISTED = ["notImported", "missing", "notFiled", "unusedNames", "notHere", "numberedProjects", "ambiguous"];
const hasRows = (value) => Array.isArray(value) ? value.length > 0 : value && typeof value === "object" ? Object.values(value).some((n) => n > 0) : Boolean(value);
const isPlain = (done) => !done.settingsNextStart && !LISTED.some((key) => hasRows(done[key]));

export function createPanels({ ui, createRightPaneElement, createRightPaneAction }) {
  const text = (key, values) => fillText(ui(`chatImport.${key}`), values);
  const known = (key, values, fallback) => { try { return text(key, values); } catch { return fallback ?? text("reason.cantRead", values); } };
  const stack = () => buildEditorStack(createRightPaneElement);
  const heading = (label) => { const node = buildHeading("section", { className: "local-ui-right-pane-subheading" }); node.textContent = label; return node; };
  // A line-item card, with any control in its action column at the right edge.
  const row = (label, detail, controls = [], layout = "balanced") => {
    const { heading, actions } = buildLineItemCard(createRightPaneElement, identityOf(label, detail), { layout });
    if (controls.length) actions.append(cardActionColumn(...controls));
    return heading;
  };
  const section = (label, rows) => { const list = buildList({ className: "local-ui-pane-list", dense: true }); list.append(...rows); const wrap = document.createElement("div"); wrap.append(heading(label), list); return wrap; };

  function fieldRow(key, input, control = input) {
    input.id = "chat-import-" + key.replaceAll(".", "-");
    input.setAttribute("aria-label", text(key));
    const field = document.createElement("div");
    field.className = "mira-form__field";
    field.append(buildFieldLabel(text(key), input), control);
    return field;
  }

  function inputRows(preview) {
    const App = preview.appLabel ?? "";
    const chatFiles = preview.inputs.filter(row => row.category === "file.chats").length;
    return preview.inputs.map(item => {
      if (item.reason) return { name: item.path, text: known(item.reason, { App }), layout: "stacked" };
      const size = formatSize(item.size);
      const date = Date.parse(item.saved);
      let detail = text("file.fromSize", { App, size });
      if(preview.accounts) detail=text("file.fromAccounts",{App,n:preview.accounts.length});
      else if (Number.isFinite(date)) detail = text("file.saved", { date: longDate(date), size });
      else if (item.downloads) detail = text("file.fromDownloads", { App, n: item.downloads });
      else if ((item.category === "file.chats" && !item.showSize && chatFiles === 1) || (item.showChatCount && preview.inputs.length === 1 && preview.holds.chats))
        detail = text("file.fromChats", { App, n: preview.holds.chats });
      return { name: text(item.category), text: detail };
    });
  }

  function source(choices, onSelect) {
    const element = stack(), list = buildList({ className: "local-ui-pane-list", dense: true });
    let selected = null;
    for (const choice of choices) {
      const label = buildChoice({ type: "radio", row: "option", attributes: { name: "chat-import-source", "aria-label": choice.label } });
      const input = label.firstElementChild;
      label.append(choice.label);
      input.addEventListener("change", () => { selected = choice; onSelect(choice); });
      list.append(label);
    }
    element.append(list);
    return { element, selected: () => selected };
  }

  // A drop area with its group's title and hint; `show` lists rows beneath it under `heading` (D23).
  function dropArea(group, onFiles) {
    const holder = document.createElement("div"); holder.innerHTML = fileDropMarkup(text(`${group}.dropTitle`), text(`${group}.dropHint`));
    const drop = holder.firstElementChild, input = drop.querySelector("input"), shown = document.createElement("div");
    const give = transfer => { if (drop.isConnected && !drop.closest("[inert]")) void onFiles(transfer); };
    drop.addEventListener("dragover", (event) => event.preventDefault());
    drop.addEventListener("drop", (event) => { event.preventDefault(); void give(event.dataTransfer); });
    input.addEventListener("change", () => { void give({ files: input.files }); input.value = ""; });
    drop.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); input.click(); } });
    const show = (rows, heading = text("report.notImported")) => {
      drop.querySelector("strong").textContent = text(group+".dropTitle");
      drop.querySelector("small").textContent = text(group+".dropHint");
      const items = rows.map((item) => row(item.name, item.text, [], item.layout)), list = buildList({ className: "local-ui-pane-list", dense: true });
      list.append(...items);
      shown.replaceChildren(...(rows.length ? [heading ? section(heading, items) : list] : []));
    };
    return { nodes: [drop, shown], show };
  }
  // The drop area; what was dropped but cannot be used stays listed beneath it with its reason (D23).
  // `group` names the panel's texts: `file`, or `backupFile` for the Import row's "From a backup file".
  function file({ onFiles, group = "file" }) {
    const element = stack(), note = document.createElement("p"); note.textContent = text(`${group}.text`);
    const area = dropArea(group, onFiles);
    element.append(note, ...area.nodes);
    return { element, drop: area.nodes[0], show: area.show };
  }

  // D22: a numbered step in an expanded card, the number in bold, any link in the action column; a link
  // inside the step's text (`<Downloads>`) sits inline in it.
  const link = (label, run) => { const action = createRightPaneAction(label, { surface: "text" }); action.addEventListener("click", () => { void run(); }); return action; };
  function steps(items) {
    const list = buildList({ className: "local-ui-pane-list", dense: true });
    items.forEach(({ key, values, controls = [], openDownloads }, index) => {
      const identity = document.createElement("span"), number = document.createElement("strong");
      number.textContent = `${index + 1}. `;
      const [before, after] = text(key, values).split("<Downloads>");
      identity.append(number, before, ...(after === undefined ? [] : [link(text("link.downloads"), openDownloads), after]));
      const { heading, actions } = buildLineItemCard(createRightPaneElement, identity, { expanded: true, layout: "guided" });
      if (controls.length) actions.append(cardActionColumn(...controls));
      list.append(heading);
    });
    return list;
  }
  const paragraph = (value) => { const node = document.createElement("p"); node.textContent = value; return node; };

  // An app's guided steps (D22): each key's link from the app's own guide (open, install or download a guide
  // target, or copy its instructions); `<Downloads>` in a step's text opens the Downloads folder.
  function guidedSteps(keys, guide, { openGuide, copy, openDownloads }) {
    return keys.map((key) => {
      const target = guide.links?.[key];
      if (!target) return { key, openDownloads };
      return { key, openDownloads, controls: [link(text(`link.${target.label}`), () => (target.label === "copy" ? copy() : openGuide(target.target)))] };
    });
  }
  // D18: how to ask an app for its export, and the drop area for the file it sends.
  function request({ guide, steps: keys, openGuide, openDownloads, onFiles }) {
    const element = stack(), area = dropArea(guide.request, onFiles);
    element.append(...(guide.site?[]:[paragraph(text(guide.request+(guide.discover?".missing":".text")))]), steps(guidedSteps(keys, guide, { openGuide, openDownloads })), ...area.nodes);
    return { element, drop: area.nodes[0], show: area.show };
  }
  // A manifest's files, each with its own Download link (opened only on a click), then the one Downloads check.
  function download({ guide, cards, downloads, openLink, choosePart, failure }) {
    const at = guide.download, element = stack(), list = buildList({ className: "local-ui-pane-list", dense: true }), result = document.createElement("p");
    const nameOf = (card) => (card.parts > 1 ? text(`${at}.part`, { name: text(`${at}.${card.category}`), n: card.part + 1 }) : text(`${at}.${card.category}`));
    const choices = new Map(), links = new Map(), instruction = paragraph(text(`${at}.after`));
    const expire = () => {
      instruction.textContent = text(`${at}.expiredText`);
      for (const [action, detail] of links) {
        action.remove();
        if (!detail.textContent || detail.textContent === text(`${at}.opened`)) detail.textContent = text(`${at}.expired`);
      }
      links.clear();
    };
    for (const card of cards) {
      const identity = identityOf(nameOf(card), card.expired ? text(`${at}.expired`) : "");
      const controls = [];
      if (!card.expired) {
        const action = link(text("link.download"), async () => {
          const result = await openLink(card.batchIndex);
          if (result?.expired) expire();
          else if (result?.opened) identity.lastElementChild.textContent = text(`${at}.opened`);
        });
        links.set(action, identity.lastElementChild);
        controls.push(action);
      }
      const { heading, actions } = buildLineItemCard(createRightPaneElement, identity, { layout: "stacked" });
      const holder = document.createElement("div");
      holder.innerHTML = fileDropMarkup("", "");
      const picker = holder.querySelector("input");
      picker.multiple = false;
      picker.accept = ".zip";
      const choose = link(text(`${at}.chooseFile`), () => picker.click());
      choose.hidden = true;
      picker.addEventListener("change", async () => {
        const file = picker.files[0];
        if (!file) return;
        picker.value = "";
        choose.disabled = true;
        try {
          if (!await choosePart(card.batchIndex, file)) return;
          identity.lastElementChild.textContent = file.name;
          choose.hidden = true;
        } catch (error) { failure(error); }
        finally { choose.disabled = false; }
      });
      choices.set(card.batchIndex, (name, missing = false) => {
        if (!missing) identity.lastElementChild.textContent = name ?? text(`${at}.choose`);
        choose.hidden = Boolean(name);
      });
      actions.append(cardActionColumn(...controls, choose));
      list.append(heading);
    }
    if (cards.length && cards.every(card => card.expired)) expire();
    element.append(paragraph(text(`${at}.text`, { path: downloads })), list, instruction, result);
    return { element, showCheck: ({ found, missing, needsChoice, expired }) => {
      if (expired) expire();
      for (const item of missing) choices.get(item.batchIndex)(null, true);
      for (const item of needsChoice) choices.get(item.batchIndex)();
      for (const item of found) choices.get(item.batchIndex)(item.name);
      result.textContent = missing.length ? text(`${at}.missing`, { names: missing.map((row) => nameOf(cards.find((card) => card.batchIndex === row.batchIndex))).join(", ") }) : "";
    } };
  }
  // O18: why matching chats to projects is a step of its own (narrow).
  function fork({ guide }) { const element = stack(); element.append(paragraph(text(`${guide.fork}.text`))); return { element }; }
  // O18, D19: the steps that make the app's project map, and the drop area for it; with no browser to run them
  // in, the app's first step comes first.
  function map({ guide, address, projects, info, detect, openGuide, copy, openDownloads, onFiles }) {
    const at = guide.map, element = stack(), area = dropArea(at, onFiles);
    const list = keys => steps(guidedSteps(keys, guide, { openGuide, copy, openDownloads }));
    const instructions = stack();
    let state;
    function render(result) {
      const next = !guide.firstStep ? "other" : result.mapFirstStep ? "browser" : result.extensionInstalled ? "ready" : "extension";
      if (next === state) return;
      const refocus = instructions.contains(document.activeElement);
      state = next;
      if (state === "ready") {
        const details = document.createElement("details");
        const setup = key => guide.links[key]?.target === "extension";
        details.append(buildDisclosureSummary(text(at+".setup")), list(guide.mapSteps.filter(setup)));
        instructions.replaceChildren(list(guide.mapSteps.filter(key => !setup(key))), details);
      } else if (state === "browser") {
        instructions.replaceChildren(paragraph(text(at+".noBrowser")),list([guide.firstStep,...guide.mapSteps]));
      } else instructions.replaceChildren(list(guide.mapSteps));
      if (refocus) instructions.querySelector("button")?.focus({preventScroll:true});
    }
    render(info);
    element.append(paragraph(text(at+".text", { n: projects })), ...(address?[address]:[]), instructions, ...area.nodes);
    return { element, drop: area.nodes[0], show: area.show, watch: guide.firstStep ? () => watchSetup(detect,render,() => state === "ready") : undefined, added: (counts, total) => {
      const meta = counts.chats === undefined && counts.projects !== total ? text("backup.portfolioMeta", { n: counts.projects }) :
        withoutZeros(text(`${at}.addedMeta`, { n: [counts.projects, counts.chats] }));
      const drop = area.nodes[0];
      drop.querySelector("strong").textContent = text(at+".added");
      drop.querySelector("small").textContent = meta;
      drop.setAttribute("aria-live","polite");
    } };
  }

  function progress() {
    const element = stack(), line = buildStatus({ className: "local-ui-import-progress" });
    element.append(buildProgressStatus(line));
    line.textContent = text("progress.preparing");
    const set = (kind, done, total) => {
      line.textContent = text("progress.importing", { kind:text(kind).toLowerCase(), n:[done,total] });
    };
    return { element, set, placed(values) {
      for (const [kind, count] of kinds(values)) if (count > 0) set(kind, count, count);
    } };
  }

  // Why something was not imported or not filed, in the owner's words.
  const reasonOf = (reason, appLabel) => known(String(reason ?? "reason.cantRead"), { App: appLabel ?? "" });
  const nameOf = (item) => item.path ?? item.name ?? item.title ?? text("report.itemChat");
  const counts = (pairs) => pairs.filter(([, n]) => n > 0).map(([key, n]) => row(text(key), n.toLocaleString("en-GB"), [], "tally"));
  const kinds = (values) => [["report.kindChats", values.chats], ["report.kindProjects", values.projects], ["report.kindPortfolios", values.portfolios], ["report.kindDocuments", values.documents ?? values.sources],
    ["report.kindFiles", values.files], ["report.kindMemory", values.memory], ["report.kindIndices", values.indices],
    ["report.kindLibraries", values.libraries ?? 0], ["report.kindPersonas", values.personas ?? 0], ["report.kindSettings", values.settings ?? 0]];
  // What an item the undo kept is, in the report's words.
  const keptLabel = (kind) => text({ project: "report.itemProject", portfolio: "report.kindPortfolios", library: "report.kindLibraries", persona: "report.kindPersonas", setting: "report.kindSettings" }[kind] ?? "report.itemChat");

  function report(done, { state, onUndo }) {
    if (state?.preview?.find && !state.select.searching()) done = { ...done, missing: [] };
    const element = stack(), label = done.appLabel, parts = [], brief = Boolean(state && isPlain(done));
    if (brief) return { element, brief };
    const add = (key, rows) => { if (rows.length) parts.push(section(text(key), rows)); };
    const settings = (done.settingsLabels ?? []).map((key,i) => {
      const label = text(key);
      return i ? label.charAt(0).toLowerCase() + label.slice(1) : label;
    });
    const imported = {...done.imported};
    if (settings.length) imported.settings = 0;
    if (done.copyMode) imported.chats = done.copied;
    add("report.imported", [...counts(kinds(imported)),
      ...(settings.length ? [row(text("report.kindSettings"),settings.join(", "))] : []),
      ...(done.ambiguous??[]).map(item=>row(text(item.kind),item.title)),
      ...(done.numberedProjects??[]).map(name=>row(name,text("reason.listIncomplete")))]);
    add("select.skip", counts(kinds(done.skipped ?? {})));
    if (done.filed && done.filingTitle) add(done.filingTitle, counts([["report.kindChats", done.filed]]));
    add("report.already", [...counts(kinds(done.unchanged ?? {})),
      ...(done.sameProjects ?? []).map(name => row(text("report.itemProject"), name)),...(done.covered??[]).map(item=>row(text(item.kind),item.title))]);
    add("report.overwritten", [...counts([["report.kindChats", done.overwritten ?? 0]]),
      ...(done.replacedTitles ?? []).map(title => row(text("report.itemChat"), title))]);
    if (!done.copyMode) add("report.copies", [...counts([["report.kindChats", done.copied ?? 0]]),
      ...(done.copies ?? []).map(title => row(text("report.itemChat"), text("report.copiesMeta", {title, App:label})))]);
    add("report.merged", (done.merged ?? []).map((item) => row(text("report.itemProject"), item.numbered ? item.name+" · "+text("reason.listIncomplete") : item.name)));
    add("report.notImported", [...counts([["report.kindMissing", done.missing?.length ?? 0]]),
      ...(done.missing ?? []).map(item => row(item.name, "")),
      ...(done.notImported ?? []).map((item) => row(nameOf(item), item.reason === "find.gone" ? text("find.gone",{folder:item.folder}) : reasonOf(item.reason, label), [], "stacked"))]);
    add("report.unusedNames", (done.unusedNames ?? []).map(name => row(name, "")));
    add("report.notFiled", (done.notFiled ?? []).map((item) => row(text(item.kind === "memory" ? "report.kindMemory" : item.kind === "project" ? "report.itemProject" : "report.itemChat"), [item.title || item.name, item.kind === "memory" ? null : reasonOf(item.reason, label)].filter(Boolean).join(" · "))));
    // A backup's settings that do not fit this computer, and when restored settings take effect (O28).
    add("report.notHereGroup", (done.notHere ?? []).map((name) => row(name.startsWith("backup.") ? known(name, {}, name) : name, text("reason.notHere"))));
    element.append(...parts);
    if (done.settingsNextStart) { const next = document.createElement("p"); next.textContent = text("report.settingsNextStart"); element.append(next); }
    if (done.undo?.available) {
      const note = document.createElement("p"); note.textContent = text("report.undoNote");
      const undo = createRightPaneAction(text("report.undo"), { surface: "text" });
      undo.addEventListener("click", () => onUndo());
      element.append(note, undo);
    }
    return { element, brief };
  }

  function undoReport(result) {
    const element = stack(), removed = result.removed ?? {};
    const parts = [section(text("undoReport.removed"), counts(kinds({ chats: removed.chats, projects: removed.projects, portfolios: removed.portfolios, sources: removed.sources,
      libraries: removed.libraries, personas: removed.personas, settings: removed.settings })))];
    if (removed.restored) parts.push(section(text("report.settingApplied"), counts([["report.kindChats", removed.restored]])));
    const kept = (result.kept ?? []).map((item) => row([keptLabel(item.kind), item.name ?? item.title].filter(Boolean).join(" · "), reasonOf(item.reason), [], "stacked"));
    if (kept.length) parts.push(section(text("undo.kept"), kept));
    element.append(...parts);
    return { element };
  }
  // O15: these ticks are reminders of past choices, not permission to read.
  // A native re-choice validates them. Unticking discards just that root.
  function pendingFolders(choices, line, onChange) {
    const element = document.createElement("div");
    function keep(predicate) {
      choices = choices.filter(predicate);
      element.replaceChildren();
      for (const folder of new Set(choices.map(item=>item.root))) {
        const tick = buildChoice({attributes:{"aria-label":folder}});
        tick.checked = true;
        tick.addEventListener("change",()=>{
          keep(item=>item.root!==folder);
          onChange();
        });
        element.append(line(identityOf(folder,""),1,tick));
      }
    }
    keep(()=>true);
    return {element, keep, choices:()=>choices};
  }
  return Object.freeze({ row, fieldRow, paragraph, pendingFolders, inputRows, source, file, request, download, fork, map, progress, report, undoReport });
}

  export async function readPanel(task,{drop,current,button,text,holder,footer,say,failure}) {
    const state = current();
    if (!state || state.busy) return false;
    const controller = new AbortController(), { signal } = controller;
    state.busy = controller;
    const cancel = button(text("wizard.cancel"), "action", () => controller.abort());
    const busy = buildProgressStatus(cancel, { stacked: true });
    const focus = document.activeElement;
    holder.inert = footer.inert = true;
    footer.hidden = true;
    footer.setAttribute("aria-hidden", "true");
    let notify = say, indicator;
    const contents = drop?.querySelectorAll("strong, small");
    if (drop) {
      const line = buildStatus({tag:"span"});
      notify = value => { line.textContent = value; };
      notify(text("progress.preparing"));
      line.id = "local-ui-import-read-progress";
      cancel.setAttribute("aria-describedby", line.id);
      indicator = document.createElement("span"); indicator.className = busy.className;
      indicator.append(busy.firstElementChild, line);
      contents.forEach(node => node.hidden = true); drop.append(indicator);
      drop.setAttribute("aria-busy", "true");
    }
    footer.before(busy);
    cancel.focus();
    say(drop ? "" : text("progress.preparing"));
    const check = () => { if (current() !== state) controller.abort(); signal.throwIfAborted(); };
    try {
      const result = await task(state, signal, check, notify);
      check();
      return result;
    } catch (error) {
      if (current() === state && !signal.aborted) failure(error);
      return false;
    } finally {
      if (drop) {
        indicator.remove(); contents.forEach(node => node.hidden = false);
        drop.removeAttribute("aria-busy");
      }
      busy.remove();
      state.busy = null;
      if (state === current()) {
        holder.inert = footer.inert = false;
        footer.hidden = false;
        footer.removeAttribute("aria-hidden");
        if (signal.aborted) say("");
        focus?.focus({ preventScroll: true });
      }
    }
  }

// Recheck only on a return to this panel. Never replace the drop area or
// consume the wizard's busy slot for a background capability check.
function watchSetup(detect, render, ready) {
  const controller = new AbortController(), {signal} = controller;
  let pending;
  const refresh = () => {
    if (document.hidden || ready()) return;
    pending?.abort();
    const request = pending = new AbortController();
    detect(request.signal).then(result => {
      if (!request.signal.aborted) render(result);
    }).catch(() => {}); // A failed refresh leaves the previous guide usable.
  };
  signal.addEventListener("abort", () => pending?.abort(), {once:true});
  window.addEventListener("focus", refresh, {signal});
  document.addEventListener("visibilitychange", refresh, {signal});
  return controller;
}
