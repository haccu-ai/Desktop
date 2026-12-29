import {restoreSeamFiling} from "./seam-membership.js";
import { buildLineItemCard, cardActionColumn } from "./style-central.js";
import { createChatImportStore, verifyWindow, restoreWindowSettings, undoWindowSettings } from "./chat-import-store.js";
import { providerConnectMenu } from "./provider-connect-menu.js";
import { identityOf, fillText } from "./chat-import-select.js";
import { createImportWizard } from "./chat-import-wizard.js";
import { createBackupDialog, receiveRecord, sendRecord } from "./chat-import-backup.js";

const BASE = "/_runtime/imports", FOCUS_KEY = "miraChatImportFocus";

// The browser's side of the host's import routes: it sends files, receives chats in batches and writes them
// to the interface's own store, one transaction per chat, then tells the host what it wrote (O5, O10, O15).
async function metadata(response, path, onProgress) {
  const invalid = () => { throw new Error("MIRA_CHAT_IMPORT_CHANGED"); };
  const reader = response.body.pipeThrough(new TextDecoderStream("utf-8", { fatal: true })).getReader();
  let pending = "", batch = 0, result;
  async function next() {
    let end;
    while ((end = pending.indexOf("\n")) === -1) {
      const { value, done } = await reader.read();
      if (done) invalid();
      pending += value;
    }
    const part = JSON.parse(pending.slice(0, end));
    pending = pending.slice(end + 1);
    return part;
  }
  try {
    while (true) {
      const first = await next();
      if (onProgress) {
        if (first.done) return first.done;
        if (!first.progress) invalid();
        onProgress(first.progress);
        continue;
      }
      if (!Number.isSafeInteger(first.pieces) || first.pieces < 1) invalid();
      const { key, data } = await receiveRecord(path, batch, first.pieces, piece => piece ? next() : first, value => value.key);
      if (!batch && key === "head") result = data;
      else if (key === "end" && data === batch && result) return result;
      else if (result && Array.isArray(data) && data.length <= 50 && ["ids", "chats", "recoverable"].includes(key)) {
        if (key === "ids") result.last.conversationIds.push(...data);
        else (result[key] ??= []).push(...data);
      } else invalid();
      batch += 1;
    }
  } finally { await reader.cancel(); }
}

