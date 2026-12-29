// Undo (O21, O26) and the saved versions of chats an import replaced. The
// browser removes the chats it can prove unchanged and says which; this
// removes what Projects holds, each item only while it is still exactly what
// the import made. Every removal is recorded as it happens, so an undo that
// stops part-way is run again and finishes what is left.
import {portableSettings} from "../../ui/portable-settings.js";
import ui from "../../../config/ui-text.json" with { type: "json" };
import { randomUUID, createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { atomicReplaceFile } from "../../lib/atomic-file.mjs";
import { join } from "node:path";
import { BATCH, pieceInfo, slices } from "./transfer.mjs";
import { receiptPage } from "./ledger.mjs";
import { originalsIntact, undoRestore } from "./backup/restore.mjs";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const sha = (value) => createHash("sha256").update(value).digest("hex");
const filename = id => sha(id).slice(0, 32) + ".json";

async function preserve(path, value, previous) {
  const bytes = Buffer.from(JSON.stringify(value));
  const digest = sha(bytes);
  if (previous?.digest && previous.digest !== digest) fail("MIRA_CHAT_IMPORT_STALE");
  try {
    // A crash can leave the original on disk just before its ledger checkpoint.
    if (!(await readFile(path)).equals(bytes)) fail("MIRA_CHAT_IMPORT_STALE");
  } catch (error) {
    if (error.code !== "ENOENT" || previous) throw error;
    await atomicReplaceFile(path, bytes);
  }
  return digest;
}

function verify(saved, digest) {
  if (saved.digest !== undefined && saved.digest !== digest) fail("MIRA_CHAT_IMPORT_STALE");
}

async function original(path, saved, id) {
  if (saved.file !== filename(id)) fail("MIRA_CHAT_IMPORT_STALE");
  const bytes = await readFile(join(path, saved.file));
  verify(saved, sha(bytes));
  const item = JSON.parse(bytes.toString());
  if (item.conversationId !== id || item.export === undefined) fail("MIRA_CHAT_IMPORT_STALE");
  return item;
}

export function createUndo({ dataRoot, ledger, writer, parts = {}, label }) {
  const replacedRoot = join(dataRoot, "chat-import", "replaced");
  const folder = (id) => join(replacedRoot, id);

  async function intact(entry) {
    try {
      for (const [id, saved] of Object.entries(entry.replaced ?? {})) {
        await original(folder(entry.id), saved, id);
      }
      if (entry.restore?.browser && !await readReplacedSettings(entry.id)) return false;
      return await originalsIntact(entry, dataRoot, parts);
    } catch { return false; }
  }

  // The most recent import that can still be undone, with what it made.
  async function eligible() {
    const entry = ledger.last();
    return entry && (entry.purgeReport || await intact(entry)) ? entry : null;
  }
  async function last() {
    const entry = await eligible();
    if (!entry || (ledger.isEmpty(entry.id) && !entry.undoTally && !entry.undoReceipt)) return null;
    return { jobId: entry.id, app: entry.app, appLabel: entry.restore ? ui.chatImport.file.backup : label(entry.app), at: entry.finishedAt ?? entry.startedAt, mode: entry.mode,
      counts: { chats: Object.keys(entry.chats).length, projects: Object.values(entry.projects).filter((row) => !row.merged).length, portfolios: entry.portfolio ? 1 : 0,
        sources: entry.sources.length, replaced: Object.keys(entry.replaced ?? {}).length,
        // A restore's portfolios, libraries and personas, and whether it replaced settings (O28).
        containers: entry.restore?.containers.length ?? 0, settings: Object.keys(entry.restore?.owners ?? {}).length + (entry.restore?.browser ? 1 : 0) },
      conversationIds: Object.values(entry.chats).map((chat) => chat.conversationId),
      merged: Object.values(entry.projects).filter((row) => row.merged).length };
  }

  async function reserve(jobId) {
    const entry = await eligible();
    if (!entry || entry.id !== jobId) fail("MIRA_CHAT_IMPORT_NOT_LAST");
    if (ledger.conflicts(jobId)) fail("MIRA_CHAT_IMPORT_BUSY");
    if (entry.undoReceipt) {
      const claim = writer.filingClaim();
      if (claim) await writer.settleFiling(jobId, claim.revision, entry.undoReceipt.removed);
      return { jobId, revision: 0, ids: [], replay: true };
    }
    return writer.reserveFiling(entry);
  }

  async function purge(jobId, report) {
    await rm(folder(jobId), { recursive:true, force:true });
    await ledger.forget(jobId);
    return report;
  }

  async function run({ jobId, revision, page, removed = [], kept = [], restored = [], keptReplaced = [], keptSettings = [] }, signal) {
    const entry = await eligible();
    if (!entry || entry.id !== jobId) fail("MIRA_CHAT_IMPORT_NOT_LAST");
    if (entry.purgeReport) return purge(jobId, entry.purgeReport);
    const claim = writer.filingClaim?.();
    if (!claim && !entry.undoTally && !entry.undoReceipt) fail("MIRA_CHAT_IMPORT_STALE");
    if (entry.undoReceipt && !claim) {
      revision = undefined;
      ({ removed, kept, restored, keptReplaced, keptSettings } = entry.undoReceipt);
    }
    if (claim || revision !== undefined) {
      if (!claim || claim.jobId !== jobId || claim.revision !== revision) fail("MIRA_CHAT_IMPORT_STALE");
      if (page) {
        const ids = new Set(claim.ids), saved = new Set(claim.replacements ?? []);
        const values = await receiptPage(ledger, jobId, "undoPages", page, { removed, kept, restored, keptReplaced },
          { removed: ids, kept: ids, restored: saved, keptReplaced: saved });
        if (!values) return { next: page.index + 1 };
        ({ removed, kept, restored, keptReplaced } = values);
      }
      const answered = new Set([...removed, ...kept.map((row) => row.conversationId)]);
      if (removed.length + kept.length !== answered.size || answered.size !== claim.ids.length || claim.ids.some((id) => !answered.has(id))) fail("MIRA_CHAT_IMPORT_STALE");
      const eligible = new Set(claim.replacements ?? []);
      const replies = new Set([...restored, ...keptReplaced.map(row => row.conversationId)]);
      if (replies.size !== restored.length + keptReplaced.length || replies.size !== eligible.size ||
          [...eligible].some(id => !replies.has(id))) fail("MIRA_CHAT_IMPORT_STALE");
      for (const conversationId of Object.keys(entry.replaced ?? {}))
        if (!eligible.has(conversationId)) keptReplaced.push({ conversationId, reason: "undo.filed" });
      const moved = new Set(writer.movedBy?.(jobId).map((item) => item.conversationId) ?? []);
      for (const row of Object.values(entry.chats)) if (!answered.has(row.conversationId) && !moved.has(row.conversationId)) kept.push({ conversationId: row.conversationId, reason: "undo.filed" });
      await ledger.record(jobId, (row) => { delete row.undoPages; row.undoReceipt = { removed, kept, restored, keptReplaced, keptSettings }; });
      await writer.settleFiling(jobId, revision, removed);
    }
    const tally = entry.undoTally ? { ...entry.undoTally } : { chats: 0, sources: 0, projects: 0, portfolios: 0, restored: 0 };
    const keep = (item) => ledger.record(jobId, (row) => { (row.undoKept ??= []).push(item); row.undoTally = tally; });
    const gone = new Set(removed), refused = new Map(kept.map((row) => [row.conversationId, row.reason]));

    // Chats: the browser removed these; undo gives back the importer's own filing of each.
    for (const [sourceId, chat] of Object.entries(entry.chats)) {
      signal?.throwIfAborted();
      const reason = refused.get(chat.conversationId);
      if (gone.has(chat.conversationId)) {
        tally.chats += 1;
      } else if (reason) await keep({ kind: "chat", id: chat.conversationId, name: chat.title || ui.chatImport.report.itemChat, reason });
      await ledger.record(jobId, (row) => { delete row.chats[sourceId]; row.undoTally = tally; });
    }
    tally.restored = restored.length;
    if (!entry.replacementsSettled) for (const row of keptReplaced) {
      const saved = await original(folder(jobId), entry.replaced[row.conversationId], row.conversationId);
      const name = saved.export?.conv?.name || saved.export?.conversation?.name || ui.chatImport.report.itemChat;
      await keep({ kind: "chat", id: row.conversationId, name, reason: row.reason ?? "undo.changed" });
    }

    await ledger.record(jobId, (row) => { row.undoTally = tally; row.replacementsSettled = true; });
    // Sources first, so a project that only held its own sources can then go.
    for (const row of [...entry.sources]) {
      signal?.throwIfAborted();
      const outcome = await writer.removeSource({ ownerKind: row.ownerKind, ownerId: row.ownerId, name: row.name,
        expected: { id: row.id, revision: row.revision, contentHash: row.contentHash } }, signal);
      if (outcome.removed && !outcome.gone) tally.sources += 1;
      else if (!outcome.removed) await keep({ kind: "source", name: row.name, reason: outcome.reason });
      await ledger.record(jobId, (e) => { e.sources = e.sources.filter((candidate) => candidate.id !== row.id); e.undoTally = tally; });
    }
    for (const [key, row] of Object.entries(entry.projects)) {
      signal?.throwIfAborted();
      if (!row.merged) {
        const groups = (entry.restore?.containers ?? []).filter(item => item.expected.projectIds?.includes(row.id));
        if (entry.portfolio) groups.push({kind:"portfolios",id:entry.portfolio});
        const outcome = row.name === undefined ? { removed: false, reason: "undo.cantCheck" } :
          await writer.removeContainer("projects", row.id, { name: row.name, text: row.text ?? "", jobId, groups,
            createdBy: jobId, ...(!entry.restore && entry.mode === "straight" ? { origin: { app: entry.app, sourceId: key } } : {}) });
        if (outcome.removed && !outcome.gone) tally.projects += 1;
        else if (!outcome.removed) await keep({ kind: "project", name: writer.row("projects", row.id)?.name ?? row.name, reason: outcome.reason });
      }
      await ledger.record(jobId, (e) => { delete e.projects[key]; e.undoTally = tally; });
    }
    if (entry.portfolio) {
      const expected = entry.portfolioExpect;
      const outcome = expected ? await writer.removeContainer("portfolios", entry.portfolio, { ...expected, createdBy: jobId }) : { removed: false, reason: "undo.cantCheck" };
      if (outcome.removed && !outcome.gone) tally.portfolios += 1;
      else if (!outcome.removed) await keep({ kind: "portfolio", name: writer.row("portfolios", entry.portfolio)?.name ?? expected?.name, reason: outcome.reason });
      await ledger.record(jobId, (e) => { e.portfolio = null; e.undoTally = tally; });
    }
    // A restore's own items and settings; the browser has already put back its own settings, or kept those changed since.
    // Report replayable restore outcomes once, at the restore checkpoint.
    const restoreKept = [];
    await undoRestore({ entry: ledger.job(jobId), jobId, writer, parts, dataRoot, keep: item => restoreKept.push(item), tally, signal });
    if (entry.restore?.browser) {
      const saved = (await readReplacedSettings(jobId))?.restored;
      const changed = Number(Boolean(saved?.settings)) + Number(Boolean(saved?.preferences));
      for (const name of keptSettings) restoreKept.push({ kind: "setting", name: String(name), reason: "undo.changed" });
      tally.settings = (tally.settings ?? 0) + Math.max(0, changed - keptSettings.length);
    }
    if (entry.restore) await ledger.record(jobId, (e) => {
      e.restore = null;
      e.undoTally = tally;
      e.undoKept = [...(e.undoKept ?? []), ...restoreKept];
    });
    const report = { jobId, app: entry.app, removed: { ...tally }, kept: [...(ledger.job(jobId).undoKept ?? [])] };
    // The browser and owner mutations are complete. A retry must only
    // finish deleting originals, even if a previous purge was partial.
    await ledger.record(jobId, row => { row.purgeReport = report; });
    return purge(jobId, report);
  }

  // The MIRA copy of each chat the owner chose to Overwrite, saved before it is replaced.
  async function saveReplaced(jobId, chats, allowed) {
    if (!ledger.job(jobId)) fail("MIRA_CHAT_IMPORT_UNKNOWN_JOB");
    if (!Array.isArray(chats) || !chats.length) fail("MIRA_CHAT_IMPORT_INPUT");
    await mkdir(folder(jobId), { recursive: true, mode: 0o700 });
    const names = Object.create(null);
    const previous = ledger.job(jobId).replaced;
    const seen = new Set();
    for (const chat of chats) {
      if (!allowed.has(chat?.conversationId) || seen.has(chat.conversationId) || chat.export === undefined) fail("MIRA_CHAT_IMPORT_INPUT");
      seen.add(chat.conversationId);
    }
    await writer.watchReplacements(jobId, [...allowed], ledger.last()?.id);
    for (const { conversationId, export: data } of chats) {
      const file = filename(conversationId), prior = previous[conversationId];
      const digest = await preserve(join(folder(jobId), file), { conversationId, export: data }, prior);
      names[conversationId] = { file, digest, at: prior?.at ?? new Date().toISOString() };
    }
    await ledger.record(jobId, (row) => { Object.assign((row.replaced ??= {}), names); });
    return { saved: Object.keys(names).length };
  }

  // The host must also protect Undo written by older browser modules.
  function windowRecord({before,restored}) {
    const clean = row => row?.settings ? {...row, settings:portableSettings(row.settings)} : row;
    return {before:clean(before), restored:clean(restored)};
  }

  // The window's settings before and as restored, for an undo to put back unless changed since (O28).
  async function saveReplacedSettings(jobId, values) {
    const plainValue = (value) => value === null || (value !== null && typeof value === "object" && !Array.isArray(value));
    if (!ledger.job(jobId)) fail("MIRA_CHAT_IMPORT_UNKNOWN_JOB");
    if (!plainValue(values) || !values || !plainValue(values.before) || !plainValue(values.restored)) fail("MIRA_CHAT_IMPORT_INPUT");
    await mkdir(folder(jobId), { recursive: true, mode: 0o700 });
    const prior = ledger.job(jobId).restore;
    const digest = await preserve(join(folder(jobId), "browser-settings.json"), windowRecord(values),
      prior?.browser ? { digest: prior.browserDigest } : null);
    await ledger.record(jobId, (row) => {
      const restore = row.restore ??= { containers: [], added: [], owners: {} };
      restore.browser = true;
      restore.browserDigest = digest;
    });
    return { saved: true };
  }
  async function readReplacedSettings(jobId) {
    const restore = ledger.job(jobId)?.restore;
    if (!restore?.browser) return null;
    try {
      const bytes = await readFile(join(folder(jobId), "browser-settings.json"));
      verify({ digest: restore.browserDigest }, sha(bytes));
      return windowRecord(JSON.parse(bytes.toString()));
    }
    catch (error) { if (error?.code === "ENOENT") return null; throw error; }
  }

  // The saved versions, in batches, for an undo to put back.
  async function readReplaced(jobId, index, piece) {
    const entry = ledger.job(jobId);
    if (!entry) fail("MIRA_CHAT_IMPORT_UNKNOWN_JOB");
    const ids = new Map(Object.entries(entry.replaced ?? {}).map(([id, saved]) => {
      if (saved.file !== filename(id)) fail("MIRA_CHAT_IMPORT_STALE");
      return [saved.file, id];
    }));
    const claim = writer.filingClaim();
    const permitted = claim?.jobId === jobId ? new Set(claim.replacements ?? []) : null;
    const files = [...ids.keys()].filter(file => !permitted || permitted.has(ids.get(file))).sort();
    const sizes = [];
    for (const file of files) sizes.push((await stat(join(folder(jobId), file))).size);
    const batches = [];
    for (let at = 0; at < files.length; at += 1) {
      const open = batches.at(-1);
      if (open && open.files.length < BATCH.chats && open.bytes + sizes[at] + BATCH.chats + 256 <= BATCH.bytes) { open.files.push(files[at]); open.bytes += sizes[at]; }
      else batches.push({ files: [files[at]], bytes: sizes[at] });
    }
    if (!Number.isInteger(index) || index < 0 || index >= Math.max(batches.length, 1)) return null;
    const chosen = batches[index]?.files ?? [];
    if (batches[index]?.bytes + 256 > BATCH.bytes) {
      const bytes = await readFile(join(folder(jobId), chosen[0]));
      const id = ids.get(chosen[0]);
      const info = pieceInfo(bytes, jobId, id, index);
      verify(entry.replaced[id], info.digest);
      const slicesOfRecord = slices(bytes, 7 * 1024 ** 2);
      const fields = { batches: batches.length, pieces: slicesOfRecord.length };
      if (piece === undefined) return fields;
      if (!slicesOfRecord[piece]) return null;
      const [offset, end] = slicesOfRecord[piece];
      return { ...fields, ...info, offset, piece, text: bytes.toString("utf8", offset, end) };
    }
    if (piece !== undefined) return null;
    const chats = [];
    for (const file of chosen) chats.push(await original(folder(jobId), entry.replaced[ids.get(file)], ids.get(file)));
    return { batches: batches.length, chats };
  }

  // Saved versions are kept only while their import can be undone.
  async function pruneReplaced(keepId) {
    const present = await readdir(replacedRoot).catch(() => []);
    for (const name of present) if (name !== keepId && ledger.job(name)?.finishedAt) await rm(join(replacedRoot, name), { recursive: true, force: true });
  }

  const discardOriginals = id => rm(folder(id), {recursive:true,force:true});
  return Object.freeze({ discardOriginals, intact, last, reserve, run, saveReplaced, readReplaced, saveReplacedSettings, readReplacedSettings, pruneReplaced });
}

// Only the operation capability travels with reserved reads and receipts. The
// filing journal survives a disconnect; the capability never survives restart.
export function undoAccess({ live, enter, leave, track, owner }) {
  let current;
  const release = op => { if (op === current) { current = null; leave(op); } };
  const check = (id, token) => {
    live();
    if (!current || current.id !== id || !token || current.token !== token) fail("MIRA_CHAT_IMPORT_STALE");
    if (current.busy) fail("MIRA_CHAT_IMPORT_BUSY");
    return current;
  };
  const page = ({ claim: { ids, revision, replay } }, batch) => {
    const offset = batch * BATCH.chats;
    if (!Number.isSafeInteger(batch) || batch < 0 || offset >= Math.max(1, ids.length)) fail("MIRA_CHAT_IMPORT_STALE");
    return { ids: ids.slice(offset, offset + BATCH.chats), total: ids.length, revision, replay };
  };
  async function read(id, token, work) {
    const op = check(id, token);
    if (op.claim.replay) fail("MIRA_CHAT_IMPORT_STALE");
    op.busy = true;
    try { return await track(work()); }
    finally { op.busy = false; if (op.cancelled) release(op); }
  }
  return {
    async claimUndo(id, requestId, resume = false) {
      live();
      // A lost start reply is retried with a private, random request ID.
      if (requestId && current?.id === id && requestId === current.requestId && !current.busy) {
        // A new Web Lock holder proves the prior exchange. Fence delayed
        // DELETEs and replay receipts from page zero under the same filing claim.
        if (resume) { current.token = randomUUID(); current.next = 0; }
        return { ...page(current, 0), token: current.token };
      }
      const op = { id, requestId, token: randomUUID(), busy: true, next: 0 };
      enter(op);
      current = op;
      try {
        op.claim = await track(owner().reserve(id));
        live();
        op.busy = false;
        return { ...page(op, 0), token: op.token };
      } catch (error) { release(op); throw error; }
    },
    undoPage: (id, batch, token) => page(check(id, token), batch),
    replaced: (id, index, piece, token) => read(id, token, () => owner().readReplaced(id, index, piece)),
    replacedSettings: (id, token) => read(id, token, () => owner().readReplacedSettings(id)),
    cancelUndo(id, token) {
      live();
      if (!current || current.id !== id || !token || current.token !== token) fail("MIRA_CHAT_IMPORT_STALE");
      if (current.busy) current.cancelled = true;
      else release(current);
      return { cancelled: true };
    },
    async undo(id, body, token) {
      const op = check(id, token);
      if (body.revision !== op.claim.revision || (body.page?.index ?? 0) !== op.next) fail("MIRA_CHAT_IMPORT_STALE");
      op.busy = true;
      try {
        const result = await track(owner().run({ ...body, jobId: id }));
        if (result.next) op.next = result.next;
        else release(op);
        return result;
      } catch (error) {
        if (error.code !== "MIRA_CHAT_IMPORT_STALE" && error.code !== "MIRA_CHAT_IMPORT_INPUT") release(op);
        throw error;
      } finally { op.busy = false; if (op.cancelled) release(op); }
    },
  };
}
