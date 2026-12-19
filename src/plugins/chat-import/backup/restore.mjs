// Restoring a MIRA backup (O28): the preview's rows from every owner's part,
// and the restore in the order the ids require. projects-rag restores first and
// returns the new project ids, which placement files the backup's chats under;
// the settings parts then set their values aside under the ledger's job, so an
// undo finds what each replaced. No part reads another's files.

import { createPendingStore, inventoryDigest } from "../../../lib/backup-pending.mjs";

const PROJECTS = "projects-rag";
const SETTINGS = new Set(["models", "computer", "chatSettings"]);
const CHOICES = Object.freeze({
  container: { match: ["merge", "duplicate", "skip"], initial: "merge" },
  persona: { match: ["duplicate", "skip"], initial: "skip" },
  setting: { different: ["overwrite", "skip"], initial: "skip" },
});

// What each row offers, and which is selected at first.
function offer(row) {
  if (row.state === "notHere") return { choices: [], initial: null };
  if (row.state === "same") return { choices: [], initial: null };
  if (row.kind === "projects" && row.id === "general") return { choices: ["merge", "skip"], initial: "merge" };
  if (row.kind === "personas" && row.state === "match") return { choices: CHOICES.persona.match, initial: CHOICES.persona.initial };
  if (["projects", "portfolios", "sources"].includes(row.kind) && row.state === "match") return { choices: CHOICES.container.match, initial: CHOICES.container.initial };
  if (SETTINGS.has(row.kind) && row.state === "different") return { choices: CHOICES.setting.different, initial: CHOICES.setting.initial };
  return { choices: ["new"], initial: "new" };
}

// The preview's backup rows, each naming the part that holds it.
export async function previewBackup({ parts, backup, signal }) {
  const rows = [];
  for (const [part, owner] of Object.entries(parts)) {
    signal?.throwIfAborted();
    if (typeof owner.preview !== "function") continue;
    for (const row of await owner.preview(backup.source, signal)) rows.push({ ...row, part, ...offer(row) });
  }
  // The window's own settings, which only the browser can compare with what it holds.
  if (backup.settings) rows.push({ kind: "chatSettings", id: "chatInterface", labelKey: "backup.chatInterface", part: "browser", state: "browser", choices: CHOICES.setting.different, initial: "overwrite" });
  if (backup.preferences) rows.push({ kind: "chatSettings", id: "interface", labelKey: "backup.interface", part: "browser", state: "browser", choices: CHOICES.setting.different, initial: "overwrite" });
  return rows;
}

// The choices that reach one part: `[{ kind, id, action, documents? }]`, only those that restore something.
const forPart = (choices, part) => choices.filter((choice) => choice.part === part && choice.action && choice.action !== "skip");

// A newly restored item can look like an owner's match after interruption.
// Only its exact job origin may put the original New choice back.
export function resumeRows(rows, entry, writer) {
  if (!entry) return;
  const key = row => JSON.stringify([row.part, row.kind, row.id]);
  const picked = new Map(entry.retry.rows.map(row => [key(row), row.action]));
  const kinds = new Map([["projects","project"], ["portfolios","portfolio"], ["sources","library"], ["personas","persona"]]);
  for (const row of rows) {
    const action = picked.get(key(row));
    if (!action || row.state === "notHere") continue;
    if (row.part === PROJECTS && action === "new" && row.state === "match" && kinds.has(row.kind)) {
      const origin = { app:"mira", sourceId:`backup:${kinds.get(row.kind)}:${row.id}`, jobId:entry.id };
      if (writer.findByImportOrigin(row.kind === "sources" ? "libraries" : row.kind, origin))
        Object.assign(row, { state:"new", choices:["new"], initial:"new", applied:false });
    } else if (row.part === PROJECTS && row.kind === "projects" && row.id === "general" &&
        action === "merge" && row.state === "same" && row.children.documents.some(doc =>
          writer.findSourceByOrigin({ app: "mira", sourceId: `backup:source:${doc.id}`, jobId: entry.id }, "projects", "general"))) {
      // General is permanent: only its documents can witness this job.
      Object.assign(row, { state: "match", choices: ["merge", "skip"], initial: "merge", applied: false });
    } else if (row.choices.includes(action)) {
      row.initial = action;
      if (action !== "skip") row.applied = false;
    }
  }
}

