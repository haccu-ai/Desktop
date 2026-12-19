import { restoreInterruptedContinuation } from "./interrupted-continuation.mjs";
import { replyUsage } from "./reply-usage.mjs";
import { searchThreadSessions } from "./thread-search.mjs";
import { openSync, closeSync } from "node:fs";
import { mkdir, readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { readCorrelation } from "./correlation.mjs";
import { readTurnProjections } from "./turn-projection.mjs";

const error = (code, status = 409) => Object.assign(new Error(code), { code, status });
// R02 (V2 §2.1): the private marker proving a bindingContext object was
// created for and is attached to exactly one binding. It is non-enumerable,
// lives on the context object itself, and is never exposed through the
// reservation's getter.
const CONTEXT_MARKER = Symbol("mira.conversation.bindingContext");
function isBindingContext(value) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype && !Object.isFrozen(value) &&
    !Object.getOwnPropertySymbols(value).includes(CONTEXT_MARKER) &&
    JSON.stringify(Object.keys(value).sort()) === JSON.stringify(["aggregate", "inventory", "operationAccess", "record"]) &&
    value.record && typeof value.record === "object" &&
    value.aggregate && typeof value.aggregate === "object" &&
    value.inventory && typeof value.inventory === "object" &&
    value.operationAccess && typeof value.operationAccess === "object" &&
    typeof value.operationAccess.begin === "function";
}
const historyError = () => error("MIRA_HISTORY_REALIZATION_INCOMPLETE");
function keyFor(conversationId, personaId) {
  const valid = value => typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= 512;
  if (!valid(conversationId) || !(personaId === null || valid(personaId))) throw historyError();
  return JSON.stringify([conversationId, personaId]);
}
async function joinAll(promises) {
  const results = await Promise.allSettled(promises);
  const failed = results.find(result => result.status === "rejected");
  if (failed) throw failed.reason;
}