function createHost(store, label, seams) {
  async function call(path, { method = "GET", body, raw, signal, token, requestId, onProgress } = {}) {
    const headers = { accept: "application/x-ndjson" };
    if (token) headers["x-mira-undo"] = token;
    if (requestId) headers["x-mira-undo-request"] = requestId;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(BASE + path, { method, signal, keepalive: method === "DELETE", headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    if (response.ok && response.headers.get("content-type") === "application/x-ndjson") return metadata(response, BASE + path, onProgress);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error?.code ?? "MIRA_CHAT_IMPORT_FAILED"), { code: data.error?.code, text: data.error?.text });
    return data;
  }
  const post = (path, body = {}, signal) => call(path, { method: "POST", body, signal });

  // Keep each acknowledgement below the same record count as a delivery batch.
  async function receipts(path, fields, envelope, token) {
    const submit = body => call(path, { method: "POST", body, token });
    const count = Object.values(fields).reduce((n, rows) => n + rows.length, 0);
    if (count <= 50) return submit(envelope(fields));
    let index = 0, size = 0, sent = 0, chunk = {};
    for (const [key, rows] of Object.entries(fields)) for (const row of rows) {
      (chunk[key] ??= []).push(row);
      size += 1;
      sent += 1;
      if (size < 50 && sent < count) continue;
      const result = await submit({ ...envelope(chunk), page: { version: 1, index, final: sent === count } });
      if (sent === count) return result;
      if (result.next !== index + 1) throw new Error("MIRA_CHAT_IMPORT_STALE");
      index += 1;
      size = 0;
      chunk = {};
    }
  }

  // One batch's chats: a chat sent in pieces is gathered first. Each chat the owner chose to Overwrite is saved with the host before it is replaced.
  async function batchChats(job, batch, signal) {
    if (batch.pieces) {
      return [await receiveRecord(job, batch.index, batch.pieces,
        (piece) => call(`/${job}/chats?batch=${batch.index}&piece=${piece}`, { signal }))];
    }
    return (await call(`/${job}/chats?batch=${batch.index}`, { signal })).chats;
  }
  async function saveReplaced(job, chats, signal, states, batch) {
    for (const item of chats) {
      if (!item.replace) continue;
      signal.throwIfAborted();
      const id = item.conversation.id;
      const [record] = await store.exportChats([id], new Map([[id, states[item.sourceId]?.version]]));
      await sendRecord(job, batch, id, record, (body) => post(`/${job}/replaced?batch=${batch}`, body, signal));
      batch += 1;
    }
    return batch;
  }

  async function undoClaim(last) {
    const base = `/${last.jobId}/undo`;
    // The exclusive Web Lock is released even if the tab dies before it
    // receives a reply. Only that lock's next holder resumes this exchange.
    const key = "mira.chatImport.undoRequest", saved = localStorage.getItem(key);
    const resume = saved?.startsWith(last.jobId + ":") === true;
    // Confirmation may have been open in a different tab before this lock.
    // Do not displace a newer interrupted operation with that stale choice.
    if (saved && !resume && (await call("/last")).last?.jobId !== last.jobId)
      throw Object.assign(new Error("MIRA_CHAT_IMPORT_STALE"), { text: "stale.text" });
    const requestId = resume ? saved.slice(last.jobId.length + 1) : crypto.randomUUID();
    if (!resume) localStorage.setItem(key, last.jobId + ":" + requestId);
    const start = () => call(base + "/start", { method: "POST", body: { resume }, requestId });
    let claim;
    try { claim = await start(); }
    catch (error) {
      if (!(error instanceof TypeError)) throw error;
      claim = await start();
    }
    const { token } = claim;
    if (!token) throw new Error("MIRA_CHAT_IMPORT_STALE");
    const release = () => call(base, { method: "DELETE", token }).catch(() => {});
    window.addEventListener("pagehide", release, { once: true });
    try {
      const result = await settleUndo(last, claim, base, token);
      localStorage.removeItem(key);
      return result;
    }
    catch (error) { await release(); throw error; }
    finally { window.removeEventListener("pagehide", release); }
  }
  async function settleUndo(last, claim, base, token) {
    const read = path => call(path, { token });
    if (!Number.isSafeInteger(claim.total) || claim.total < 0) throw new Error("MIRA_CHAT_IMPORT_STALE");
    if (claim.replay) return call(base, { method: "POST", body: { revision: claim.revision }, token });
    const gone = { removed: [], kept: [] }, back = { restored: [], keptReplaced: [] };
    let page = claim, batch = 0;
    for (let offset = 0; offset < claim.total;) {
      if (!page.ids.length || page.revision !== claim.revision) throw new Error("MIRA_CHAT_IMPORT_STALE");
      const result = await store.removeUnchanged({ jobId: last.jobId, conversationIds: page.ids });
      gone.removed.push(...result.removed);
      gone.kept.push(...result.kept);
      offset += page.ids.length;
      if (offset < claim.total) page = await read(`${base}/page?batch=${++batch}`);
    }
    if (last.counts.replaced > 0) for (let index = 0, pages = 1; index < pages; index += 1) {
      const saved = await read(`/${last.jobId}/replaced?batch=${index}`);
      pages = saved.batches;
      const chats = saved.pieces ? [await receiveRecord(last.jobId, index, saved.pieces,
        (piece) => read(`/${last.jobId}/replaced?batch=${index}&piece=${piece}`))] : saved.chats;
      const result = await store.restore({ jobId: last.jobId, saved: chats });
      back.restored.push(...result.restored);
      back.keptReplaced.push(...result.keptReplaced);
    }
    // The window's own settings go back unless changed since; those kept are named in the undo report.
    const settings = last.counts.settings > 0 ? (await read(`/${last.jobId}/settings`)).saved : null;
    const keptSettings = settings ? undoWindowSettings(settings).map((id) => label(`backup.${id}`)) : [];
    // Filing cleanup cannot invalidate already completed chat removals.
    if(seams && gone.removed.length){
      try{
        let state=await seams.refresh();
        for(const conversationId of gone.removed) if(state.seams.some(s=>s.conversationId===conversationId))
          state=await seams.change({kind:"unlink",conversationId},undefined,state.revision);
      }catch{ /* Preserve the undo receipt even if the catalogue is unavailable. */ }
    }
    return receipts(base, { ...gone, ...back }, rows => ({ revision: claim.revision, ...rows, keptSettings }), token);
  }

  return Object.freeze({
    apps: async () => (await call("/apps")).apps,
    results: async () => (await call("/results")).reports,
    seen: ids => post("/results", { seen: ids }),
    last: async () => (await call("/last")).last,
    createJob: async () => (await post("")).jobId,
    cancel: (job, rejected) => call(`/${job}${rejected ? "?rejected=1" : ""}`, { method: "DELETE" }),
    scan: async (job, signal, skipMap = false, backupOnly = false) => store.compareWindow(await post(`/${job}/scan`, { skipMap, backupOnly }, signal)),
    async find(job,reset,signal,check,confirmed) {
      if (confirmed) {
        const {chats} = await post(`/${job}/find`,{confirmed},signal);
        const states = await store.compare(chats);
        check();
        return states;
      }
      const choice = await post(`/${job}/folders`,{reset},signal);
      check();
      if (choice.cancelled || choice.gone) return choice;
      const result = await post(`/${job}/find`,{},signal);
      check();
      return result;
    },
    async addFiles(job, files, progress, signal, map = false) {
      if (map && files.length !== 1) throw { text: "reason.damaged" };
      for (const [index, { path, file }] of files.entries()) { await call(`/${job}/files?path=${encodeURIComponent(path)}${map ? "&map=1" : ""}`, { method: "PUT", raw: file, signal }); progress(index + 1, files.length); }
    },
    // An export's manifest and the Downloads folder (D18), and the import's guide links (D19).
    mapSetup: (job, signal) => call(`/${job}/map-setup`, { signal }),
    manifest: (job, signal) => call(`/${job}/manifest`, { signal }),
    manifestLink: (job, batchIndex, signal, automatic = false) => post(`/${job}/manifest/link`, { batchIndex, automatic }, signal),
    choosePart: (job, index, file, signal) => call(`/${job}/files?path=${encodeURIComponent(file.name)}&batchIndex=${index}`, { method: "PUT", raw: file, signal }),
    async manifestCheck(job, previous, check, signal, automatic = false) {
      let parts = await post(`/${job}/manifest/check`, { automatic }, signal);
      if (!previous?.size) return parts;
      check();
      for (const { batchIndex } of [...parts.missing, ...parts.needsChoice]) {
        const file = previous.get(batchIndex);
        if (!file) continue;
        try { parts = (await this.choosePart(job, batchIndex, file, signal)).parts; }
        catch { check(); previous.delete(batchIndex); }
        check();
      }
      return parts;
    },
    downloads: (job, signal) => post(`/${job}/downloads`, {}, signal),
    acquire: (job, route, body, signal, onProgress) => call(`/${job}/${route}`, { method: "POST", body, signal, onProgress }),
    guide: (job, target, signal, origin) => post(`/${job}/guide`, { target, origin }, signal),
    async run({ job, preview, destination, choices, states, signal, progress, placed, partial }) {
      signal.throwIfAborted();
      const windowRows = (preview.backup?.rows ?? []).filter(row => row.part === "browser" &&
        choices.backup?.some(choice => choice.part === "browser" && choice.id === row.id && choice.action === "overwrite"));
      verifyWindow(windowRows);
      if(destination){
        const current=await seams.refresh();
        if(!current.tasks.some(t=>t.id===destination.id&&t.workspaceId===destination.workspaceId))
          throw {text:"stale.text"};
      }
      const selection = { previewId: preview.previewId, choices };
      const submit = body => post(`/${job}/commit`, body, signal);
      const made = await sendRecord(job, 0, "selection", { id: "selection", value: selection },
        body => submit(body.part ? body : selection));
      signal.throwIfAborted();
      const effects = { imported: { ...made.progress }, overwritten: 0, copied: 0 };
      partial?.(effects);
      placed(made.progress);
      // A backup's window settings apply at once, what they were saved first (O28).
      if (made.restoreSettings) {
        let changed = 0;
        await restoreWindowSettings(made.restoreSettings, values => {
          changed = Number(Boolean(values.restored.settings)) + Number(Boolean(values.restored.preferences));
          return post(`/${job}/settings`, values, signal);
        }, windowRows, signal);
        if (changed) placed({ settings: effects.imported.settings = made.progress.settings + changed });
      }
      const filing=[];
      const written = [], held = new Set(preview.chats.filter((chat) => choices.present?.[chat.sourceId] === "unassigned").map((chat) => chat.conversationId));
      let done = 0, originalBatch = 0;
      const total = made.batches.reduce((sum, batch) => sum + batch.chats, 0);
      if (total) progress("report.kindChats", 0, total);
      for (const batch of made.batches) {
        signal.throwIfAborted();
        const chats = await batchChats(job, batch, signal);
        originalBatch = await saveReplaced(job, chats, signal, states, originalBatch);
        for (const item of chats) {
          signal.throwIfAborted();
          const outcome = await store.write({ conversation: item.conversation, messages: item.messages, replace: item.replace,
            expected: item.replace ? states[item.sourceId]?.version : undefined }).catch(error => {
              if (!written.length && item.replace && ["MIRA_CHAT_IMPORT_ID_COLLISION","MIRA_CHAT_IMPORT_CHANGED"].includes(error.code))
                error.rejectedBeforeWrite = true;
              throw error;
            });
          // A resumed Copy targets the same destination id. Only its own intact receipt counts.
          const id = item.conversation.id;
          if (outcome.state === "skipped" && !await store.verifyReceipt(id, item.sourceId, made.jobId)) throw { text: "stale.text" };
          if (item.replace) effects.overwritten++;
          else if (choices.mode === "newPortfolio" || choices.chats?.[item.sourceId] === "duplicate") effects.copied++;
          else effects.imported.chats++;
          written.push(id); held.add(id);
          if(!item.replace && item.conversation.miraSeam)filing.push(item.conversation);
          done += 1; progress("report.kindChats", done, total);
        }
      }
      // Membership only for chats this browser holds with the import's receipt.
      // A chat waiting for a map is confirmed too, so its provisional placement is recorded (O18).
      const resumed = [];
      for (const { id, key } of made.recoverable ?? []) {
        signal.throwIfAborted();
        if (!await store.verifyReceipt(id, key, made.jobId)) throw Object.assign(new Error("MIRA_CHAT_IMPORT_STALE"), { text: "stale.text" });
        resumed.push(id);
      }
      const confirm = made.chats.filter((row) => (row.state === "pending" || row.state === "awaiting map") && held.has(row.conversationId)).map((row) => row.conversationId);
      signal.throwIfAborted();
      for (let start = 0; start < confirm.length; start += 50) await post(`/${job}/confirm`, { conversationIds: confirm.slice(start, start + 50) }, signal);
      signal.throwIfAborted();
      if(!destination && seams && filing.length)await restoreSeamFiling(seams,filing,signal);
      if(destination && (written.length || resumed.length)){
        // Reconcile a lost response or stale revision without writing chats twice.
        for(let attempt=0; ;attempt++){
          const state=await seams.refresh();
          const linked=new Set(state.seams.map(row=>row.conversationId));
          const ids=[...new Set([...written,...resumed])].filter(id=>!linked.has(id));
          if(!ids.length)break;
          if(!state.tasks.some(t=>t.id===destination.id&&t.workspaceId===destination.workspaceId))
            throw {text:"stale.text"};
          try{
            await seams.change({kind:"fileSeams",conversationIds:ids,
              taskId:destination.id,workspaceId:destination.workspaceId},signal,state.revision);
            break;
          }catch(error){
            if(attempt || signal.aborted)throw error;
          }
        }
      }
      return receipts(`/${job}/done`, { written, resumed }, counts => ({ counts }));
    },
    // The browser removes what it can prove unchanged and puts back what the import replaced; the host does the rest.
    undo(last) {
      return navigator.locks.request("mira-chat-import-undo", { ifAvailable: true }, lock => {
        if (!lock) throw Object.assign(new Error("MIRA_CHAT_IMPORT_BUSY"), { text: "busy.text" });
        return undoClaim(last);
      });
    },
  });
}