export async function checkRestore(parts, backup, choices, signal) {
  for (const [part, owner] of Object.entries(parts)) {
    const selected = forPart(choices, part);
    if (selected.length) await owner.checkRestore?.(backup.source, selected, signal);
  }
}

// Step one: projects-rag's items, before placement, which needs their new ids.
export async function restoreProjects({ parts, backup, choices, jobId, signal }) {
  const owner = parts[PROJECTS];
  if (!owner?.restore) return { projectMap: {}, chats: {}, made: null };
  return owner.restore(backup.source, forPart(choices, PROJECTS), { jobId }, signal);
}

// Bind the undo record to the precise owner inventory, including absent originals.
// replaced() also verifies every saved file against its recorded digest.
async function originals(dataRoot, owner, jobId, effects = []) {
  const rows = await createPendingStore({ dataRoot, owner }).replaced(jobId);
  const paths = new Set(rows.map(row => row.relative));
  if (!rows.length || paths.size !== rows.length || effects.some(row => !paths.has(row.relative)))
    throw Object.assign(new Error("MIRA_CHAT_IMPORT_STALE"), { code: "MIRA_CHAT_IMPORT_STALE" });
  return inventoryDigest(rows);
}

// During the atomic replacement of an already checkpointed index only
// these two inventories can be durable. Finished jobs accept just one.
function bound(entry, part, digest) {
  const saved = entry.restore.originals?.[part];
  return saved && (digest === saved || (entry.finishedAt === null && digest === entry.restore.rebasing?.[part]));
}

export async function originalsIntact(entry, dataRoot, parts) {
  for (const part of Object.keys(entry.restore?.owners ?? {})) {
    if (!parts[part]?.restore || !bound(entry, part, await originals(dataRoot, part, entry.id))) return false;
  }
  return true;
}

// Step three: every other part, under the ledger's job. `chats` maps each
// backup chat's id to what was done with it (new or overwrite), for its Pi session files.
export async function restoreSettings({ dataRoot, parts, backup, choices, chats, jobId, ledger, signal, checkpoint }) {
  const out = { setAside: [], notHere: [], written: [], owners: {}, originals: {} };
  for (const [part, owner] of Object.entries(parts)) {
    signal?.throwIfAborted();
    if (part === PROJECTS || typeof owner.restore !== "function") continue;
    const own = forPart(choices, part);
    const chatChoices = part === "conversation-product" ? Object.entries(chats).map(([id, action]) => ({ kind: "chats", id, action })) : [];
    const previous = ledger?.job(jobId)?.restore;
    if (!own.length && !chatChoices.length && !previous?.rebasing?.[part]) continue;
    // Once a write returns successfully, only its proposed inventory may
    // feed the next write or the final checkpoint (no rollback to the old one).
    let proposed;
    const matches = (entry, digest) => bound(entry, part, digest) && (!proposed || proposed === digest);
    const beforeIndex = previous?.originals?.[part] && ((before, after) => ledger.record(jobId, entry => {
      if (entry.finishedAt !== null || !matches(entry, before))
        throw Object.assign(new Error("MIRA_CHAT_IMPORT_STALE"), { code: "MIRA_CHAT_IMPORT_STALE" });
      entry.restore.originals[part] = before;
      (entry.restore.rebasing ??= {})[part] = after;
      proposed = after;
    }));
    const result = await owner.restore(backup.source, [...own, ...chatChoices], { jobId, gated: true, beforeIndex }, signal);
    out.setAside.push(...result.setAside.map((row) => ({ ...row, part })));
    out.notHere.push(...result.notHere);
    out.written.push(...(result.written ?? []).map((row) => ({ ...row, part })));
    const staged = own.filter(item => result.setAside.some(row => row.id === item.id && row.kind === item.kind));
    if (staged.length) out.owners[part] = staged.map(({ kind, id }) => ({ kind, id }));
    const effects = [...result.setAside, ...(result.written ?? [])];
    if (effects.length || previous?.rebasing?.[part]) {
      out.originals[part] = await originals(dataRoot, part, jobId, effects);
      if (beforeIndex && !matches(ledger.job(jobId), out.originals[part]))
        throw Object.assign(new Error("MIRA_CHAT_IMPORT_STALE"), { code: "MIRA_CHAT_IMPORT_STALE" });
      await checkpoint(out);
      await result.journaled?.();
    }
  }
  return out;
}