// Ephemeral lookup/admission around public Pi sessions, not another session store.
export function createConversationSessions({ dataRoot, cwd, incarnation, assertIncarnation }) {
  if (typeof dataRoot !== "string" || typeof cwd !== "string" || (typeof incarnation !== "string" || incarnation.length === 0 || Buffer.byteLength(incarnation) > 512) || typeof assertIncarnation !== "function") throw new TypeError("MIRA_SESSION_OWNER_INVALID");
  const sessionDir = join(dataRoot, "pi", "sessions"), entries = new Map(), pending = new Set();
  const controller = new AbortController();
  let initialized = false, initializing = false, retiring = false, cleanupDebt = null, reportDebt;
  const debtReported = new Promise(resolve => { reportDebt = resolve; });
  const current = () => { if (retiring) throw error("MIRA_SESSION_RETIRED", 503); assertIncarnation(incarnation); };
  const ready = () => { current(); if (!initialized) throw error("MIRA_SESSION_NOT_READY", 503); };
  function track(promise) {
    pending.add(promise); promise.then(() => pending.delete(promise), () => pending.delete(promise)); return promise;
  }
  const entryFor = (key, manager) => {
    let reportDebt;
    const debtReported = new Promise(resolve => { reportDebt = resolve; });
    return { key, manager, generation: 0, binding: null, bindingContext: null, providerId: null,
      targetIdentity: null, toolInventoryDigest: null, active: null, blocked: false, incomplete: false,
      cleanupDebt: null, debtReported, reportDebt };
  };
  function advance(entry) {
    if (entry.generation === Number.MAX_SAFE_INTEGER) throw error("MIRA_SESSION_GENERATION_EXHAUSTED");
    entry.generation++;
  }
  async function disposeBinding(entry) {
    if (!entry.binding) return;
    const captured = entry.binding;
    captured.retire(); await captured.dispose();
    // R02 (V2 §2.1): a fulfilled disposal clears the binding AND its attached
    // context; a failed one retains both and the blocked/cleanup-debt state.
    if (entry.binding === captured) { entry.binding = null; entry.bindingContext = null; entry.toolInventoryDigest = null; }
  }
  const restoring = new Set(), published = new Map(), knownIds = new Set();
  function publishSessions(ids, publish) {
    ready();
    const chats = new Set(ids);
    if ([...chats].some(id => restoring.has(id)) ||
        [...entries.values()].some(entry => entry.active && chats.has(JSON.parse(entry.key)[0]))) throw error("MIRA_SESSION_BUSY");
    for (const id of chats) restoring.add(id);
    return track(Promise.resolve().then(() => publish({
      occupied: (chat, persona) => entries.has(keyFor(chat, persona)),
      linked: (chat, persona, path) => published.set(keyFor(chat, persona), path),
    })).finally(() => { for (const id of chats) restoring.delete(id); }));
  }
  function discover(path, sessionIds, expected) {
    const manager = SessionManager.open(path, sessionDir, cwd);
    const records = readCorrelation(manager), projections = readTurnProjections(manager);
    const id = manager.getSessionId(); if (sessionIds.has(id)) throw historyError();
    if (!records.length && !projections.length) { sessionIds.add(id); return null; } // Preserve unclaimed vendor history; never infer a browser mapping.
    // C-R9: mapped canonical IDs are the union of single-message correlations and validated
    // completed spans' ownMessageIds; pending/closed state is validated through readTurnProjections,
    // and identity also comes from the validated pending records.
    const closed = projections.filter(record => record.data !== null), pending = projections.filter(record => record.data === null);
    const keys = new Set(records.map(({data}) => keyFor(data.browserConversationId, data.personaId)));
    for (const record of [...pending, ...closed]) keys.add(keyFor(record.pending.conversationId, record.pending.personaId));
    if (keys.size !== 1) throw historyError();
    const key = [...keys][0]; if (expected && expected !== key) throw historyError();
    const entry = entryFor(key, manager), mapped = new Set(records.map(({data}) => data.piEntryId));
    for (const {data} of closed) for (const messageId of data.ownMessageIds) mapped.add(messageId);
    restoreInterruptedContinuation(manager, projections);
    const branch = manager.getBranch(), branchIds = new Set(branch.map(item => item.id));
    const closedPending = new Set(closed.map(({pendingEntryId}) => pendingEntryId));
    // Pi 1.5.0 persists the system prompt as diffed vendor `system` messages in the
    // transcript (replayed via getCurrentSystemMessage). They are prompt infrastructure,
    // not conversation content, so they never carry a browser anchor.
    entry.incomplete = branch.some(item => item.type === "message" && item.message?.role !== "system" && !mapped.has(item.id)) ||
      pending.some(({entryId}) => branchIds.has(entryId) && !closedPending.has(entryId));
    sessionIds.add(id);
    return entry;
  }
  function initialize() {
    current(); if (initialized || initializing) throw error("MIRA_SESSION_INITIALIZATION_DUPLICATE", 503);
    initializing = true;
    const work = Promise.resolve().then(async () => {
      const discovered = new Map(), sessionIds = new Set();
      await mkdir(sessionDir, { recursive: true }); current();
      if (!(await lstat(sessionDir)).isDirectory()) throw historyError(); current();
      // Do not use vendor list(): it intentionally hides unreadable session files.
      const files = (await readdir(sessionDir)).filter(name => name.endsWith(".jsonl")).sort(); current();
      for (const file of files) {
        const path = join(sessionDir, file), stat = await lstat(path); current();
        if (!stat.isFile() || !stat.size) throw historyError();
        const entry = discover(path, sessionIds);
        if (!entry) continue;
        if (discovered.has(entry.key)) throw historyError();
        discovered.set(entry.key, entry);
      }
      current(); for (const [key, entry] of discovered) entries.set(key, entry);
      for (const id of sessionIds) knownIds.add(id);
      initialized = true;
    }).finally(() => { initializing = false; });
    return track(work);
  }
  function reserve({ conversationId, personaId = null, signal, onCleanupDebt }) {
    ready(); signal?.throwIfAborted();
    if (onCleanupDebt !== undefined && typeof onCleanupDebt !== "function") throw new TypeError("MIRA_SESSION_OWNER_INVALID");
    const key = keyFor(conversationId, personaId);
    if (restoring.has(conversationId)) throw error("MIRA_SESSION_BUSY");
    let entry = entries.get(key);
    // Open restored files lazily through exactly the same Pi validation
    // as startup. Do not create a second history on a failed adoption.
    if (!entry && published.has(key)) {
      entry = discover(published.get(key), knownIds, key);
      if (!entry) throw historyError();
      entries.set(key, entry);
      published.delete(key);
    }
    if (!entry) {
      const initial = SessionManager.create(cwd, sessionDir), path = initial.getSessionFile();
      // Pi delays new-file persistence until an assistant exists. Open an
      // exclusively owned empty file through its public loader instead: Pi
      // writes its own header and can persist cancellation-only custom entries.
      closeSync(openSync(path, "wx", 0o600));
      entry = entryFor(key, SessionManager.open(path, sessionDir, cwd)); entries.set(key, entry);
      knownIds.add(entry.manager.getSessionId());
    }
    if (entry.incomplete) throw historyError();
    if (entry.blocked) throw error("MIRA_SESSION_CLEANUP_REQUIRED", 503);
    if (entry.active) throw error("MIRA_SESSION_BUSY");
    const token = {}, local = new AbortController(), tasks = new Set();
    const combined = AbortSignal.any([controller.signal, local.signal, ...(signal ? [signal] : [])]);
    let released = false, releasing, releaseAdmission;
    track(new Promise(resolve => { releaseAdmission = resolve; }));
    entry.active = token; // Linearization before any awaited work.
    const assertSettlement = () => { current(); if (released || entry.active !== token || entry.cleanupDebt || entry.incomplete) throw error("MIRA_SESSION_BUSY"); };
    const assert = () => { current(); combined.throwIfAborted(); if (released || entry.active !== token) throw error("MIRA_SESSION_BUSY"); };
    const own = promise => { tasks.add(promise); track(promise); promise.then(() => tasks.delete(promise), () => tasks.delete(promise)); return promise; };
    async function settled() {
      while (tasks.size) { if (entry.cleanupDebt) throw entry.cleanupDebt; await Promise.race([Promise.allSettled([...tasks]), entry.debtReported]); }
      if (entry.cleanupDebt) throw entry.cleanupDebt;
    }
    function markCleanupDebt(cause) {
      if (released || entry.active !== token) throw error("MIRA_SESSION_BUSY");
      if (entry.cleanupDebt) return;
      const debt = Object.assign(error("MIRA_SESSION_CLEANUP_REQUIRED",503), {cause,cleanupDebt:true});
      entry.cleanupDebt = debt; entry.blocked = true; cleanupDebt ??= debt; entry.reportDebt(); reportDebt(); local.abort(debt);
      try { onCleanupDebt?.(debt); }
      catch (callbackError) { cleanupDebt = new AggregateError([cleanupDebt,callbackError],"MIRA_SESSION_CLEANUP_REQUIRED"); }
    }
    combined.addEventListener("abort", abortBinding, { once: true });
    if (combined.aborted) abortBinding();
    return Object.freeze({
      key, incarnation, signal: combined,
      get manager() { assert(); return entry.manager; },
      get binding() { assert(); return entry.binding; },
      get toolInventoryDigest() { assert(); return entry.toolInventoryDigest; },
      // R02-B.1: the bound target/provider metadata is readable while current;
      // binding reuse decisions compare it before rebuilding.
      get targetIdentity() { assert(); return entry.targetIdentity ?? null; },
      get providerId() { assert(); return entry.providerId ?? null; },
      get sessionGeneration() { assert(); return entry.generation; },
      assertCurrent: assert,
      assertSettlement,
      settlementGeneration() { assertSettlement(); return entry.generation; },
      trackSettlement(promise) { assertSettlement(); if (!promise || typeof promise.then !== "function") throw new TypeError("MIRA_SESSION_TASK_INVALID"); return own(promise); },
      markCleanupDebt,
      track(promise) { assert(); if (!promise || typeof promise.then !== "function") throw new TypeError("MIRA_SESSION_TASK_INVALID"); return own(promise); },
      attachBinding(binding, { providerId = null, targetIdentity, toolInventoryDigest, bindingContext }) {
        assert();
        if (entry.binding || !binding || typeof binding.dispose !== "function" || typeof binding.retire !== "function" ||
          typeof targetIdentity !== "string" || typeof toolInventoryDigest !== "string" || !/^[a-f0-9]{64}$/.test(toolInventoryDigest) ||
          !(providerId === null || typeof providerId === "string") || !isBindingContext(bindingContext)) throw error("MIRA_SESSION_BINDING_INVALID", 503);
        // Stored atomically with the binding: the private mutable context
        // object's marker records this entry as its one owner.
        Object.defineProperty(bindingContext, CONTEXT_MARKER, { value: entry, enumerable: false });
        entry.binding = binding; entry.providerId = providerId; entry.targetIdentity = targetIdentity; entry.toolInventoryDigest = toolInventoryDigest; entry.bindingContext = bindingContext;
      },
      get bindingContext() { assert(); return entry.bindingContext ?? null; },
      // R02 (V2 §2.1): mutates only the already-attached context object's four
      // fields after currentness checks; it never replaces the context object.
      refreshBindingContext({ record, aggregate, inventory, operationAccess }) {
        assert();
        if (!entry.bindingContext || !record || typeof record !== "object" || !aggregate || typeof aggregate !== "object" ||
          !inventory || typeof inventory !== "object" || !operationAccess || typeof operationAccess !== "object") throw error("MIRA_SESSION_BINDING_INVALID", 503);
        entry.bindingContext.record = record; entry.bindingContext.aggregate = aggregate; entry.bindingContext.inventory = inventory; entry.bindingContext.operationAccess = operationAccess;
      },
      updateTarget({ providerId = null, targetIdentity }) {
        assert(); if (typeof targetIdentity !== "string" || !(providerId === null || typeof providerId === "string")) throw error("MIRA_SESSION_BINDING_INVALID", 503);
        entry.providerId = providerId; entry.targetIdentity = targetIdentity;
      },
      async suspendAndAdvance() {
        assert(); if (tasks.size) throw error("MIRA_SESSION_BUSY");
        const work = Promise.resolve().then(async () => {
          if (entry.binding) await entry.binding.suspendForBranchChange();
          assert(); advance(entry); return entry.generation;
        });
        return own(work);
      },
      async disposeForRebind() {
        assert(); if (tasks.size) throw error("MIRA_SESSION_BUSY");
        return own(Promise.resolve().then(async () => {
          entry.blocked = true; await disposeBinding(entry); advance(entry); entry.blocked = false; assert();
        }));
      },
      markIncomplete() {
        if (released || entry.active !== token) throw error("MIRA_SESSION_BUSY");
        entry.incomplete = true; local.abort(); entry.binding?.retire();
      },
      abort() { if (!released && entry.active === token) local.abort(); },
      async quiesce() { await settled(); await entry.binding?.quiesce(); },
      release() {
        if (released) return Promise.resolve();
        if (!releasing) releasing = (async () => {
          await settled(); await entry.binding?.quiesce();
          if (entry.active !== token) throw error("MIRA_SESSION_BUSY");
          combined.removeEventListener("abort", abortBinding);
          released = true; entry.active = null; releaseAdmission();
        })().catch(failure => {
          // No release receipt: keep the admission held, but wake the owner
          // even when aggregate cleanup is already in progress.
          releasing = undefined;
          markCleanupDebt(failure);
          throw failure;
        });
        return releasing;
      },
    });
    function abortBinding() { if (!released && entry.active === token && entry.binding) own(Promise.resolve().then(() => entry.binding.abort())); }
  }
  function invalidateProvider(providerId, reason, signal) {
    ready(); signal?.throwIfAborted();
    const affected = [...entries.values()].filter(entry => entry.providerId === providerId);
    if (affected.some(entry => entry.active)) throw error("MIRA_SESSION_BUSY");
    const token = {};
    for (const entry of affected) { entry.active = token; entry.blocked = true; }
    return track(joinAll(affected.map(async entry => {
      try {
        current(); signal?.throwIfAborted(); advance(entry); await disposeBinding(entry); current(); signal?.throwIfAborted();
        entry.providerId = null; entry.targetIdentity = null; entry.blocked = false;
      } finally { if (entry.active === token) entry.active = null; }
    })));
  }
  return Object.freeze({
    initialize, reserve, invalidateProvider, publishSessions,
    replyUsage(chat, row) { ready(); return replyUsage(entries, chat, row); },
    searchThreads(visibility, args, headers, signal) {
      ready();
      return track(searchThreadSessions(entries, visibility, args, headers, signal,
        abort => SessionManager.listAll(sessionDir, undefined, abort)));
    },
    retire() {
      if (retiring) return; retiring = true; controller.abort();
      for (const entry of entries.values()) entry.binding?.retire();
    },
    async quiesce() {
      while (pending.size) { if (cleanupDebt) throw cleanupDebt; await Promise.race([Promise.allSettled([...pending]), debtReported]); }
      if (cleanupDebt) throw cleanupDebt;
      if (retiring) await joinAll([...entries.values()].map(entry => disposeBinding(entry)));
      if ([...entries.values()].some(entry => entry.active)) throw error("MIRA_SESSION_ADMISSION_UNSETTLED", 503);
    },
  });
}
