// The import ledger, <dataRoot>/chat-import/ledger.json: what each import
// created, merged into or placed, grouped by jobId, so that a rerun can finish
// an interrupted import and an undo can remove only what an import made.
// Recovery never trusts the ledger alone: items are adopted by the import
// identity stored with them in Projects, so a crash between a write and its
// ledger entry loses nothing.
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile, syncDirectory } from "../../lib/atomic-file.mjs";
import { restoreIsEmpty } from "./backup/restore.mjs";

const VERSION = 1;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
export const ledgerPath = (dataRoot) => join(dataRoot, "chat-import", "ledger.json");
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function validate(state) {
  if (!plain(state) || state.version !== VERSION || !plain(state.jobs) || !Array.isArray(state.order) || !plain(state.merges)) fail("MIRA_CHAT_IMPORT_LEDGER_INVALID");
  for (const id of state.order) if (!plain(state.jobs[id])) fail("MIRA_CHAT_IMPORT_LEDGER_INVALID");
  const hashes = Object.hasOwn(state, "claudeInputHashes") ? state.claudeInputHashes : [];
  if (!Array.isArray(hashes) || hashes.some((hash) => typeof hash !== "string" || !/^[a-f0-9]{64}$/u.test(hash))
    || new Set(hashes).size !== hashes.length) fail("MIRA_CHAT_IMPORT_LEDGER_INVALID");
  state.claudeInputHashes = hashes;
  // Only pre-horizon ledgers infer an offer. A consumed offer stays null across restarts.
  if (!Object.hasOwn(state, "undoId")) state.undoId = state.order.findLast((id) => state.jobs[id].finishedAt) ?? null;
  if (state.undoId !== null && (typeof state.undoId !== "string" || !state.order.includes(state.undoId)
    || !state.jobs[state.undoId].finishedAt)) fail("MIRA_CHAT_IMPORT_LEDGER_INVALID");
  return state;
}

// The owner job and phase identify the journal. Page zero restarts a lost exchange.
// A partial receipt can never publish or release the catalogue claim.
export async function receiptPage(ledger, id, phase, page, fields, allowed) {
  const previous = page.index ? ledger.job(id)?.[phase] : null;
  if (page.index !== (previous?.next ?? 0)) fail("MIRA_CHAT_IMPORT_STALE");
  const values = {}, seen = new Set();
  let count = 0;
  for (const [key, eligible] of Object.entries(allowed)) {
    const added = fields[key] ?? [];
    count += added.length;
    values[key] = [...(previous?.values[key] ?? []), ...added];
    for (const row of values[key]) {
      const chat = typeof row === "string" ? row : row.conversationId;
      if (!eligible.has(chat) || seen.has(chat)) fail("MIRA_CHAT_IMPORT_STALE");
      seen.add(chat);
    }
  }
  if (!count || count > 50) fail("MIRA_CHAT_IMPORT_INPUT");
  if (!page.final) await ledger.record(id, entry => { entry[phase] = { next: page.index + 1, values }; });
  return page.final ? values : null;
}

// Startup runs before the coordinator opens. Read one durable snapshot per
// check, without starting a writer or exposing ledger rows to backup parts.
export function createImportRecovery(dataRoot) {
  return async function readImportRecovery() {
    let jobs;
    try { jobs = validate(JSON.parse(await readFile(ledgerPath(dataRoot), "utf8"))).jobs; }
    catch (error) {
      if (error.code !== "ENOENT") fail("MIRA_CHAT_IMPORT_LEDGER_INVALID");
      jobs = {};
    }
    return Object.freeze({
      published: id => Object.hasOwn(jobs, id) && Boolean(jobs[id]?.finishedAt),
      canRebase: id => Object.hasOwn(jobs, id) && plain(jobs[id]) && jobs[id].finishedAt === null,
    });
  };
}