// A completed browser write or a verified recovery receipt owns the Pi
// session. No session changes during preview, commit or partial delivery.
export async function restoreSessions({ dataRoot, parts, mine, entry, ledger, signal }) {
  const { transfer, held } = mine;
  if (transfer.copyMode) return;
  const chats = Object.create(null);
  for (const batch of transfer.batches) for (const row of batch.entries) {
    if (!row.copy && row.key === row.conversationId) chats[row.key] = row.action === "overwrite" ? "overwrite" : "new";
  }
  for (const row of transfer.recoverable) if (row.key === row.id) chats[row.key] = row.overwrite ? "overwrite" : "new";
  if (!Object.keys(chats).length) return;
  // A predecessor can also have supplied the exact bytes or already
  // removed a persona. Retire any such obsolete inverse in the same
  // checkpoint as the retry's actual writes, even if none remain.
  const prior = Object.entries(entry.restore?.sessions ?? {}).filter(([, id]) => id && chats[id] === "overwrite");
  // A crash can leave a durable inverse before the first session checkpoint.
  // Only the job's reissued effects may become active on retry or Undo.
  const store = createPendingStore({ dataRoot, owner: "conversation-product" });
  const unrecorded = (await store.replaced(entry.id)).filter(({ relative }) =>
    relative.startsWith("pi/sessions/") && !Object.hasOwn(entry.restore?.sessions ?? {}, relative));
  const checkpoint = async out => {
    const retired = new Set([...prior.map(([relative]) => relative), ...unrecorded.map(row => row.relative)]);
    for (const row of out.setAside) if (row.kind === "chats") retired.delete(row.relative);
    // In-process retries still have the old gated batch. Never leave a
    // forward write armed after retiring its inverse, even if a temporarily
    // missing persona subsequently reappears with its original hash.
    for (const row of out.written) if (row.kind === "chats") retired.delete(row.relative);
    if (retired.size) await store.dropRetired(entry.id, retired, signal);
    await ledger.record(entry.id, job => {
      recordRestore(job, null, out);
      for (const relative of retired) (job.restore.sessions ??= {})[relative] = null;
    });
  };
  const result = await restoreSettings({ dataRoot, parts, backup: held.backup, choices: [], chats, jobId: entry.id, ledger, signal,
    checkpoint });
  if ((prior.length || unrecorded.length) && !result.originals["conversation-product"]) await checkpoint(result);
  if (result.setAside.length) mine.restore.nextStart = true;
}