// "Fable, today at 09:30", "…, yesterday at …" or "…, 3 Mar 2027" (page.undo*).
export function describeLast(last, text, now = new Date()) {
  const at = new Date(last.at), day = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const age = Math.round((day(now) - day(at)) / 86400000);
  if (age === 0) return text("page.undoToday", { App: last.appLabel, time });
  if (age === 1) return text("page.undoYesterday", { App: last.appLabel, time });
  return text("page.undoDate", { App: last.appLabel, date: at.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) });
}

export function createChatImport({ seams, createHouseSelect, ui, attachSecretToggle, createAppModal, createRightPaneElement, createRightPaneField, createRightPaneAction, openMessageDialog, positionRowMenu, showAppMessage }) {
  const text = (key, values) => fillText(ui(`chatImport.${key}`), values);
  const store = createChatImportStore({ indexedDB: window.indexedDB, crypto: window.crypto });
  const host = createHost(store, (key) => text(key), seams);
  let importAction = null, undoRow = null, undoAction = null, undoMeta = null, exportAction = null, returnTo = null, pageReturn = null, pageSuccess = null;
  const backup = createBackupDialog({ metadata, ui, createAppModal, createRightPaneElement, createRightPaneField, store,
    onClosed: () => { const target = returnTo ?? exportAction; returnTo = null; if (target?.isConnected) target.focus(); } });
  // A page's own Export (O29): the same dialog, showing only that page's kind; focus returns to the page's control.
  function exportPage(kind, control) { returnTo = control ?? null; void backup.open({ page: kind }); }
  // A page's own Import (O29): a MIRA backup opens the import dialog showing only that page's kind. False when the file is not one, so the page reads it as before.
  async function importPage(kind, file, control, success) {
    // A backup is gzipped; anything else is the page's own earlier file.
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    if (head[0] !== 0x1f || head[1] !== 0x8b) return false;
    pageReturn = control ?? null; pageSuccess = success ?? null;
    const opened = await wizard.openPage(kind, [{ path: file.name, file }]);
    if (!opened) { pageReturn = null; pageSuccess = null; }
    return opened;
  }

  async function showSettings() {
    const reports = await host.results();
    if (!reports?.length || !importAction?.isConnected) return;
    const heading = document.createElement("strong");
    heading.textContent = text("report.kindSettings");
    const lines = reports.flatMap(report => report.rows.map(({ labelKey, result }) => {
      const line = document.createElement("p");
      line.textContent = [text(labelKey), text(result)].join(" — ");
      return line;
    }));
    if (await openMessageDialog({ content: [heading, ...lines] })) await host.seen(reports.map(report => report.id));
  }
  async function refreshUndo() {
    const last = await host.last().catch(() => null);
    if (!undoRow?.isConnected) return;
    undoRow.hidden = !last;
    if (last) { undoMeta.textContent = describeLast(last, text); undoAction.onclick = () => { void wizard.openUndo(last); }; }
  }
  const wizard = createImportWizard({ seams, createHouseSelect, ui, attachSecretToggle, createAppModal, createRightPaneElement, createRightPaneField, createRightPaneAction, openMessageDialog, host, store,
    onFinished: ({ reload, succeeded }) => {
      const success = succeeded ? pageSuccess : null; pageSuccess = null;
      if (reload) {
        if (success?.reloadKey) { try { sessionStorage.setItem(success.reloadKey, "1"); } catch { /* confirmation is a convenience only */ } }
        try { sessionStorage.setItem(FOCUS_KEY, "1"); } catch { /* focus is a convenience only */ } location.reload(); return; }
      const target = pageReturn?.isConnected ? pageReturn : importAction; pageReturn = null;
      target?.focus(); void refreshUndo();
    } });

  function row(label, action, detail = "", column = cardActionColumn(action)) {
    const identity = identityOf(label, detail);
    const { heading, actions } = buildLineItemCard(createRightPaneElement, identity);
    if (action.dataset.localUiTooltip) identity.dataset.localUiFloatingItem = action.dataset.localUiTooltip;
    actions.append(column);
    return heading;
  }

  function actionList() {
    const list = document.createElement("div");
    list.className = "mira-stack";
    list.dataset.localUiChatImportSection = "true";
    return list;
  }
  const textAction = (label, tooltip) => {
    const action = createRightPaneAction(label, { surface: "text" });
    action.classList.add("mira-tooltip--below-end");
    action.dataset.localUiTooltip = tooltip;
    return action;
  };

  // Import (with Undo last import) and Export (Back up everything), added once however often settings reconcile;
  // a group of the interface's own rows is hidden with its heading once all its rows are (D16).
  function mount(settingsContent) {
    if (!settingsContent.querySelector(":scope>[data-local-ui-chat-import-section]")) {
      // The Import row's drop-down: "From a backup file" and "From another app" (D1, D16).
      const menu = providerConnectMenu({ label: text("page.importAction"), createRightPaneAction, providerActionColumn: cardActionColumn, positionRowMenu, showAppMessage,
        entries: [{ label: text("page.fromBackup"), run: () => wizard.openBackup() }, { label: text("page.fromApp"), run: () => wizard.open() }] });
      importAction = menu.trigger;
      importAction.classList.add("mira-tooltip--below-end");
      importAction.dataset.localUiTooltip = text("page.importTooltip");
      undoAction = createRightPaneAction(text("page.undoAction"), { surface: "text" });
      undoRow = row(text("page.undoRow"), undoAction);
      undoMeta = undoRow.querySelector(".local-ui-pane-item-meta");
      undoRow.hidden = true;
      const list = actionList();
      list.append(row(text("page.importRow"), importAction, "", menu.column), undoRow);
      exportAction = textAction(text("page.backupAction"), text("page.backupTooltip"));
      exportAction.addEventListener("click", () => { void backup.open(); });
      list.append(row(text("page.backupRow"), exportAction));
      settingsContent.prepend(list);
      void refreshUndo();
      void showSettings().catch(() => {});
      try { if (sessionStorage.getItem(FOCUS_KEY)) { sessionStorage.removeItem(FOCUS_KEY); importAction.focus(); } } catch { /* ignore */ }
    }
    for (const group of settingsContent.children) {
      if (group.dataset.localUiChatImportSection) continue;
      const list = group.querySelector(":scope>h3")?.nextElementSibling;
      if (list) group.hidden = [...list.children].every((item) => item.hidden);
    }
  }
  async function openCodingImport(id, control, taskId, afterImport) {
    const opened = await wizard.openCoding(id,taskId,afterImport);
    if (opened) pageReturn = control;
    return opened;
  }
  return Object.freeze({ mount, backup, exportPage, importPage, openCodingImport });
}
