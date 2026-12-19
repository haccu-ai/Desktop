// The preview (D17, O4, O5, O20): reads the files a job holds, lets the one
// adapter that recognises them read them into the common model, and describes
// what an import would do, before anything is written. Nothing here writes.
import { createHash } from "node:crypto";
import { inputResult } from "./job.mjs";
import { detect } from "./detect.mjs";
import { checkChat, checkSource, ModelError } from "./model.mjs";
import { canonicalJson, toRecords } from "./records.mjs";
import { createPlacement } from "./placement.mjs";
import { withoutSecrets } from "./backup/jobs.mjs";
import { recoveryKey } from "./transfer.mjs";
import { previewBackup, resumeRows } from "./backup/restore.mjs";

const fail = (code, reason) => { const error = new Error(code); error.code = code; error.reason = reason; throw error; };
const messageDigest = (record) => createHash("sha256").update(canonicalJson(record)).digest("hex").slice(0, 16);

// A chat's identity and what the browser needs to compare it with its own copy
// (O26): each message's id and a short digest of what it says.
export function describeChat(chat, options) {
  const made = toRecords(chat, options);
  if (!made.ok) return { ok: false, reason: made.reason };
  return { ok: true, key: made.conversation.miraImport.sourceId, conversationId: made.conversation.id, bytes: made.bytes,
    currNode: made.conversation.currNode, at: made.conversation.lastModified ?? null, readOnly: made.readOnlyLeaves.length > 0, messages: made.messages.map((record) => [record.id, messageDigest(record)]),
    outputs: made.conversation.miraImport.outputs,
    produced: made.producedFiles.length, dropped: made.droppedImages.length, missing: made.missingFiles.length };
}

// What the import would still have to write, by running placement against a
// writer that only reads. Only the straight mode is previewed this way.
function surveyWriter(writer, tally) {
  const real = Object.freeze({ ...writer });
  return Object.freeze({
    ...real,
    async createProject({ importOrigin }) {
      const found = writer.findByImportOrigin("projects", importOrigin);
      if (!found) tally.projects += 1;
      return { id: found?.id ?? `dry-${importOrigin.sourceId}`, adopted: Boolean(found) };
    },
    async createPortfolio() { return { id: "dry-portfolio", adopted: false }; },
    async publishSource({ ownerKind, ownerId, importOrigin }) {
      if(tally.documents&&importOrigin.sourceId.includes("#doc:")) tally.documents.add(importOrigin.sourceId);
      const origin = { kind: "import", app: importOrigin.app, sourceId: importOrigin.sourceId, ...(importOrigin.jobId ? { jobId: importOrigin.jobId } : {}) };
      const found = writer.findSourceByOrigin(origin, ownerKind, ownerId);
      if (!found) {
        tally.sources += 1;
        if(importOrigin.sourceId.startsWith("file:")) tally.files.add(importOrigin.sourceId.slice(5));
        if (importOrigin.sourceId.startsWith("memory:") || tally.orphans.has(importOrigin.sourceId)) tally.memory = true;
        else tally.owners.add(ownerId);
      }
      return { record: found ?? { id: "dry", name: "dry", revision: 1, contentHash: "0".repeat(64) }, adopted: Boolean(found) };
    },
  });
}
const quietLedger = (ledger) => Object.freeze({ ...ledger, begin: async () => ({}), record: async () => ({}), setMerged: async () => {}, job: () => ({ chats: {} }) });

// A file that is split into lines or elements is listed once, however many pieces it had.
const listedOnce = (rows) => { const seen = new Set(); return rows.filter((row) => { const key = `${row.inputIndex ?? ""}:${row.container ?? ""}\u0000${row.path}\u0000${row.reason}`; return seen.has(key) ? false : (seen.add(key), true); }); };

