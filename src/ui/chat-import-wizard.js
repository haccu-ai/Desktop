import { createAcquisitionPages } from "./chat-import-acquire.js";
import { showDialogConfirmation, buildOptionalActions, buildProgressStatus, buildScrollingBody, buildButton, buildHeading, buildStatus, updateStatus, setDialogNarrow } from "./style-central.js";
import { createSelectPanel, fillText } from "./chat-import-select.js";
import { readPanel, createPanels, filesOf, prepareInput, sourceChoices } from "./chat-import-panels.js";

// The import dialog (O23, D14, Appendix F): one dialog from the first question to the report, one panel at a time.
// Routes for apps that need their own request panels arrive with those apps' steps; every route here ends select, progress, report.
export function createImportWizard({ ui, attachSecretToggle, createAppModal, createRightPaneElement, createRightPaneField, createRightPaneAction, openMessageDialog, host, store, onFinished }) {
  const text = (key, values) => fillText(ui(`chatImport.${key}`), values);
  const dialog = createAppModal("local-ui-chat-import-dialog", { size: "large" });
  const { body, holder } = buildScrollingBody();
  const header = document.createElement("div"), footer = document.createElement("div");
  header.className = "mira-dialog__header local-ui-model-heading"; footer.className = "mira-dialog-actions--spread local-ui-export-footer";
  const title = buildHeading("panel"), closeButton = buildButton("×", { variant: "closeArchive" }), status = buildStatus({ collapse: true, className: "local-ui-chat-import-status" });
  closeButton.setAttribute("aria-label", ui("common.close"));
  header.append(title, closeButton); body.append(header, holder, status, footer); dialog.append(body);
  const panels = createPanels({ ui, createRightPaneElement, createRightPaneAction });
  let run = null;

  const say = (value, error) => updateStatus(status, value, error);
  // MIRA's message dialog takes its content as nodes.
  const ask = (content, confirmLabel, cancelLabel) => { const line = document.createElement("p"); line.textContent = content; return openMessageDialog({ content: [line], confirmLabel, cancelLabel }); };
  const failure = (error) => say(text(error?.text ?? "reason.damaged"), true);
  const button = (label, variant, click, disabled = false) => { const item = buildButton(label, { variant }); item.disabled = disabled; item.addEventListener("click", click); return item; };
  // One panel at a time, with its title and its footer buttons.
  function show(phase, titleKey, panel, left = [], right = [], { narrow = false } = {}) {
    if (run.frame && !["report", "undoReport"].includes(phase)) {
      const frame = run.frame;
      frame.focus = document.activeElement;
      frame.position = [body, holder, ...holder.querySelectorAll("*")].filter(node => node.scrollTop || node.scrollLeft)
        .map(node => [node, node.scrollTop, node.scrollLeft]);
      frame.message = status.textContent;
      run.history.push(frame);
    }
    display({ phase, titleKey, panel, left, right, narrow });
  }
  function display(frame) {
    const { phase, titleKey, panel, left, right, narrow } = frame;
    run.frame = frame; run.phase = phase; title.textContent = text(titleKey,panel.values); say(frame.message ?? "");

    setDialogNarrow(dialog, narrow);
    run.frameWatch?.abort();
    holder.replaceChildren(panel.element);
    run.frameWatch = panel.watch?.();
    setFooter(left, right);
    frame.focus?.focus({ preventScroll: true });
    for (const [node, top, side] of frame.position ?? []) { node.scrollTop = top; node.scrollLeft = side; }
  }
  async function previous() {
    const state = run, frame = state.history.at(-1);
    if (!frame || state.busy) return;
    state.frame.panel.clear?.();
    if (frame.phase==="source" || frame.phase==="site") state.origin=undefined;
    if (state.acquired && frame.phase===state.group && state.job) {
      const job=state.job;
      if(!await ask(text("stop.text"),text("stop.abort"),text("stop.continue"))||run!==state||state.job!==job) return;
      await host.cancel(state.job).catch(()=>{});
      Object.assign(state,{job:null,preview:null,acquired:false,selection:null,map:null,skipMap:false,files:[]});

    }
    if (frame.phase === "source" && state.job) {
      if (state.preview && !await ask(text("stop.text"), text("stop.abort"), text("stop.continue"))) return;
      if (state !== run) return;
      const job = state.job;
      Object.assign(state, { job: null, preview: null, manualParts: null, map: null, skipMap: false, states: null, files: [], select: null, selection: null, downloaded: false });
      await host.cancel(job).catch(() => {});
      if (state !== run) return;
    }
    display(state.history.pop());
  }
  function setFooter(left, right) {
    const side = (items) => { const group = document.createElement("div"); group.className = "mira-dialog-actions--inline"; group.append(...items); return group; };
    footer.className = "local-ui-export-footer " + (run.phase === "source" ? "mira-dialog-actions--end" : "mira-dialog-actions--spread");
    footer.replaceChildren(side(left), right.length === 2 && right[0].dataset.localUiTextAction === "true" ? buildOptionalActions(...right) : side(right));
  }

  const reading=(task,drop)=>readPanel(task,{drop,current:()=>run,button,text,holder,footer,say,failure});
  async function ensureJob(state, signal) {
    if (state.job) return;
    const job = await host.createJob();
    if (state === run && !signal.aborted) { state.job = job; return; }
    await host.cancel(job).catch(() => {});
    signal.throwIfAborted();
  }

  const acquire=createAcquisitionPages({run:()=>run,host,store,text,button,panels,show,previous,reading,ensureJob,say,proceed,showRequest,showFile,
    createRightPaneElement,createRightPaneField,createRightPaneAction,attachSecretToggle});
  function showSource() {
    const choices = sourceChoices(run.apps, ui);
    let next = null;
    const panel = panels.source(choices, () => { next.disabled = false; });
    next = button(text("wizard.next"), "primary", () => {
      const choice=panel.selected(),app=appOf(choice?.app);
      return acquire.choose(choice,app);
    }, true);
    show("source", "source.title", panel, [button(text("wizard.cancel"), "action", finish)], [next]);
  }

  // "A file I already have", or the Import row's "From a backup file", which has no first page to go back to (D1).
  function showFile(choice, group = "file", supplied) {
    let next = null;
    const panel = panels.file({ onFiles: (files) => accept(files, panel, next), group });
    next = button(text("wizard.next"), "primary", () => proceed(), true);
    show("file", `${group}.title`, panel, group === "file" ? [button(text("wizard.back"), "action", previous)] : [], [next], { narrow: group === "backupFile" && "short" });
    run.group = group;
    if(supplied) void accept(supplied,panel,next);
  }

  // An app's own declaration from the registry: its panels and its steps' links (Appendix F).
  const appOf = (id) => run.apps.find((app) => app.id === id) ?? null;
  // After a file panel: a manifest goes to its downloads, an export with projects but no map to the fork (O18), the rest to select.
  function proceed() {
    const preview = run.preview, guide = appOf(preview.app)?.guide;
    if(preview.accounts) return acquire.accounts(appOf(preview.app),preview.accounts);
    if (guide?.download && preview.manifest && !run.downloaded && !preview.chats.some((chat) => chat.conversationId)) return showDownload(guide);
    if (guide?.fork && preview.needsMap) return showFork(guide);
    return showSelect();
  }
  // D18: the app's request steps; the drop area moves on by itself once the file is read.
  async function showRequest(app) {
    if (!await reading(async (state, signal, check) => { await ensureJob(state, signal); check(); return true; })) return;
    run.group = app.guide.request;
    const field=app.guide.site&&!run.origin?createRightPaneField(text("site.placeholder"),"url"):null;
    const guideOrigin=()=>app.guide.site?run.origin??field?.value.trim():undefined;
    const panel = panels.request({ guide: app.guide, steps: app.getExport.steps, onFiles: async (files) => { if (await accept(files, panel, null)) proceed(); },
      openGuide: target => field&&!guideOrigin()?field.focus():guided((job, signal) => host.guide(job, target, signal,guideOrigin())), openDownloads: () => guided((job, signal) => host.downloads(job, signal)) });
    if(field) panel.element.prepend(panels.fieldRow("site.address",field));
    show(app.guide.request, `${app.guide.request}.title`, panel, [button(text("wizard.back"), "action", previous)], [button(text("wizard.next"), "primary", proceed, true)]);
  }
  const guided = action => reading(async (state, signal, check) => {
    await ensureJob(state, signal); check(); const result = await action(state.job, signal); check(); say(""); return result;
  });
  const readManifest = () => reading((state, signal) => host.manifest(state.job, signal));
  async function showDownload(guide) {
    const info = await readManifest();
    if (!info) return;
    const panel = panels.download({ guide, cards: info.cards, downloads: info.downloads, failure,
      choosePart: (index, file) => reading(async (state, signal, check) => {
        await host.choosePart(state.job, index, file, signal);
        check(); (state.manualParts ??= new Map()).set(index, file);
        say(""); return true;
      }), openLink: index => guided((job, signal) => host.manifestLink(job, index, signal)) });
    const next = button(text("wizard.next"), "primary", async () => {
      const ready = await reading(async (state, signal, check) => {
        const checked = await host.manifestCheck(state.job, null, check, signal);
        check();
        panel.showCheck(checked);
        say("");
        if (checked.missing.length || checked.needsChoice.length) return false;
        const preview = await host.scan(state.job, signal);
        check();
        const states = await store.compare(preview.chats.filter(chat => chat.conversationId));
        check();
        if (!await ask(text(`${guide.download}.found`, { n: checked.found.length }), ui("common.ok"))) return false;
        check();
        Object.assign(state, { preview, states, downloaded: true });
        return true;
      });
      if (ready) proceed();
    });
    show(guide.download, `${guide.download}.title`, panel, [button(text("wizard.back"), "action", previous)], [next]);
  }
  // O18: the fork, at D15's narrower width, then the map; skipping either goes straight to select.
  async function selectWithMap(skipMap) {
    if (run.map && Boolean(run.preview.map) === skipMap) {
      const ready = await reading(async (state, signal, check) => {
        const preview = await host.scan(state.job, signal, skipMap);
        check();
        if (Boolean(preview.map) === skipMap) throw { text: "stale.text" };
        const states = await store.compare(preview.chats.filter(chat => chat.conversationId));
        check();
        Object.assign(state, { preview, states, skipMap });
        return true;
      });
      if (!ready) return;
    }
    showSelect();
  }
  function showFork(guide) {
    const skip = createRightPaneAction(text("wizard.skip"), { surface: "text" });
    skip.addEventListener("click", () => selectWithMap(true));
    show(guide.fork, `${guide.fork}.title`, panels.fork({ guide }), [button(text("wizard.back"), "action", previous)], [skip, button(text(`${guide.fork}.next`), "primary", () => { void showMap(guide); })], { narrow: true });
  }
  async function showMap(guide) {
    const info = guide.firstStep ? await readManifest() : {};
    if (!info) return;
    const projects = run.preview.projects.filter((project) => !project.starter).length;
    let next = null;
    const field=guide.site&&!run.origin?createRightPaneField(text("site.placeholder"),"url"):null;
    const address=field?panels.fieldRow(guide.map+".address",field):null;
    const panel = panels.map({ guide, address, projects, info, detect: signal => host.mapSetup(run.job,signal), openGuide: target => (!field || field.value.trim()) && guided((job, signal) => host.guide(job,target,signal,guide.site?run.origin??field?.value.trim():undefined)),
      copy: () => navigator.clipboard.writeText(ui(`chatImportInstructions.${guide.copy}`)).catch(failure), openDownloads: () => guided((job, signal) => host.downloads(job, signal)),
      onFiles: async (files) => { if (await accept(files, panel, next, true)) panel.added(run.preview.map, projects); } });
    const skip = createRightPaneAction(text("wizard.skip"), { surface: "text" });
    skip.addEventListener("click", () => selectWithMap(true));
    next = button(text("wizard.next"), "primary", () => selectWithMap(false), !run.map);
    if (run.map) panel.added(run.map, projects);
    show(guide.map, `${guide.map}.title`, panel, [button(text("wizard.back"), "action", previous)], [skip, next]);
  }

  // Sends what was dropped to the host, which says whether one app's files are among them (D23).
  // Returns whether the files were read; `quiet` leaves the panel's own list alone (the map panel shows its own).
  function accept(transfer, panel, next, quiet = false) {
    if (run?.frame.panel !== panel) return false;
    return reading(async (state, signal, check, progress) => {
      const files = await filesOf(transfer, signal);
      check();
      if (!files.length) { say(""); return false; }
      if (next) next.disabled = true;
      try {
        if (!quiet && !await prepareInput(files, { state, panel, text, say, host, check, resetInput })) return false;
        check();
        if (quiet) panel.show([]);
        await ensureJob(state, signal);
        check();
        await host.addFiles(state.job, files, (done, total) => {
          check(); if (!quiet) progress(text("progress.reading", { n: [done, total] }));
        }, signal, quiet);
        progress(text("progress.preparing"));
        const preview = await host.scan(state.job, signal, false, state.group === "backupFile");
        check();
        if(!quiet) acquire.feedback(panel,preview);
        if (preview.none || (state.group === "backupFile" && !preview.backup)) {
          panel.show(preview.none ? panels.inputRows(preview) : [], null);
          say(text(preview.none ? "file.none" : "backupFile.text"), true);
          if (!preview.none) { const job = state.job; state.job = null; await host.cancel(job); }
          return false;
        }
        const states = await store.compare(preview.chats.filter((chat) => chat.conversationId));
        check();
        Object.assign(state, { preview, states, map: preview.map, skipMap: false });
        state.files = [...(state.files ?? []).filter(file => !quiet || !file.map), ...files.map(file => ({...file, map:quiet}))];
        if (!quiet) panel.show(panels.inputRows(preview), null);
        say(""); if (next) next.disabled = false;
        return true;
      } catch (error) {
        if (state.job && (signal.aborted || error?.code === "MIRA_CHAT_IMPORT_ONE_APP")) {
          const job = state.job;
          resetInput(state);
          await host.cancel(job).catch(() => {});
        }
        throw error;
      }
    }, panel.drop);
  }

  function showSelect() {
    const resume=run.acquired&&run.preview.acquisitionKey&&run.selection?.preview.acquisitionKey===run.preview.acquisitionKey&&run.selection.preview!==run.preview;
    if (resume||run.selection?.preview === run.preview) {
      const { frame, refresh } = run.selection;
      show(frame.phase, frame.titleKey, frame.panel, frame.left, frame.right, frame);
      display(frame);
      if(resume) run.select.render(run.selection.preview=run.preview,run.states);
      refresh(); return;
    }
    const select = createSelectPanel({ pendingFolders: panels.pendingFolders, ui, createRightPaneElement, createRightPaneField, createRightPaneAction,
      chooseFolder: (reset,ids) => reading((state,signal,check)=>host.find(state.job,reset,signal,check,ids)), onChange: () => refresh(), page: run.page ?? null });
    run.select = select;
    const start = button(text("wizard.import"), "primary", startImport);
    const close = button(text("wizard.close"), "primary", finish), cancel = button(text("wizard.cancel"), "action", finish);
    // A page's Import starts at this panel, so it has nothing to go back to (O29).
    const backs = run.page ? [] : [button(text("wizard.back"), "action", previous)];
    show("select", "select.title", select, backs, [cancel, start]);
    run.selection = { frame: run.frame, preview: run.preview, refresh };
    select.render(run.preview, run.states);
    // When nothing would change, only Close shows, with the reason (O20).
    function refresh() { const none = select.nothingNew(); start.disabled = !run.job || !select.hasWork(); say(none ? select.nothingText() : ""); setFooter(none ? [] : backs, none ? [close] : [cancel, start]); }
    refresh();
  }
  async function startImport() {
    const controller = new AbortController(); run.controller = controller;
    let partial;
    const line = panels.progress();
    show("progress", "progress.title", line, [button(text("wizard.cancel"), "action", () => controller.abort())], [], { narrow: true });
    try {
      const report = await host.run({ job: run.job, preview: run.preview, choices: run.select.choices(), states: run.select.states(), signal: controller.signal,
        progress: line.set, placed: line.placed, partial: effects => { partial = effects; } });
      // A successful done response is definitive, even if Cancel raced its acknowledgement.
      run.wrote = true; run.finished = true; run.importedPersonas = report.imported?.personas > 0;
      const state = run;
      if (report.filed) report.filingTitle = `${appOf(state.preview.app)?.guide?.map}.title`;
      const panel = panels.report(report, { state, onUndo: () => undoLast(null, report.jobId) });
      if (!panel.brief) return show("report", "report.title", panel, [], [button(text("wizard.close"), "primary", finish)]);
      state.phase = "report";
      state.frameWatch?.abort();
      const message = buildStatus({className:"mira-status--saved"});
      message.textContent = text("report.success");
      state.clear = showDialogConfirmation(dialog, message, () => { if (run === state) void finish(); });
    } catch (error) {
      try { await host.cancel(run.job, error?.rejectedBeforeWrite); }
      catch (cleanup) { failure(cleanup); return finish(); }
      run.job = null;
      run.wrote = true;
      if (controller.signal.aborted) return stopped();
      if (partial) {
        show("report", "stopped.text", panels.report(partial, {}), [], [button(text("wizard.close"), "primary", finish)]);
        say(text(error?.text ?? "reason.damaged"), true);
        return;
      }
      await ask(text(error?.text ?? "reason.damaged"), text("wizard.close"));
      return finish();
    }
  }

  async function stopped() {
    const state = run;
    state.job = null; state.finished = false;
    await ask(text("stopped.text"), text("wizard.close"));
    if(state.acquired) {
      while(state.history.length && !["signin","program",state.group].includes(state.history.at(-1).phase)) state.history.pop();
      Object.assign(state,{acquired:false,preview:null,map:null,skipMap:false,files:[]});
      return display(state.history.pop());
    }
    display(state.history.pop());
    state.selection.refresh();
    const ready = await reading(async (_, signal, check) => {
      await ensureJob(state, signal); check();
      await host.addFiles(state.job, state.files, () => check(), signal);
      let preview = await host.scan(state.job, signal, state.skipMap, Boolean(state.page || state.group === "backupFile"));
      check();
      if (state.downloaded && preview.manifest) {
        const parts = await host.manifestCheck(state.job, state.manualParts, check, signal);
        check();
        if (parts.missing.length || parts.needsChoice.length) {
          state.downloaded = false;
          while (state.history.length) {
            const frame = state.history.pop();
            if (frame.panel.showCheck) { display(frame); frame.panel.showCheck(parts); break; }
          }
          return true;
        }
        preview = await host.scan(state.job, signal, state.skipMap);
      }
      check();
      if (preview.none || preview.app !== state.preview.app || Boolean(preview.backup) !== Boolean(state.preview.backup)) throw { text: "file.none" };
      const states = await store.compare(preview.chats.filter(chat => chat.conversationId));
      check();
      state.preview = state.selection.preview = preview;
      state.states = states;
      state.select.render(preview, states);
      return true;
    });
    if (!ready) {
      if (state.job) await host.cancel(state.job).catch(() => {});
      state.job = null;
      if (state.page) return finish();
      resetInput(state);
      say(text("reason.cantRead"), true);
    }
  }

  function resetInput(state) {
    Object.assign(state, { job: null, preview: null, manualParts: null, states: null, map: null, skipMap: false, files: [], select: null, selection: null, downloaded: false });
    const input = () => ["file", state.group].includes(state.phase);
    while (!input() && state.history.length) display(state.history.pop());
    if(state.acquired) {state.acquired=false;return;}
    state.frame.panel.show([]);
    if (state.frame.right[0]) state.frame.right[0].disabled = true;
  }

  // Undo is confirmed in MIRA's own message dialog, then shown in this dialog (O21).
  async function undoLast(last, expectedId) {
    if (!run || run.undoing) return false;
    const state = run;
    state.undoing = holder.inert = footer.inert = closeButton.disabled = true;
    try {
      last ??= await host.last();
      if (!last || (expectedId && last.jobId !== expectedId)) return failure({ text: "stale.text" });
      const sure = await ask(text("undo.text", { n: [last.counts.chats, last.counts.projects] }), text("undo.confirm"), text("undo.cancel"));
      if (!sure) return false;
      const result = await host.undo(last);
      state.wrote = true; state.importedPersonas = false;
      show("undoReport", "undoReport.title", panels.undoReport(result), [], [button(text("wizard.close"), "primary", () => finish())]);
    } catch (error) { failure(error); }
    finally { state.undoing = holder.inert = footer.inert = closeButton.disabled = false; }
    return true;
  }

  // Before Import the stop dialog asks; it writes nothing. After the report, Close just closes.
  async function requestClose() {
    if (!run || run.undoing) return;
    if (run.busy) return run.busy.abort();
    if (["source", "report", "undo", "undoReport"].includes(run?.phase)) return finish();
    if (run.phase === "progress") return run.controller.abort();
    const stop = await ask(text("stop.text"), text("stop.abort"), text("stop.continue"));
    if (stop) finish();
  }
  async function finish() {
    if (!run) return;
    window.removeEventListener("pagehide", leavePage);
    run.frame?.panel.clear?.();
    const done = run; run = null;
    done.clear?.();
    done.frameWatch?.abort(); done.busy?.abort();
    if (done.job && !done.finished) {
      holder.replaceChildren(buildProgressStatus(buildStatus())); footer.replaceChildren(); say("");
      await host.cancel(done.job).catch(() => {});
    }
    if (dialog.open) dialog.close();
    dialog.remove();
    onFinished({ reload: Boolean(done?.wrote), succeeded: Boolean(done?.finished && done.importedPersonas) });
  }
  closeButton.addEventListener("click", () => { void requestClose(); });
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); void requestClose(); });

  const leavePage = event => { if (!event.persisted) void finish(); };
  const mount = async () => { window.addEventListener("pagehide", leavePage); run.history = []; document.body.append(dialog); dialog.showModal(); };
  return Object.freeze({
    async open() { run = { apps: await host.apps(), job: null }; await mount(); showSource(); },
    // The Import row's "From a backup file" goes straight to adding the file (D1, D16).
    async openBackup() { run = { apps: [], job: null }; await mount(); showFile(null, "backupFile"); },
    // A page's Import (O29): a MIRA backup opens this dialog at select, showing only that page's kind. False when the file is not one.
    async openPage(kind, files) {
      const job = await host.createJob();
      try {
        await host.addFiles(job, files, () => {});
        const preview = await host.scan(job, undefined, false, true);
        if (!preview.backup) { await host.cancel(job); return false; }
        run = { apps: [], job, files, page: kind, preview, states: await store.compare(preview.chats.filter((chat) => chat.conversationId)) };
      } catch (error) { await host.cancel(job).catch(() => {}); throw error; }
      await mount(); showSelect();
      return true;
    },
    async openUndo(last) {
      if (run) return;
      run = { apps: [], job: null, phase: "undo" };
      holder.replaceChildren(); footer.replaceChildren(); say(""); title.textContent = text("undo.confirm");
      await mount();
      if (!await undoLast(last)) finish();
    },
  });
}
