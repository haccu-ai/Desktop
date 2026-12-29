import { acquisition, resources } from "./acquire.mjs";
import { searchFor, choose, find, confirmedFiles } from "./find.mjs";
import { settingResults } from "../../lib/backup-pending.mjs";
import { guardJobOperations, createCleanupQueue, createJob, removeLeftoverJobs } from "./job.mjs";
import { openLedger, receiptPage } from "./ledger.mjs";
import { createPlacement } from "./placement.mjs";
import { createRegistry } from "./adapters/registry.mjs";
import { detect } from "./detect.mjs";
import { createReader } from "./reader.mjs";
import { buildPreview } from "./scan.mjs";
import { assemble, published, completedWrites, expectedWrites, BATCH, checkPageChoices, commitPlacement, recoveryKey, commitFingerprint, resumeProjects, serveBatch, metadataPages, selectionBody } from "./transfer.mjs";
import { buildReport } from "./report.mjs";
import { createUndo, undoAccess } from "./undo.mjs";
import { reportLinks } from "./backup/report-links.mjs";
import { createBackupJobs } from "./backup/jobs.mjs";
import { checkRestore, recordRestore, restoreSettings, restoreSessions } from "./backup/restore.mjs";
import { downloadsFor } from "./adapters/claude-export.mjs";

// F-01 — the complete passive Foundation 6 contract declaration.
export const descriptor = Object.freeze({
  product_contract_refs: ["Chat import from any app: outcomes O1 to O29"],
  provides_capabilities: ["chat-import-detection-preview-and-coordination", "import-recovery-status"],
  requires_capabilities: ["project-import-write", "attachment-extraction", "archive-resolution", "guide-url-open", "import-desktop", "directory-chooser", "site-fetch", "windows-process-list", "backup-part", "backup-save"],
  required_pi_api: ["none; the importer does not use Pi"],
  required_vendor_refs: ["unzipper@0.12.5", "tar-stream@2.2.0", "Node.js@22.24.0", "frozen-ui@c1d0e7a0"],
  allowed_mira_shims: ["S-UI-HOST/1"],
  owned_side_effect_families: ["chat-import-job-files", "selected-folder-read", "local-app-discovery-and-copy", "selected-site-read", "chat-import-ledger-write", "import-writes-through-projects", "backup-staging-and-publication", "restore-and-undo-coordination"],
  durable_state_owner: "chat-import owns job folders, the import ledger, pending restores and undo originals; projects-rag owns projects, portfolios, memberships and sources; the browser owns chat storage",
  durable_namespaces: ["chat-import/"],
  instance_scope: "HYBRID",
  cardinality_key: "MIRA_USER_DATA_ROOT_INCARNATION",
  session_binding_mode: "incarnation data owner; one admitted job per import",
  pi_providers_registered: [],
  pi_tools_registered: [],
  pi_hooks_registered: [],
  browser_surface_contributions: ["Import/Export wizard, program and site selection, missing-file search, backup, restore, reports and Undo; scoped page import/export"],
  startup: "read-only recovery before owner startup; remove leftover job folders; admit jobs only after activation",
  failure_degraded_behavior: "an interrupted import keeps what was written, each item tied to its import identity, and a rerun completes it without duplicates",
  shutdown_cleanup: "close admission, cancel admitted jobs, join them and remove their folders",
  migration_version_law: "ledger version 1; any other version is refused and never rewritten",
  security_trust_class: "controlled-first-party; owner-selected inputs, same-origin sign-in, read-only database copies, guided download checks and owner-approved backup parts",
  plugin_id: "chat-import",
  plugin_contract_version: "1.0.0-phase4",
});

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };

// The job coordinator. `projects` is Projects' import writer; `adapters` is
// the delivered list unless a test passes its own. Each route of the HTTP
// adapter only validates its request and calls the method named for it.
export function createChatImport({ dataRoot, projects, adapters, ...context }) {
  if (typeof dataRoot !== "string" || !dataRoot || !projects || typeof projects.createProject !== "function") fail("MIRA_CHAT_IMPORT_UNAVAILABLE");
  const registry = createRegistry(adapters);
  const limits = context.batchLimits ?? BATCH;
  const jobs = new Map();
  const states = new Map();
  const settling = new Set(), cleanup = createCleanupQueue();
  let ledger = null, placement = null, undo = null, initialized = false, open = false, retiring = false, running = null;

  const live = () => { if (retiring) fail("MIRA_CHAT_IMPORT_RETIRED"); };
  // Only one import or undo runs at a time (O21).
  const enter = (owner) => { if (running !== null) fail("MIRA_CHAT_IMPORT_BUSY"); running = owner; };
  let revision = 0;
  const leave = (owner) => { if (running === owner) { running = null; revision += 1; } };
  const state = (id) => { jobs.get(id) ?? fail("MIRA_CHAT_IMPORT_UNKNOWN_JOB"); return states.get(id); };
  // A refused admission is the expected end of a job that lost the race with retirement, not a debt.
  const track = (work) => {
    const unit = work.then(() => {}, (error) => { if (error?.code !== "MIRA_CHAT_IMPORT_CLOSED") throw error; });
    settling.add(unit);
    const done = () => settling.delete(unit);
    unit.then(done, done);
    return work;
  };

  // Back up everything (O3): present only when the composition hands over the owners' parts.
  const backups = context.backupParts ? createBackupJobs({ dataRoot, parts: context.backupParts, saveBackup: context.saveBackup, resolvePublic: context.resolvePublic,
    portableCoding:context.portableCoding, appVersion: context.appVersion, limit: context.backupLimit, track, isOpen: () => open && !retiring }) : null;
  const backup = () => backups ?? fail("MIRA_CHAT_IMPORT_UNAVAILABLE");
  const desktop = () => context.importDesktop ?? fail("MIRA_CHAT_IMPORT_UNAVAILABLE");

  // Cancelling closes the job's work and removes its folder; one removal, however often asked.
  function discard(id, rejected = false) {
    const entry = jobs.get(id);
    if (!entry) return cleanup.run(id);
    jobs.delete(id);
    const mine = states.get(id);
    states.delete(id);
    entry.controller.abort(new Error("MIRA_CHAT_IMPORT_CANCELLED"));
    return track(cleanup.run(id, async () => {
      if (mine.setupChecks?.size) await Promise.allSettled(mine.setupChecks);
      if (mine.active) await Promise.allSettled([mine.active]);
      if (mine.finishing && !mine.disposing) await Promise.allSettled([mine.finishing]);
      try { await mine.manifest?.release(); }
      finally { await entry.job.remove(); }
      // An import cancelled before it wrote anything leaves nothing to undo.
      const ledgerId = mine?.transfer?.ledgerId;
      const emptyAbort = rejected && ledgerId === id && !mine.transfer.recoverable.length && !mine.partial;
      if (ledgerId && ledger.job(ledgerId) && !ledger.job(ledgerId).finishedAt && ledger.isEmpty(ledgerId, emptyAbort)) {
        await ledger.drop(ledgerId);
        if (emptyAbort) await undo.discardOriginals(ledgerId);
      }
      leave(id);
    }));
  }

  function countWindow(mine, values) {
    mine.restore ??= { settings: 0, notHere: [], nextStart: false };
    mine.restore.browserLabels = [values.restored?.settings && "backup.chatInterface", values.restored?.preferences && "backup.interface"].filter(Boolean);
    mine.restore.browser = Number(Boolean(values.restored?.settings)) + Number(Boolean(values.restored?.preferences));
  }

  const api = {
    ...acquisition({registry,state,context}),
    metadataPages, selectionBody,
    registry, context,
    get placement() { return placement; },
    async initialize() {
      live();
      if (initialized) return;
      await removeLeftoverJobs(dataRoot);
      ledger = await openLedger({ dataRoot });
      placement = createPlacement({ ledger, writer: projects });
      undo = createUndo({ dataRoot, ledger, writer: projects, parts: context.backupParts ?? {}, label: (app) => registry.get(app)?.manifest.label ?? app });
      initialized = true;
    },
    // Admission opens only here.
    activate() {
      live();
      if (!initialized) fail("MIRA_CHAT_IMPORT_UNINITIALIZED");
      if (open) fail("MIRA_CHAT_IMPORT_ACTIVATION_INVALID");
      open = true;
    },
    async createJob() {
      if (!open || retiring) fail("MIRA_CHAT_IMPORT_CLOSED");
      const controller = new AbortController();
      // The slot is reserved before the first await so a retirement that
      // starts meanwhile finds it; the whole admission is one tracked unit,
      // so quiesce also waits for the cleanup of a job that lost that race.
      const placeholder = Symbol("job");
      jobs.set(placeholder, { controller, job: null });
      return track((async () => {
        try {
          const job = await createJob({ dataRoot });
          jobs.delete(placeholder);
          if (retiring) { await cleanup.run(job.id, () => job.remove()); fail("MIRA_CHAT_IMPORT_CLOSED"); }
          jobs.set(job.id, { controller, job });
          states.set(job.id, { previewId: 0, held: null, transfer: null, refused: [] });
          return { jobId: job.id };
        } catch (error) { jobs.delete(placeholder); throw error; }
      })());
    },
    // The admitted job's folder and cancellation signal.
    job(id, request) {
      const entry = jobs.get(id);
      if (!entry?.job) fail("MIRA_CHAT_IMPORT_UNKNOWN_JOB");
      return { job: entry.job, signal: request ? AbortSignal.any([entry.controller.signal, request]) : entry.controller.signal };
    },
    detect: (entries) => detect(entries, registry),
    // The public projection of the delivered adapters, in the wizard's order (no paths, locations or functions).
    apps() {
      return registry.adapters.map(({ manifest }) => ({ id: manifest.id, label: manifest.label, order: manifest.order, routes: [...manifest.routes],
        getExport: structuredClone(manifest.getExport), menuLabels: structuredClone(manifest.menuLabels), losses: structuredClone(manifest.losses),
        ...(manifest.guide ? { guide: structuredClone(manifest.guide) } : {}) }));
    },
    // One file the owner gave, streamed into the job under a name the job chooses.
    async addFile(id, path, source, map = false, request) {
      const { job, signal } = this.job(id, request);
      const mine = state(id);
      if (mine.acquired && !map) fail("MIRA_CHAT_IMPORT_INPUT");
      if (map && !mine.held?.adapter.acceptsMap) fail("MIRA_CHAT_IMPORT_INPUT");
      const file = await job.addFile(path, source, { signal, reportLimit: !map });
      if (map) {
        try {
          const reader = createReader({ job, resolvePublic: context.resolvePublic });
          const { entries, refused } = await reader.readFiles([file], { signal });
          if (refused.length || !await mine.held.adapter.acceptsMap(entries)) fail("MIRA_CHAT_IMPORT_INPUT");
          if (mine.mapFile) await job.removeInput(mine.mapFile);
          mine.mapFile = file;
        } catch (error) { await job.removeInput(file); throw error; }
      }
      mine.previewId += 1; mine.held = null; mine.transfer = null;
      return { path: file.path, size: file.size, ...(file.reason ? {reason:file.reason} : {}) };
    },
    async scan(id, skipMap = false, backupOnly = false, request) {
      const { job, signal } = this.job(id, request);
      const mine = state(id);
      mine.revision = revision;
      mine.catalogRevision = projects.catalogRevision?.();
      const reader = createReader({ job, adapters:registry.adapters, resolvePublic: context.resolvePublic });
      mine.previewId += 1;
      const { held, preview } = await buildPreview({ job, resources:resources(mine,context,job), reader, extractAttachment:context.extractAttachment, skipMap, backupOnly, registry, writer: projects, ledger, signal, previewId: mine.previewId, parts: context.backupParts ?? null });
      mine.held = held; mine.transfer = null;
      // A recognised Claude manifest stays with the job after its files are added (D18).
      if (held?.manifest) mine.manifest ??= downloadsFor(held.manifest);
      if (held && (held.search = searchFor(held,context))) preview.find = true;
      return preview;
    },
    async chooseFolder(id,reset,request) {
      return choose(state(id).held?.search,reset,this.job(id,request).signal);
    },
    async find(id,request,confirmed) {
      return find(state(id).held,this.job(id,request),confirmed);
    },
    // Writes projects and sources and plans the batches in which the browser receives the chats.
    async commit(id, { previewId, choices = {} }) {
      const { job, signal } = this.job(id);
      const mine = state(id);
      if (mine.checking || (mine.manifest && !mine.manifest.complete())) fail("MIRA_CHAT_IMPORT_INPUT");
      if (previewId !== mine.previewId) fail("MIRA_CHAT_IMPORT_STALE");
      if (!mine.held) fail("MIRA_CHAT_IMPORT_NOT_SCANNED");
      if (running !== null) fail("MIRA_CHAT_IMPORT_BUSY");
      if (mine.revision !== revision) fail("MIRA_CHAT_IMPORT_STALE");
      const confirmed = confirmedFiles(mine.held.search,choices.confirmed,job,signal);
      enter(id);
      let reservation, initialRevision, settingsStarted = false;
      try {
        // A MIRA backup (O28): projects-rag's items first, so placement files the chats under their new ids.
        const parts = context.backupParts ?? {}, picked = Array.isArray(choices.backup) ? choices.backup : [];
        const backup = mine.held.backup;
        if (backup) checkPageChoices(choices.page, picked, mine.held.previewSummary.rows);
        choices = resumeProjects(mine.held, job, choices, ledger, projects);
        const fingerprint = commitFingerprint(mine.held, job, choices, ledger), app = mine.held.app;
        const mode = choices.mode ?? "straight";
        const reserved = placement.jobFor({ app, fingerprint, choices, jobId: id });
        if (projects.filingClaim?.() || ledger.last()?.undoReceipt || ledger.conflicts(reserved)) fail("MIRA_CHAT_IMPORT_STALE");
        if (!ledger.job(reserved)) reservation = reserved;
        if (backup) await checkRestore(parts, backup, picked, signal);
        initialRevision = projects.catalogRevision?.();
        if (mine.catalogRevision !== initialRevision) fail("MIRA_CHAT_IMPORT_STALE");
        const retry = { key: recoveryKey(mine.held, job, {}), ...(choices.confirmed?.length ? { confirmed:choices.confirmed } : {}), projects: choices.projects, rows: picked.map(({ part, kind, id, action }) => ({ part, kind, id, action })) };
        await ledger.begin({ id: reserved, app, fingerprint, mode, retry });
        if (projects.catalogRevision?.() !== initialRevision) {
          if (reservation) await ledger.drop(reserved);
          fail("MIRA_CHAT_IMPORT_STALE");
        }
        signal.throwIfAborted();
        const {made, restored} = await commitPlacement({ confirmed, projects, initialRevision, parts, backup, choices, picked, reserved,
          signal, ledger, mine, placement, job, limits, fingerprint });
        signal.throwIfAborted();
        const ledgerId = made.transfer.ledgerId;
        if (backup) {
          settingsStarted = true;
          const settings = await restoreSettings({ dataRoot, parts, backup, choices: picked, chats: {}, jobId: ledgerId, ledger, signal,
            checkpoint: result => ledger.record(ledgerId, entry => recordRestore(entry, null, result)) });
          const staged = settings.setAside.filter(row => row.kind !== "chats");
          mine.restore = { labels: staged.map(item => mine.held.previewSummary.rows.find(row => row.part === item.part && row.id === item.id && row.kind === item.kind)?.labelKey),
            settings: new Set(staged.map(row => JSON.stringify([row.kind, row.id]))).size, indices: restored.made?.indices ?? 0,
            notHere: [...(mine.held.notHere ?? []), ...settings.notHere.filter(Boolean)], damaged: restored.made?.notRestored ?? [], nextStart: settings.setAside.length > 0 };
        }
        const pendingWindow = ledger.job(ledgerId).restore?.browser;
        const resume = pendingWindow ? await undo.readReplacedSettings(ledgerId) : null;
        if (pendingWindow && !resume) fail("MIRA_CHAT_IMPORT_STALE");
        if (resume) countWindow(mine, resume);
        signal.throwIfAborted();
        mine.transfer = made.transfer;
        mine.pending = new Set(made.response.chats.filter(row => row.state === "pending" || row.state === "awaiting map").map(row => row.sourceId));
        // The window's own settings, which the browser applies at once (O28, D16).
        const browser = (id) => picked.some((choice) => choice.part === "browser" && choice.id === id && choice.action === "overwrite");
        const settings = browser("chatInterface") ? backup?.settings ?? mine.held.settingsFile : null;
        const reports = backup?.reports ? reportLinks(backup.reports,restored,made.transfer) : null;
        const preferences = browser("interface") ? backup?.preferences ?? null : null;
        const { imported: progress } = buildReport({ held:mine.held, transfer:made.transfer, entry:ledger.job(ledgerId), restore:mine.restore });
        return { ...made.response, progress, ...(settings || preferences || reports ? { restoreSettings: { settings, preferences, ...(reports ? {reports} : {}), ...(resume ? {resume} : {}) } } : {}) };
      } catch (error) {
        try {
          // A lost owner reply can precede its ledger record. Preserve the job for reconciliation.
          const untouched = !settingsStarted && initialRevision !== undefined && projects.catalogRevision() === initialRevision;
          if (reservation && untouched && ledger.job(reservation) && ledger.isEmpty(reservation)) await ledger.drop(reservation);
        } finally { mine.commitFailed = true; }
        throw error;
      }
    },
    async batch(id, index, piece) {
      const mine = state(id);
      if (!mine.transfer) fail("MIRA_CHAT_IMPORT_NOT_COMMITTED");
      return serveBatch({ held: mine.held, transfer: mine.transfer, index, piece, jobId: id });
    },
    // Membership only for chats the browser confirms carry this import's receipt.
    async confirm(id, conversationIds) {
      const mine = state(id);
      if (!mine.transfer) fail("MIRA_CHAT_IMPORT_NOT_COMMITTED");
      const result = await placement.confirm({ jobId: mine.transfer.ledgerId, conversationIds, signal: this.job(id).signal });
      for (const key of result.assigned) mine.pending.delete(key);
      for (const row of result.refused) if (row.reason === "reason.movedSince") mine.pending.delete(row.sourceId);
      mine.refused.push(...result.refused.filter((row) => row.reason !== "notPending"));
      return result;
    },
    async saveReplaced(id, body, batch) {
      const mine = state(id);
      if (!mine.transfer) fail("MIRA_CHAT_IMPORT_NOT_COMMITTED");
      const value = assemble(mine, id, batch ?? mine.nextBatch ?? 0, body);
      if (!value) return { pending: true };
      const result = await undo.saveReplaced(mine.transfer.ledgerId, value.chats, mine.transfer.originals);
      published(mine);
      return result;
    },
    // The window's settings as they were, and as restored, before the browser writes them (O28).
    async saveReplacedSettings(id, values) {
      const mine = state(id);
      if (!mine.transfer) fail("MIRA_CHAT_IMPORT_NOT_COMMITTED");
      const result = await undo.saveReplacedSettings(mine.transfer.ledgerId, values);
      countWindow(mine, values);
      return result;
    },
    // The saved versions of an import still in progress or already finished, for an undo.
    last: () => undo.last(),
    settingResults: seen => track(settingResults(dataRoot, seen, context.startupFailures)),
    ...undoAccess({ live, enter, leave, track, owner: () => undo }),
    // Claude's manifest (D18): its files as cards with no link, the Downloads folder as the owner's system writes it,
    // and the project map panel's first step (D19).
    // Browser discovery reads no staged files. It must not occupy the import's
    // exclusive operation slot when focus returns from a native file picker.
    async mapSetup(id, request) {
      const { signal } = this.job(id, request);
      const pending = state(id).setupChecks ??= new Set();
      const check = Promise.resolve().then(async () => {
        signal.throwIfAborted();
        return context.mapSetup ? context.mapSetup({signal}) : {mapFirstStep:(await context.mapFirstStep?.({signal})) ?? null};
      });
      pending.add(check);
      try { return await check; } finally { pending.delete(check); }
    },
    async manifest(id, request) {
      const { signal } = this.job(id, request);
      const mine = state(id);
      const folder = await desktop().downloadsFolder({ signal });
      const setup = await this.mapSetup(id, request);
      return { cards: mine.manifest?.cards() ?? [], downloads: folder.display, ...setup };
    },
    // One entry's link, opened only on the owner's click.
    async manifestLink(id, batchIndex, request, automatic) {
      const { signal } = this.job(id, request);
      const mine = state(id);
      if (!mine.manifest) fail("MIRA_CHAT_IMPORT_NOT_SCANNED");
      return mine.manifest.open(batchIndex, desktop(), context.openImportGuide, signal, automatic);
    },
    async manifestChoice(id, batchIndex, name, stream, request) {
      const { job, signal } = this.job(id, request), mine = state(id);
      if (!mine.manifest || mine.checking || mine.transfer) fail("MIRA_CHAT_IMPORT_INPUT");
      mine.checking = true;
      mine.previewId += 1; mine.held = null;
      try { return await mine.manifest.choose({ batchIndex, job, name, stream, signal, resolvePublic: context.resolvePublic }); }
      finally { mine.checking = false; }
    },
    async manifestCheck(id, request, automatic) {
      const { job, signal } = this.job(id, request), mine = state(id);
      if (!mine.manifest) fail("MIRA_CHAT_IMPORT_NOT_SCANNED");
      if (mine.checking || mine.transfer) fail("MIRA_CHAT_IMPORT_BUSY");
      mine.checking = true;
      mine.previewId += 1; mine.held = null;
      try { return await mine.manifest.check({ automatic, job, importDesktop: desktop(), resolvePublic: context.resolvePublic, history: ledger.claudeHistory(), signal }); }
      finally { mine.checking = false; }
    },
    downloads(id, request) { const { signal } = this.job(id, request); return desktop().openFolder({ signal }); },
    async guide(id, target, request, origin) {
      const { signal } = this.job(id, request);
      const guide = registry.guideFor(target);
      if (!guide || (guide.site && state(id).origin && state(id).origin !== origin)) fail("MIRA_CHAT_IMPORT_INPUT");
      return context.openImportGuide(target, { signal, origin });
    },
    // The report; the job's folder goes with it.
    async done(id, counts = {}, page) {
      const mine = state(id);
      if (mine.partial || counts.failed?.length) fail("MIRA_CHAT_IMPORT_STALE");
      const transfer = mine.transfer;
      if (!transfer) fail("MIRA_CHAT_IMPORT_NOT_COMMITTED");
      if (page) {
        counts = await receiptPage(ledger, transfer.ledgerId, "writePages", page, counts, expectedWrites(transfer));
        if (!counts) return { next: page.index + 1 };
      }
      const written = completedWrites(transfer, counts);
      if (mine.pending.size || !written) fail("MIRA_CHAT_IMPORT_STALE");
      const entry = ledger.job(transfer.ledgerId);
      if ([...transfer.originals].some(id => !Object.hasOwn(entry.replaced, id)) || !await undo.intact(entry)) fail("MIRA_CHAT_IMPORT_STALE");
      if (mine.held.backup) await restoreSessions({ dataRoot, parts: context.backupParts, mine, entry, ledger, signal: this.job(id).signal });
      const report = buildReport({ held: mine.held, transfer, entry, counts, refused: mine.refused, restore: mine.restore ?? null });
      if (ledger.isEmpty(transfer.ledgerId)) await ledger.drop(transfer.ledgerId);
      else {
        for (const [sourceId, chat] of Object.entries(entry.chats)) {
          if (chat.state !== "assigned" || chat.projectIds.length || !written.has(chat.conversationId)) continue;
          try { await projects.placeImportedChat(chat.conversationId, [], { app: entry.app, sourceId }); }
          catch (error) { if (error.code !== "MIRA_IMPORT_CHAT_FILED") throw error; }
        }
        const hashes = [...mine.held.inputHashes, ...(mine.manifest?.completedHashes() ?? [])];
        await placement.finish(transfer.ledgerId, hashes, mine.held.versions, transfer);
        await undo.pruneReplaced(transfer.ledgerId);
      }
      report.undo = { available: Boolean(ledger.job(transfer.ledgerId)) };
      mine.disposing = true;
      if (jobs.has(id)) await discard(id);
      return report;
    },
    cancel: (id, rejected) => discard(id, rejected),
    backupContents: () => backup().contents(),
    createBackup: (selection, signal) => backup().create(selection, signal),
    putBackupBrowser: (id, batch, body) => backup().putBrowser(id, batch, body),
    saveBackupJob: (id, options) => backup().save(id, options),
    openBackup: (id) => backup().open(id),
    cancelBackup: (id) => backup().cancel(id),
    // New jobs are refused and admitted ones cancelled while Projects still accepts their writes.
    beginRetire() {
      retiring = true; open = false;
      backups?.cancelAll();
      for (const [id, entry] of [...jobs]) {
        if (typeof id === "string") void discard(id).catch(() => {});
        else entry.controller.abort(new Error("MIRA_CHAT_IMPORT_CANCELLED"));
      }
    },
    // Waits for cancelled jobs to settle and releases their files.
    async quiesce() {
      const results = await Promise.allSettled([...settling]);
      await Promise.all([cleanup.settle(), backups?.settleCleanup()]);
      // discard removes active entries, while the cleanup queue retains any failed removal.
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    },
  };
  return guardJobOperations(api, state, fail);
}