// Keep one result per original input even when a reader split it into members or lines.
function describeInputs(files, entries, refused, read = {}) {
  const categories = new Map(), reasons = new Map(), sized = new Set();
  for (const entry of entries) {
    const key = entry.inputIndex ?? entry.container ?? entry.path;
    const category = read.categories?.get(entry) ?? "file.chats";
    if (read.categories?.get(entry) === "file.chats") sized.add(key);
    if (!categories.has(key) || category === "file.chats") categories.set(key, category);
  }
  for (const item of refused) reasons.set(item.inputIndex ?? item.container ?? item.path, item.reason);
  return files.map(({ path, size }, index) => {
    const key = categories.has(index) ? index : path;
    const reason = reasons.get(index) ?? reasons.get(path);
    if (read.backup?.inputKey === key) return { path, size, category: "file.backup", saved: read.backup.manifest.createdAt };
    if (reason === "reason.damaged" || read.excluded?.has(key) || read.excluded?.has(path) || !categories.has(key)) return { path, reason: reason ?? "reason.notChat" };
    const category = categories.get(key);
    return { path, size, category, ...(read.chatCategory && read.chatCategory === category ? {showChatCount:true} : {}), ...(sized.has(key) && category === "file.chats" ? { showSize: true } : {}), ...(category === "file.manifest" ? { downloads: read.manifest.total_files } : {}) };
  });
}

