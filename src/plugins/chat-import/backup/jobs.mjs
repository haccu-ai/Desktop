import {portableSettings} from "../../../ui/portable-settings.js";
// Backup jobs (O3, O29): the tick list, the browser's chats and settings
// staged into the job's folder, the archive written there, and the save
// through the native save chooser, which leaves no partial file. The staged
// archive goes with the job.
import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { isSessionRecord, isSettingsFile } from "../adapters/mira-backup.mjs";
import { assemble, published } from "../transfer.mjs";
import { JOB_LIMITS, createCleanupQueue, createJob } from "../job.mjs";
import {codingLabels} from "../coding-labels.mjs";
import { BACKUP_LIMIT, backupContents, checkSelection, captureBackup, selectedBytes, writeBackup } from "./collect.mjs";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function withoutSecrets(settings) {
  if (!plain(settings)) fail("MIRA_BACKUP_INPUT");
  return portableSettings(settings);
}

export function createBackupJobs({ dataRoot, portableCoding, parts, saveBackup, resolvePublic, appVersion = "", limit = BACKUP_LIMIT, track = (work) => work, isOpen = () => true }) {
  const jobs = new Map(), cleanup = createCleanupQueue();
  const entry = (id) => jobs.get(id) ?? fail("MIRA_CHAT_IMPORT_UNKNOWN_JOB");
  const pending = new Map();
  function admit(action, requestSignal, id = Symbol()) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    if (requestSignal?.aborted) stop();
    else requestSignal?.addEventListener("abort", stop, { once: true });
    const check = () => { if (!isOpen() || controller.signal.aborted) fail("MIRA_CHAT_IMPORT_CLOSED"); };
    const work = (async () => {
      check();
      try {
        const captures = new Map();
        const listed = await backupContents(parts, controller.signal, captures);
        check();
        return await action(listed, controller, check, captures);
      } catch (error) { check(); throw error; }
    })().finally(() => {
      requestSignal?.removeEventListener("abort", stop);
      pending.delete(id);
    });
    pending.set(id, { controller, work });
    track(work.catch(() => {}));
    return work;
  }
  function verify(held) {
    for (const item of held.chosen) {
      if (item.kind === "chats" && !held.ids.has(item.id)) fail("MIRA_BACKUP_CHANGED");
      if (item.kind === "chatSettings" && ["chatInterface", "interface"].includes(item.id) && !held.settings.has(item.id)) fail("MIRA_BACKUP_CHANGED");
    }
  }

  // A reserved selection is not a job yet. Keep one bounded, expiring upload;
  // no folder, inventory, or write until assemble verifies the whole record.
  let upload;
  function clearUpload() {
    clearTimeout(upload?.timer);
    upload = null;
  }
  function selectionPart(body) {
    if (body?.begin === true) {
      if (upload) fail("MIRA_CHAT_IMPORT_BUSY");
      upload = { id: randomUUID(), timer: setTimeout(clearUpload, 120_000).unref() };
      return { uploadId: upload.id };
    }
    if (!upload || body?.part?.jobId !== upload.id || body.part.id !== "selection") fail("MIRA_BACKUP_SELECTION_INVALID");
    try {
      const ready = assemble(upload, upload.id, 0, body);
      if (!ready) { upload.timer.refresh(); return { pending: true }; }
      const value = ready.chats[0].value;
      if (!Array.isArray(value)) fail("MIRA_BACKUP_SELECTION_INVALID");
      clearUpload();
      return value;
    } catch (error) { clearUpload(); throw error; }
  }

  async function discard(id) {
    if (upload?.id === id) return clearUpload();
    const starting = pending.get(id);
    if (starting) {
      starting.controller.abort();
      await starting.work.catch(() => {});
    }
    const held = jobs.get(id);
    if (!held) return cleanup.run(id);
    jobs.delete(id);
    held.controller.abort(new Error("MIRA_CHAT_IMPORT_CANCELLED"));
    const active = held.active;
    return cleanup.run(id, async () => {
      await active?.catch(() => {});
      await held.job.remove();
    });
  }

  async function stageBrowser(held, batch, { chats = [], settings, interfacePreferences, reports }) {
      if (!Number.isInteger(batch) || batch < 0 || !Array.isArray(chats)) fail("MIRA_BACKUP_INPUT");
      const wanted = new Set(held.chosen.filter((item) => item.kind === "chats").map((item) => item.id));
      const start = held.job.files.length;
      const stage = async (name, text) => {
        const body = Buffer.from(text, "utf8");
        if (held.job.files.length + 1 >= JOB_LIMITS.archiveEntries) fail("MIRA_BACKUP_TOO_LARGE");
        try { await held.job.addFile("browser/" + name, [body], { signal: held.controller.signal }); }
        catch (error) {
          if (error.code === "MIRA_CHAT_IMPORT_TOO_LARGE") fail("MIRA_BACKUP_TOO_LARGE");
          throw error;
        }
      };
      for (const chat of chats) {
        if (!plain(chat) || typeof chat.id !== "string" || !wanted.has(chat.id) || typeof chat.jsonl !== "string") fail("MIRA_BACKUP_INPUT");
        if (held.ids.has(chat.id)) fail("MIRA_BACKUP_INPUT");
        let records = 0;
        let jsonl=chat.jsonl;
        for (const line of chat.jsonl.split("\n")) {
          if (Buffer.byteLength(line) > JOB_LIMITS.lineBytes) fail("MIRA_BACKUP_TOO_LARGE");
          if (!line.trim() && records) continue;
          let record;
          try { record = JSON.parse(line); } catch { fail("MIRA_BACKUP_INPUT"); }
          if (!isSessionRecord(record, records) || (records === 0 && record.id !== chat.id)) fail("MIRA_BACKUP_INPUT");
          if(!records){
            const labels=codingLabels(record,held.codingLabels?.get(chat.id));
            if(labels || Object.hasOwn(record,"miraSeam")){
              delete record.miraSeam;
              if(labels)record.miraSeam=labels;
              const first=JSON.stringify(record);
              if(Buffer.byteLength(first)>JOB_LIMITS.lineBytes)fail("MIRA_BACKUP_TOO_LARGE");
              jsonl=first+jsonl.slice(line.length);
            }
          }
          records += 1;
        }
        if (records < 2) fail("MIRA_BACKUP_INPUT");
        held.ids.add(chat.id);
        held.chats += 1;
        await stage(`chats/${String(held.chats).padStart(6, "0")}.jsonl`, jsonl);
      }
      const ticked = (itemId) => {
        if (held.settings.has(itemId)) return false;
        held.settings.add(itemId);
        return held.chosen.some((item) => item.kind === "chatSettings" && item.id === itemId);
      };
      if (settings !== undefined) { if (!ticked("chatInterface")) fail("MIRA_BACKUP_INPUT"); await stage("chat-settings.json", JSON.stringify(withoutSecrets(settings))); if (!isSettingsFile(settings)) fail("MIRA_BACKUP_INPUT"); }
      if (interfacePreferences !== undefined) { if (!ticked("interface") || !plain(interfacePreferences)) fail("MIRA_BACKUP_INPUT"); await stage("interface.json", JSON.stringify(interfacePreferences)); }
      if (reports !== undefined) {
        if (!plain(reports) || held.settings.has("reports")) fail("MIRA_BACKUP_INPUT");
        held.settings.add("reports");
        await stage("reports.json", JSON.stringify(reports));
      }
      return { staged: held.job.files.length - start };
  }

  return Object.freeze({
    contents: () => admit(listed => listed),
    // A job for the ticked items, refused before anything is written while they come to more than the limit.
    async create(selection, requestSignal) {
      if (!isOpen()) fail("MIRA_CHAT_IMPORT_CLOSED");
      const id = Array.isArray(selection) ? randomUUID() : upload?.id;
      if (!Array.isArray(selection)) {
        selection = selectionPart(selection);
        if (!Array.isArray(selection)) return selection;
      }
      const chosen = checkSelection(selection);
      return admit(async (listed, controller, check, captures) => {
        const hostBytes = selectedBytes(listed, chosen);
        if (hostBytes > limit) fail("MIRA_BACKUP_TOO_LARGE");
        const available = new Map(listed.flatMap((row) => row.items.map((item) => [`${row.kind}:${item.id}`, item])));
        for (const item of chosen) {
          if (item.kind === "chats" || (item.kind === "chatSettings" && ["chatInterface","interface"].includes(item.id))) continue;
          const present = available.get(`${item.kind}:${item.id}`);
          if (!present || item.documents?.some((id) => !present.children?.documents?.some((doc) => doc.id === id))) fail("MIRA_BACKUP_CHANGED");
        }
        const job = await createJob({ dataRoot, id, limits: { importBytes: limit } });
        let codingLabelsSkipped=false;
        try {
          check();
          const ids=chosen.filter(row=>row.kind==="chats").map(row=>row.id);
          if(ids.length && portableCoding){
            try{captures.set("codingLabels",await portableCoding(ids));}
            catch(error){
              if(error?.code!=="MIRA_CODESEAM_INVALID")throw error;
              codingLabelsSkipped=true;
              try{process.stderr.write("MIRA_DIAGNOSTIC code=backup_coding_labels_skipped\n")}catch{/* Never lose the chat backup to a diagnostic. */}
            }
          }
          await captureBackup(parts, chosen, job, controller.signal, captures);
          check();
        } catch (error) { await cleanup.run(job.id, () => job.remove()); throw error; }
        jobs.set(job.id, { job, controller, chosen, codingLabels:captures.get("codingLabels"), ids: new Set(), settings: new Set(), chats: 0, archive: null });
        // Use the actual owner projections, not whatever the current page happened to display.
        const documentIds=[...captures.values()].flatMap(part=>part.documentIds??[]);
        return { jobId: job.id, documentIds, ...(codingLabelsSkipped?{codingLabelsSkipped:true}:{}) };
      }, requestSignal, id);
    },
    // One batch of the browser's chosen chats, and its settings, staged into the job.
    async putBrowser(id, batch, body = {}) {
      const held = entry(id);
      if (held.saving || held.busy || held.failed) fail("MIRA_CHAT_IMPORT_STALE");
      const value = assemble(held, id, batch, body);
      if (!value) return { pending: true };
      held.busy = true;
      try {
        held.active = stageBrowser(held, batch, value);
        const result = await held.active;
        held.controller.signal.throwIfAborted();
        published(held);
        return result;
      } catch (error) { held.failed = true; throw error; }
      finally { held.busy = false; held.active = null; }
    },
    // Writes the archive into the job's folder, reporting progress, then saves it where the owner chooses.
    async save(id, { fileName, onProgress = () => {} }) {
      const held = entry(id);
      if (held.busy || held.failed || held.partial || held.saving || held.archive) fail("MIRA_CHAT_IMPORT_STALE");
      try { verify(held); } catch (error) { await discard(id); throw error; }
      held.saving = true;
      const signal = held.controller.signal;
      const target = join(held.job.dir, "backup.tar.gz");
      // Retirement waits for the write to settle; its failure is the caller's to report, not a retirement debt.
      try {
        held.active = writeBackup({ captured: held.job.files, selection: held.chosen, target, resolvePublic, appVersion, limit, onProgress, signal });
        const written = await held.active;
        signal.throwIfAborted();
        held.archive = { path: target, fileName, bytes: written.fileBytes, sha256: written.sha256 };
        held.active = Promise.resolve(saveBackup({ jobId: id, fileName, signal }));
        const result = await held.active;
        return { savedAs: result?.savedAs === true, bytes: written.fileBytes, files: written.files };
      } finally { held.active = null; await track(discard(id)); }
    },
    // The staged archive in the shape the native export writer reads (section 4).
    async open(id) {
      const archive = entry(id).archive ?? fail("MIRA_CHAT_IMPORT_UNKNOWN_JOB");
      const handle = await open(archive.path, "r");
      return Object.freeze({ bytes: archive.bytes, fileName: archive.fileName, handle, mediaType: "application/gzip", sha256: archive.sha256, release: () => handle.close() });
    },
    cancel: (id) => track(discard(id)),
    settleCleanup: cleanup.settle,
    cancelAll() { clearUpload(); for (const {controller} of pending.values()) controller.abort(); for (const id of [...jobs.keys()]) void track(discard(id)).catch(() => {}); },
  });
}