// The ledger entry of a restore: what projects-rag made or added, which parts
// set settings aside, and whether the browser's own settings were replaced.
export function recordRestore(entry, made, settings, at) {
  const restore = (entry.restore ??= { containers: [], added: [], owners: {}, browser: false });
  for (const row of made?.projects ?? []) entry.projects[`backup:${row.id}`] ??= row.merged ? { id: row.id, merged: true, name: row.name, at } : { id: row.id, merged: false, name: row.name, text: row.text, at };
  for (const row of made?.sources ?? []) if (!entry.sources.some((known) => known.id === row.id)) entry.sources.push({ ...row, key: `backup:${row.id}`, at });
  const remember = item => {
    if (!restore.containers.some(row => row.kind === item.kind && row.id === item.id)) restore.containers.push(item);
  };
  for (const kind of ["portfolios", "libraries"]) for (const row of made?.[kind] ?? []) remember({ kind, id: row.id, expected: { name: row.name, text: row.text, projectIds: row.projectIds } });
  for (const row of made?.personas ?? []) remember({ kind: "personas", id: row.id, expected: { name: row.name, revision: row.revision } });
  for (const row of made?.added ?? []) {
    const prior = restore.added.find(item => item.kind === row.kind && item.id === row.id && item.jobId === row.jobId);
    if (prior) prior.projectIds = [...new Set([...prior.projectIds, ...row.projectIds])];
    else restore.added.push(row);
  }
  if (settings?.originals) Object.assign(restore.originals ??= {}, settings.originals);
  if (restore.rebasing) {
    for (const part of Object.keys(settings?.originals ?? {})) delete restore.rebasing[part];
    if (!Object.keys(restore.rebasing).length) delete restore.rebasing;
  }
  for (const [part, items] of Object.entries(settings?.owners ?? {})) restore.owners[part] = items;
  for (const row of [...(settings?.setAside ?? []), ...(settings?.written ?? [])]) {
    restore.owners[row.part] ??= [];
    if (row.kind === "chats") (restore.sessions ??= {})[row.relative] = row.id;
  }
}
export const restoreIsEmpty = (entry) => !entry.restore || (!entry.restore.containers.length && !entry.restore.added.length && !Object.keys(entry.restore.owners).length && !entry.restore.browser);

const SINGULAR = Object.freeze({ portfolios: "portfolio", libraries: "library", personas: "persona" });

// Undo of a restore (O21, O28), after its chats, sources and projects: each
// container only while it is as the restore made it; projects a merge added
// taken out again; settings still set aside dropped; settings already in
// place set back for the next start, unless changed since (undo.changed).
export async function undoRestore({ entry, jobId, writer, parts, dataRoot, keep, tally, signal }) {
  const restore = entry.restore;
  if (!restore) return;
  for (const row of restore.containers) {
    signal?.throwIfAborted();
    const outcome = await writer.removeContainer(row.kind, row.id, { ...row.expected, createdBy: jobId });
    if (outcome.removed && !outcome.gone) tally[row.kind] = (tally[row.kind] ?? 0) + 1;
    else if (!outcome.removed) await keep({ kind: SINGULAR[row.kind], name: row.expected.name, reason: outcome.reason });
  }
  for (const row of restore.added) {
    const state = await writer.removeProjects(row.kind, row.id, row.projectIds, jobId);
    const current = state[row.kind].find(item => item.id === row.id);
    if (current?.projectIds.some(id => row.projectIds.includes(id)))
      await keep({ kind:SINGULAR[row.kind], name:current.name, reason:"undo.changed" });
  }
  for (const [part, items] of Object.entries(restore.owners)) {
    signal?.throwIfAborted();
    const owner = parts?.[part];
    if (typeof owner?.restore !== "function") continue;
    const store = createPendingStore({ dataRoot, owner: part });
    const back = [];
    const reverted = new Set([...(entry.undoReceipt?.removed ?? []), ...(entry.undoReceipt?.restored ?? [])]);
    for (const row of await store.replaced(jobId)) {
      const chat = restore.sessions?.[row.relative];
      if (chat === null || (chat && !reverted.has(chat))) continue;
      if (await store.dropForward(jobId, row, signal)) continue;
      // A restart can apply a queued reversal before the Undo checkpoint.
      if (await store.hash(row.relative) === row.saved) {
        tally.settings = (tally.settings ?? 0) + 1;
        continue;
      }
      back.push(row);
    }
    if (!back.length) continue;
    const named = new Map(back.map((row) => [`data/${row.relative}`, row]));
    const source = Object.freeze({ names: () => [...named.keys()], has: (name) => named.has(name), buffer: async (name) => named.get(name)?.bytes ?? null, path: () => null });
    const result = await owner.restore(source, items, { jobId, expect: new Map(back.map((row) => [row.relative, row.restored])) }, signal);
    tally.settings = (tally.settings ?? 0) + result.setAside.length;
    for (const row of result.changed) await keep({ kind: "setting", name: row.relative, reason: row.reason ?? "undo.changed" });
  }
}
