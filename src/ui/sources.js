import { reportPassages } from "./report-passages.js";
import { viewSource } from "./reader-documents.js";
import { buildRowMeta } from "./control-list.js";
import { buildButton, buildChoice, buildListRow, buildMenuButton, dropdownItem } from "./style-central.js";
// Shared source-list presentation. It owns no documents, RAG state or source
// collection; callers supply the existing gateway operations and DOM surface.
export function createSources({ actions, openSelectedSources, api, ui, configureMenuSurface, positionRowMenu, showAppMessage, confirmSourceRemoval, formatGiB = (bytes) => `${(Number(bytes || 0) / (1024 ** 3)).toFixed(1)} GiB`, attachments, showInvalidSourceDialog, openReaderSource, sourceScope, readThreadSnapshot, allThreadRecords, formatDate }) {
  // Windows Share can remain open while the reader is closed or replaced.
  // Do not queue competing native windows or occupy all the browser connections.
  let pending = false, updateButtons;
  function setPending(action) {
    pending = action;
    for (const button of document.querySelectorAll("[data-source-open]")) button.disabled = Boolean(action);
    updateButtons?.(action);
  }
  async function launch(source, action) {
    if (pending) return;
    setPending(action);
    try {
      await api("/_runtime/files/" + action, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: source.path, ...(action === "email" ? {subject:source.name} : {}) })
      });
    } catch (error) { showAppMessage(error.message); }
    finally { setPending(false); }
  }
  async function mentions(source, scope) {
    const snapshot = await readThreadSnapshot();
    const records = allThreadRecords(snapshot.records).filter(record => scope.contains(record.id));
    const name = source.name.normalize().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp("(?<![\\p{L}\\p{N}_-])" + name + "(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])","iu");
    const passages = reportPassages(snapshot,records);
    const contributed = scope.personaId && new Set(passages.filter(p => p.personaId === scope.personaId).map(p => p.threadId));
    const ids = new Set(passages.filter(p => (!contributed || contributed.has(p.threadId)) && match.test(p.text.normalize())).map(p => p.threadId));
    return records.filter(record => ids.has(record.id)).map(record => record.name);
  }
  function viewInReader(source, indexing = null) {
    const scope = indexing && sourceScope(source.url);
    void openReaderSource?.(source, {
      toggle: !indexing, load: signal => viewSource(source.url,source,signal),
      settings: indexing ? {
        indexing,
        projects: scope.projects, project: scope.project, date: formatDate(source.createdAt),
        mentions: () => mentions(source, scope),
        bind: update => { updateButtons = update; update(pending); },
        location: () => launch(source, "location"),
        email: () => launch(source, "email"), emailLabel: ui("sources.email"),
        read: () => viewInReader(source)
      } : null
    });
  }
  function closeMenus(except = null) {
    for (const popup of document.querySelectorAll(".local-ui-source-menu")) {
      if (popup === except) continue;
      popup.hidden = true;
      popup.parentElement.querySelector(".local-ui-source-menu-button")?.setAttribute("aria-expanded", "false");
    }
  }
  function createRow(source, { includeSize = false, onDelete }) {
    const row = buildListRow("source");
    const label = buildButton("",{variant:"thread"}); const name = document.createElement("span"); name.textContent = source.name; label.append(name);
    if (includeSize) { const size = buildRowMeta(""); size.textContent = formatGiB(source.bytes).replace("0.0 GiB", `${Math.max(1, Math.round(source.bytes / 1024))} KiB`); label.append(size); }
    let stateLabel, detail, status;
    function update(indexing) {
      const state = indexing?.state || "queued";
      stateLabel = ({ queued: ui("sources.statusQueued"), indexing: ui("sources.statusIndexing"), error: ui("sources.statusError") })[state];
      if (status) status.remove();
      status = stateLabel ? buildRowMeta(stateLabel) : null;
      if (status) label.append(status);
      detail = indexing?.error || ui("sources.indexedPassages", { count: indexing?.chunks || 0 });
      label.setAttribute("aria-description",detail);
    }
    update(source.indexing);
    label.dataset.localUiFloatingItem = "Click to view";
    const menuButton = buildMenuButton({ surface: "source", label: ui("threads.options", { name: source.name }) });
    const menu = document.createElement("div"); menu.className = "local-ui-sidebar-group-menu local-ui-source-menu"; menu.setAttribute("role", "menu"); menu.hidden = true;
    const action = (text, run) => dropdownItem(text, { variant: "action", action: run });
    menuButton.addEventListener("click", (event) => { event.stopPropagation(); const open = menu.hidden; closeMenus(open ? menu : null); menu.hidden = !open; menuButton.setAttribute("aria-expanded", String(open)); if (open) positionRowMenu(menuButton, menu); });
    const open = action("View document", () => { closeMenus(); void launch(source, "open"); });
    open.dataset.sourceOpen = "";
    open.disabled = Boolean(pending);
    menu.append(
      open,
      action(ui("common.remove"), async () => { closeMenus(); if (await confirmSourceRemoval(source.name)) await onDelete(); }),
      action("Properties", () => {
        closeMenus();
        viewInReader(source, { label: stateLabel || ui("sources.statusReady"), detail });
      })
    );
    row.append(label, menuButton, menu); configureMenuSurface(menu);
    row.classList.add("local-ui-source-row--readable");
    row.addEventListener("click", (event) => { if (event.target === row || label.contains(event.target)) viewInReader(source); });
    return { row, state:source.indexing?.state || "queued", update };
  }
  function createStagedRow(file, checked = true) {
    const row = buildListRow("projectChoice");
    const name = document.createElement("span"); name.className = "mira-row__title local-ui-selectable-title"; name.textContent = file.name;
    const input = buildChoice({ flush: true }); input.checked = checked;
    row.append(name, input); return row;
  }
  function wireDrop(surface, uploadFiles) {
    const input = surface.querySelector('input[type="file"]'); if (!input) return;
    input.accept = [...attachments.sourceFileExtensions].map((extension) => `.${extension}`).join(",");
    const upload = async (files) => {
      const selected = [...files]; if (!selected.length) return;
      if (selected.some((file) => !attachments.sourceFileExtensions.has(attachments.extensionOf(file.name)))) { input.value = ""; await showInvalidSourceDialog(); return; }
      await uploadFiles(selected); input.value = "";
    };
    input.addEventListener("change", () => void upload(input.files));
    surface.addEventListener("keydown", (event) => { if (event.key !== "Enter" && event.key !== " ") return; event.preventDefault(); input.click(); });
    surface.addEventListener("dragenter", (event) => { event.preventDefault(); surface.dataset.dragActive = "true"; });
    surface.addEventListener("dragover", (event) => { event.preventDefault(); surface.dataset.dragActive = "true"; });
    surface.addEventListener("dragleave", (event) => { if (!surface.contains(event.relatedTarget)) delete surface.dataset.dragActive; });
    surface.addEventListener("drop", (event) => { event.preventDefault(); delete surface.dataset.dragActive; void upload(event.dataTransfer?.files || []); });
  }
  function createPoller({ list, isVisible, endpoint, includeSize = false, loadingHtml }) {
    let timer = null, request = 0, generation = 0;
    const selected = new Set();
    let owner, busy = false, signature, updates;
    const stop = () => { signature = null; selected.clear(); generation++; clearTimeout(timer); timer = null; };
    async function refresh() {
      clearTimeout(timer);
      const current = ++request, scope = generation, url = endpoint();
      const sameOwner = () => scope === generation && url === endpoint();
      const currentRequest = () => current === request && sameOwner();
      if (owner !== url) { selected.clear(); owner = url; signature = null; }
      if (!list.children?.length || list.dataset?.sourceOwner !== url) {
        list.innerHTML = loadingHtml;
        if (list.dataset) list.dataset.sourceOwner = url;
        if (list.nextElementSibling?.matches("[data-list-submit]")) list.nextElementSibling.remove();
      }
      try {
        const result = url ? await api(url) : { sources: [] };
        if (!currentRequest()) return;
        if (busy) return;
        const records = result.sources || [];
        const next = JSON.stringify(records.map(s=>s.path));
        const poll = () => {
          if (isVisible() && records.some(s => ["queued","indexing"].includes(s.indexing?.state ?? "queued")))
            timer = setTimeout(() => { if (currentRequest() && isVisible()) void refresh(); }, 1000);
        };
        if (actions && next === signature && list.children?.length) {
          records.forEach((record,i) => updates[i](record.indexing));
          poll(); return;
        }
        updates = [];
        const choices = [];
        list.replaceChildren();
        for (const source of result.sources || []) {
          // Confirmation can span a poll, navigation or a replacement. Never
          // re-resolve the owner or version against another rendered row.
          const onDelete = async () => {
            if (!sameOwner() || !isVisible()) return;
            try {
              await api(`${url}/${encodeURIComponent(source.name)}?path=${encodeURIComponent(source.path)}`, { method: "DELETE" });
            } catch (error) {
              if (sameOwner() && isVisible()) await showAppMessage?.(error.message);
            }
            if (sameOwner() && isVisible()) await refresh();
          };
          const { row, update } = createRow({...source,url}, { includeSize, onDelete });
          if (actions) {
            const box = buildChoice({flush:true});
            box.setAttribute("aria-label","Select " + source.name);
            box.checked = selected.has(source.path);
            row.classList.add("mira-row--file-choice");
            row.append(box); choices.push({record:source,box});
          }
          updates.push(update); list.append(row);
        }
        if (actions) {
          const remember = () => {
            selected.clear();
            for (const {box,record} of choices) if (box.checked) selected.add(record.path);
          };
          list.onchange = remember; remember();
          actions.mount(list,choices,async (kind,rows,current) => {
            if (busy || !sameOwner() || !isVisible()) return;
            if (kind === "share" || kind === "save") return openSelectedSources(url,rows,kind === "share");
            const post = (mode,revision) => api(url+"?bulk="+mode,{method:"POST",headers:{"content-type":"application/json"},
              body:JSON.stringify({paths:rows.map(row=>row.path),revision})});
            busy = true;
            try {
              const preview = kind === "delete" ? await post("preview") : {};
              if (!sameOwner() || !current() || !isVisible()) return;
              if (!await actions.confirm(kind,url.split("/")[2],preview.locations)) return;
              if (sameOwner() && current() && isVisible()) await post(kind,preview.revision);
            } catch (error) { if (sameOwner() && isVisible()) await showAppMessage(error.message); }
            finally { busy = false; if (isVisible()) await refresh(); }
          });
        }
        signature = next; poll();
      } catch (error) { if (currentRequest()) list.textContent = error.message; }
    }
    return Object.freeze({ refresh, stop, invalidate: stop });
  }
  function wireProjectSources({ projectDialog, projectCreateForm, currentProject, projectSourceStaging, loadingHtml }) {
    const poller = createPoller({
      list: projectDialog.querySelector(".local-ui-source-list"),
      includeSize: true, isVisible: () => !projectDialog.hidden, loadingHtml,
      endpoint: () => {
        const project = currentProject();
        return !project || project.system ? null : `/_runtime/projects/${project.id}/sources`;
      }
    });
    async function upload(files) {
      const status = projectDialog.querySelector(".local-ui-source-status");
      const project = currentProject();
      try {
        for (const file of files) {
          status.textContent = ui("sources.adding", { fileName: file.name });
          await api(`/_runtime/projects/${project.id}/sources?name=${encodeURIComponent(file.name)}`, {
            method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: await file.arrayBuffer()
          });
        }
        status.textContent = ui("sources.added", { count: files.length, noun: files.length === 1 ? ui("messages.file") : ui("messages.files") });
        await poller.refresh();
      } catch (error) {
        status.textContent = ui("errors.addSource", { error: error.message });
      }
    }
    wireDrop(projectDialog.querySelector(".local-ui-project-sources .local-ui-source-drop"), upload);
    wireDrop(projectCreateForm.querySelector(".local-ui-source-drop"), files => projectSourceStaging.stage(files));
    return poller;
  }
  document.addEventListener("pointerdown", (event) => { if (!event.target.closest?.(".local-ui-source-row")) closeMenus(); });
  window.addEventListener("scroll", () => closeMenus(), true);
  return Object.freeze({ closeMenus, createRow, createStagedRow, wireDrop, createPoller, wireProjectSources });
}