export async function openLedger({ dataRoot, fsOps, now = () => new Date().toISOString() }) {
  const path = ledgerPath(dataRoot);
  await mkdir(join(dataRoot, "chat-import"), { recursive: true, mode: 0o700 });
  let state;
  try { state = validate(JSON.parse(await readFile(path, "utf8"))); }
  catch (error) {
    if (error?.code !== "ENOENT") fail("MIRA_CHAT_IMPORT_LEDGER_INVALID");
    state = validate({ version: VERSION, jobs: {}, order: [], merges: {} });
  }
  // Serialize the change itself, not just the final file replacement. Readers
  // continue to see the prior committed snapshot until publication is proven.
  let chain = Promise.resolve();
  function update(change) {
    const work = chain.then(async () => {
      if (!state) fail("MIRA_CHAT_IMPORT_LEDGER_INVALID");
      const draft = structuredClone(state);
      const result = change(draft);
      const bytes = JSON.stringify(validate(draft)) + "\n";
      try { await atomicReplaceFile(path, bytes, { fsOps }); }
      catch (error) {
        if (error.atomicFileEffects?.renamed) {
          try {
            await syncDirectory(join(dataRoot,"chat-import"));
            if (await readFile(path,"utf8") !== bytes) fail("MIRA_CHAT_IMPORT_LEDGER_INVALID");
            state = JSON.parse(bytes);
          } catch (cause) {
            // An uncertain replacement requires reopening the durable ledger.
            state = null;
            throw new AggregateError([error,cause],"MIRA_CHAT_IMPORT_LEDGER_INVALID");
          }
        }
        throw error;
      }
      state = JSON.parse(bytes);
      return result;
    });
    chain = work.catch(() => {});
    return work;
  }
  const mergeKey = (app, sourceId) => `${app}\u0000${sourceId}`;
  const job = (id) => state.jobs[id] ?? null;
  function record(id, change) {
    return update(draft => {
      const entry = draft.jobs[id];
      if (!entry) fail("MIRA_CHAT_IMPORT_LEDGER_UNKNOWN_JOB");
      change(entry, draft);
      return entry;
    });
  }

  return Object.freeze({
    job,
    last: () => state.undoId === null ? null : job(state.undoId),
    // An unfinished copy for the same source and choice, to be completed with its own identities.
    unfinished(app, fingerprint, mode) {
      const id = [...state.order].reverse().find((candidate) => { const entry = state.jobs[candidate];
        return entry.app === app && entry.fingerprint === fingerprint && entry.mode === mode && !entry.finishedAt; });
      return id ? state.jobs[id] : null;
    },
    pendingChats(app) {
      const pending = state.order.map(id => state.jobs[id]).find(entry => entry.app === app && !entry.finishedAt);
      return pending?.chats ?? {};
    },
    conflicts: (id) => state.order.some((other) => id !== other && !state.jobs[other].finishedAt),
    retryFor(key) {
      return state.order.map(job).find(entry => !entry.finishedAt && entry.retry?.key === key);
    },
    begin: ({ id, app, fingerprint, mode, retry }) => update(state => {
      if (state.jobs[id] && (state.jobs[id].finishedAt || state.jobs[id].fingerprint !== fingerprint)) fail("MIRA_CHAT_IMPORT_STALE");
      if (!state.jobs[id]) {
        state.jobs[id] = { id, app, fingerprint, mode, startedAt: now(), finishedAt: null, portfolio: null, appChats: null, projects: {}, sources: [], chats: {}, replaced: {} };
        if (retry) state.jobs[id].retry = retry;
        state.order.push(id);
      }
      return state.jobs[id];
    }),
    // Publish a job change only after the durable write.
    record,
    // True when any job already holds the item, so a crash-adopted item is recorded once.
    knows(kind, id) {
      return Object.values(state.jobs).some((entry) => kind === "projects" ? Object.values(entry.projects).some((row) => row.id === id) :
        kind === "portfolios" ? entry.portfolio === id : entry.sources.some((row) => row.id === id));
    },
    merged: (app, sourceId) => state.merges[mergeKey(app, sourceId)] ?? null,
    // True when an import of this app placed the chat provisionally, waiting for a map (O18).
    provisional(app, sourceId, conversationId) {
      for (let index = state.order.length - 1; index >= 0; index--) {
        const entry = job(state.order[index]), chat = entry.chats[sourceId];
        if (entry.app === app && entry.finishedAt && chat?.conversationId === conversationId) return chat.awaitingMap === true;
      }
      return false;
    },
    setMerged: (app, sourceId, projectId) => update(state => { state.merges[mergeKey(app, sourceId)] = projectId; }),
    claudeHistory: () => new Set(state.claudeInputHashes),
    // Only completed, non-copy writes establish which snapshot occupies
    // a stable chat identity. Undo removes the job and its bindings together.
    versions(app) {
      const result=new Map();
      for(const id of state.order) {
        const entry=state.jobs[id];
        if(entry.app!==app||!entry.finishedAt||entry.mode!=="straight") continue;
        for(const [key,value] of Object.entries(entry.versions??{})) result.set(key,value);
      }
      return result;
    },
    finish: (id, hashes = [], versions, transfer) => record(id, (entry, state) => {
      if (entry.finishedAt) return;
      if (entry.app === "claude" && hashes.length) {
        const next = [...new Set([...state.claudeInputHashes, ...hashes])];
        validate({ ...state, claudeInputHashes: next });
        state.claudeInputHashes = next;
      }
      if(versions?.size&&!transfer.copyMode) {
        const bind=key=>{
          const value=versions.get(key);
          if(value) (entry.versions??={})[key]=value;
        };
        for(const batch of transfer.batches) for(const row of batch.entries) if(!row.copy) bind(row.key);
        for(const row of transfer.recoverable) bind(row.key);
      }
      delete entry.retry;
      delete entry.writePages;
      entry.finishedAt = now();
      state.undoId = id;
    }),
    // True when the job made, merged or wrote nothing, so it is not offered for undo.
    isEmpty(id, rejectedBeforeWrite = false) {
      const entry = state.jobs[id];
      return !entry || (!entry.portfolio && !entry.sources.length && !Object.values(entry.projects).some((row) => !row.merged) && !Object.keys(entry.chats).length && (rejectedBeforeWrite || !Object.keys(entry.replaced).length) && restoreIsEmpty(entry));
    },
    // A job that did nothing is dropped without touching the merges earlier jobs recorded.
    drop: (id) => update(state => {
      if (state.undoId === id) fail("MIRA_CHAT_IMPORT_NOT_LAST");
      delete state.jobs[id];
      state.order = state.order.filter((candidate) => candidate !== id);
    }),
    // Undo forgets what it removed, so importing the same export again brings it back.
    forget: (id) => update(state => {
      if (state.undoId !== id) fail("MIRA_CHAT_IMPORT_NOT_LAST");
      state.undoId = null;
      const entry = state.jobs[id];
      for (const [sourceId, row] of Object.entries(entry?.projects ?? {})) if (row.merged) delete state.merges[mergeKey(entry.app, sourceId)];
      delete state.jobs[id];
      state.order = state.order.filter((candidate) => candidate !== id);
    }),
    flush: () => chain,
  });
}