export async function buildPreview({ job, resources, reader, extractAttachment, skipMap = false, backupOnly = false, registry, writer, ledger, signal, previewId, parts = null }) {
  const { entries, refused } = await reader.readFiles(resources?.inputs??job.files, { signal });
  const found = await detect(entries, registry);
  const inputs = (resources?.inputs??job.files).concat(job.refusedInputs ?? []);
  const notImported = listedOnce([...(job.refusedInputs ?? []).map((row, i) => inputResult(job.files.length + i, { ...row })), ...refused, ...found.unrecognised.map((row) => inputResult(row.entry.inputIndex, { path: row.entry.path, container: row.entry.container ?? null, reason: row.reason }))]);
  if (found.groups.length > 1) fail("MIRA_CHAT_IMPORT_ONE_APP", "file.oneApp");
  if (!found.groups.length) return { held: null, preview: { previewId, app: null, none: true, inputs: describeInputs(inputs, [], notImported), notImported } };

  const { adapter, entries: own } = found.groups[0];
  const report = { notImported: [] };
  const read = await adapter.read(own, report, { skipMap, backupOnly, signal, extractAttachment, resources, adapter, previousVersions:()=>ledger.versions(adapter.manifest.id) });
  if(read.accounts) {
    const app=adapter.manifest.id;
    resources.requireAccount(app,read.accounts);
    return {held:null,preview:{app,appLabel:adapter.manifest.label,accounts:read.accounts,previewId,chats:[],
      holds:{chats:read.accounts.reduce((sum,a)=>sum+a.chats,0)},inputs:describeInputs(inputs,own,notImported,read)}};
  }
  if (read.none) {
    const rejected = listedOnce([...notImported, ...report.notImported]);
    return { held: null, preview: { previewId, app: adapter.manifest.id, appLabel: adapter.manifest.label, none: true, backup: null,
      inputs: describeInputs(inputs, [], rejected), notImported: rejected } };
  }
  const source = checkSource({ ...read.source, chats: [] });
  if(read.instructionOrigins) source.instructionOrigins=read.instructionOrigins;
  const app = source.app;
  const chats = [], conversations = new Map(), messages = new Map();
  function claim(owners, id, row) {
    const other = owners.get(id);
    if (!other) { owners.set(id, row); return; }
    for (const conflict of [other, row]) Object.assign(conflict, { ok: false, reason: "reason.damaged" });
  }
  for (const input of read.source.chats ?? []) {
    let chat;
    try { chat = checkChat(input); }
    catch (error) {
      if (!(error instanceof ModelError)) throw error;
      chat = { sourceId: typeof input?.sourceId === "string" ? input.sourceId : null, title: typeof input?.title === "string" ? input.title : "", projectRef: null };
      chats.push({ chat, ok: false, reason: "reason.damaged" });
      continue;
    }
    source.chats.push(chat);
    const row = { chat, ...describeChat(chat, { app, jobId: job.id }) };
    if(read.ambiguous?.has(input)) row.ambiguous=chat.projectRef&&read.source.chats.filter(c=>c.projectRef===chat.projectRef).length===1?"report.itemProjectChat":"report.itemChat";
    chats.push(row);
    if (!row.ok) continue;
    claim(conversations, row.conversationId, row);
    for (const [id] of row.messages) claim(messages, id, row);
  }
  if (read.admittedProjects && chats.some(row=>!row.ok)) {
    const admitted=new Set(chats.filter(row=>row.ok).map(row=>row.key));
    source.files=source.files.filter(file=>!file.chatRef || admitted.has(file.chatRef));
    Object.assign(read,read.admittedProjects(admitted));
    source.projects=checkSource({app,projects:read.projects}).projects;
  }
  // A MIRA backup's own members are read by the owners' parts, not as chats, so the reader's refusals of them do not count (O28).
  const backup = read.backup ?? null;
  const ownRefusals = backup ? notImported.filter((row) => (row.inputIndex ?? row.container) !== backup.inputKey) : notImported;
  const held = { versions:read.versions, looseFiles:read.looseFiles,covered:read.covered, groups:read.groups, ambiguousMemory: read.ambiguousMemory, recoveryInputs: read.recoveryInputs, mapSkipped: read.mapSkipped === true, inputHashes: read.inputHashes ?? [], adapter, source, app, adapterVersion: adapter.manifest.version, appName: read.appName ?? adapter.manifest.label, needsMap: read.needsMap === true, losses: read.losses ?? [], chats, notImported: listedOnce([...ownRefusals, ...report.notImported]),
    backup, settingsFile: read.settingsFile ?? null, map: read.map ?? null, manifest: read.manifest ?? null };
  const settingsRow = { kind: "chatSettings", id: "chatInterface", labelKey: "backup.chatInterface", part: "browser", state: "browser", choices: ["overwrite", "skip"], initial: "overwrite" };
  const backupRows = backup && parts ? await previewBackup({ parts, backup, signal }) : held.settingsFile ? [settingsRow] : null;
  // Items that do not fit this computer at all offer no choice, so the report names them from here (O28).
  const settings = backup?.settings ?? held.settingsFile;
  if (settings) {
    const clean = withoutSecrets(settings);
    clean.userOverrides ??= [];
    if (backup) backup.settings = clean;
    else held.settingsFile = clean;
  }
  for (const row of backupRows ?? []) {
    if (row.part !== "browser") continue;
    const value = row.id === "interface" ? backup.preferences : { ...(backup?.settings ?? held.settingsFile), timestamp: 0 };
    if (row.id === "interface") row.keys = Object.keys(value);
    row.digest = createHash("sha256").update(canonicalJson(value)).digest("hex");
    // The first valid standalone settings file wins, even for the same set of inputs.
    if (held.settingsFile && job.files.length > 1) held.recoveryInputs = [row.digest];
  }
  held.notHere = (backupRows ?? []).filter((row) => row.state === "notHere").flatMap((row) => row.notHere?.filter(Boolean).length ? row.notHere.filter(Boolean) : [row.name ?? row.labelKey]);
  const identity=recoveryKey(held, job, {});
  const retry = ledger.retryFor(identity);
  if (retry?.retry.confirmed?.length) for (const row of chats) {
    if (row.ok && (retry.chats[row.key]?.conversationId === row.conversationId || Object.hasOwn(retry.replaced,row.conversationId)))
      row.receiptJob = retry.id;
  }
  if (backupRows) resumeRows(backupRows, retry, writer);
  if (retry?.restore?.browser) for (const row of backupRows ?? []) {
    if (row.part === "browser" && retry.retry.rows.some(item => item.part === row.part && item.id === row.id && item.action === "overwrite"))
      row.pendingWindow = true;
  }
  const holdsFor = (ref) => held.chats.filter((row) => row.ok && row.chat.projectRef === ref).length;
  const tally = { documents:source.instructionOrigins?new Set():null, files:new Set(), projects: 0, sources: 0, owners: new Set(), memory: false,
    orphans: new Set(source.memory.filter(file => file.projectRef).map(file => file.projectRef + "#memory:" + file.sourceId)) };
  const placed = held.chats.filter((row) => row.ok).map((row) => ({ ...row.chat, sourceId: row.key, conversationId: row.conversationId }));
  // Run the same placement as a commit would, against a writer that only reads.
  await createPlacement({ ledger: quietLedger(ledger), writer: surveyWriter(writer, tally) })
    .commit({ jobId: "survey", app, appName: held.appName, fingerprint: "survey", source: { ...source, chats: placed, needsMap: held.needsMap }, choices: { mode: "straight" } });

  // A revised instruction is also a project document when its original
  // slot is occupied. Count that revision once, including on a repeat.
  const documentsOf=project=>{
    const ids=source.instructionOrigins?.get(project.sourceId);
    if(!ids) return project.documents.length;
    const revisions=ids.filter(id=>tally.documents.has(project.sourceId+"#doc:"+id));
    return project.documents.length-(ids.length-1)+revisions.length;
  };
  const pending = ledger.pendingChats?.(app) ?? {};
  const preview = {
    inputs: describeInputs(inputs, own, held.notImported, read),
    ...(resources?.inputs?{acquisitionKey:identity}:{}),
    previewId, app, adapterVersion: held.adapterVersion, inputVersion: identity, appLabel: held.appName, needsMap: held.needsMap, losses: held.losses,
    ...(held.groups?.length?{groups:held.groups.map(({id,name,files})=>{
      const pending=files.filter(file=>tally.files.has(file));
      return {id,name,files,pending,applied:!pending.length};
    })}:{}),
    ...(read.looseFiles?{looseFiles:source.files.length,newLooseFiles:tally.files.size}:{}),
    holds: { chats: chats.length, projects: source.projects.filter((row) => !row.starter).length, files: read.totals ? read.totals.library+read.totals.additional : source.files.length, memory: source.projects.reduce((sum, row) => sum + row.memory.length, source.memory.length),
      documents: source.projects.reduce((sum, row) => sum + documentsOf(row), 0) },
    projects: source.projects.map((project) => {
      const present = writer.findByImportOrigin("projects", { app, sourceId: project.sourceId });
      const owner = present || ledger.merged(app, project.sourceId) ? null : writer.findByName("projects", project.name);
      return { sourceId: project.sourceId, name: project.name, ...(read.latest?.has(project.sourceId)?{latest:read.latest.get(project.sourceId)}:{}), starter: project.starter, chats: holdsFor(project.sourceId), documents: documentsOf(project), memory: project.memory.length,
        newSources: tally.owners.has(present?.id ?? ledger.merged(app, project.sourceId) ?? `dry-${project.sourceId}`),
        present: Boolean(present), merged: Boolean(ledger.merged(app, project.sourceId)), sameName: Boolean(owner && !owner.system) };
    }),
    chats: held.chats.map((row) => row.ok
      ? { sourceId: row.key, title: row.chat.title, projectRef: row.chat.projectRef,
        ...(backup ? { projectRefs: Array.isArray(backup.filing[row.key]) ? backup.filing[row.key].filter(id => typeof id === "string" && id !== "general") : [] } : {}),
        conversationId: row.conversationId, readOnly: row.readOnly, bytes: row.bytes, messages: row.messages, currNode: row.currNode, at: row.at, ...(row.outputs ? { outputs: row.outputs } : {}),
        ...(row.receiptJob ? {receiptJob:row.receiptJob} : {}),
        ...(Object.hasOwn(retry?.replaced ?? {}, row.conversationId) ? { pendingOverwrite:true } : {}),
        needsFiling: pending[row.key]?.conversationId === row.conversationId || (Boolean(row.chat.projectRef) && writer.membership(row.conversationId).length === 0) }
      : { sourceId: row.chat.sourceId, title: row.chat.title, projectRef: row.chat.projectRef, conversationId: null, reason: row.reason }),
    unsorted: held.chats.filter((row) => row.ok && !row.chat.projectRef).length,
    memory: source.memory.length,
    // Written for the first time by a straight import: what is not yet in MIRA by import identity.
    news: { projects: tally.projects, sources: tally.sources, memory: tally.memory },
    notImported: held.notImported,
    // A Claude project map's counts (O18) and a recognised Claude manifest (D18).
    map: held.map ? held.map.counts : null,
    manifest: Boolean(held.manifest),
    // A backup's items, or the interface's own settings file as one Chat settings row (D16).
    backup: backupRows ? { rows: backupRows, settingsFile: Boolean(held.settingsFile) } : null,
  };
  held.previewSummary={projects:preview.projects,rows:backupRows};
  return { held, preview };
}
