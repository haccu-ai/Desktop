// C-R6 — bounded serialized-byte presentation continuity. conversation-product
// remains the sole semantic run/cancellation owner; this owner retains only the
// composed SSE bytes for stock resume/lookup/replay. No persistence, transcript
// interpretation, vendor fork, native replay upload or tool replay.
// R31: fail-closed 64-slot admission. A new distinct stream is admitted only
// while fewer than 64 records exist and no physically unsettled reader latches
// the transport; at capacity the owner refuses with MIRA_STREAM_CAPACITY (the
// existing HTTP 429 path) and never evicts a completed record under pressure.
// The 30-second terminal retention, same-key replacement, ordinary reconnect,
// terminal replay and explicit cancel are unchanged settlement events.
// J4A-R31-P1-001: every per-reader, per-close-stage physical failure is
// preserved — the grouped debt returned by detachAll/forget and the quiesce
// rejection expose ALL distinct close errors (the primary end/destroy AND
// the one bounded destroy fallback), never only the first; the forced
// destroy-mode close is bounded to exactly one destroy() attempt.
import { randomUUID } from "node:crypto";

const RETAINED_BYTES = 37748736; // 32MiB maximum SSE event + 4MiB trailing slack
const MAX_RECORDS = 64, MAX_READERS = 64, SLICE_BYTES = 65536;
const DETACHED_LIVE_MS = 120000, TERMINAL_RETENTION_MS = 30000, DRAIN_DEADLINE_MS = 15000;
const RECORD = Symbol("stream-continuity-record");
const fail = (code, status) => Object.assign(new Error(code), { code, status });

export function createStreamContinuity({ now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const records = new Map(); // exact original x-conversation-id -> record
  const pending = new Set(); // cancellation settlements, independent of the map
  let retired = false, readerSeq = 0;
  // J4A-R31-P1-001: every physical settlement error is retained — primary
  // AND every secondary close-stage failure (not just the first). The
  // ledger feeds both the grouped forget/detachAll debt and the quiesce
  // rejection, so no secondary EIO is ever silently lost.
  const debts = [];
  // Grouped debt: a single failure is returned by identity (the owner law
  // and tests assert the exact error object); multiple failures return one
  // AggregateError exposing every distinct close-stage error — its message
  // concatenates each error message so string evidence sees them all.
  const groupErrors = (errors) => {
    if (errors.length === 1) return errors[0];
    return new AggregateError(errors, `stream-continuity physical close debt: ${errors.map((error) => error?.message ?? String(error)).join(" | ")}`);
  };
  // R31: one sticky transport latch. Set only when a reader response is still
  // physically open after both the owner end() and the one destroy() fallback
  // failed; it fail-closes every later start and new attach (both 429) even
  // after the old record is removed. It is never cleared in-process.
  let stickyUnsettled = false;

  const readerTotal = () => { let total = 0; for (const record of records.values()) total += record.readers.size; return total; };
  const wake = (record) => { for (const entry of [...record.waiters]) { record.waiters.delete(entry); entry.resolve(); } };
  const retainDebt = (error) => { if (error) debts.push(error); };
  const trackCancel = (promise) => {
    const entry = Promise.resolve(promise);
    pending.add(entry);
    entry.then(() => {}, (error) => { retainDebt(error); }).finally(() => { pending.delete(entry); });
    return entry;
  };
  const armDetached = (record) => {
    if (record.phase !== "live" || record.detachedTimer) return;
    record.detachedTimer = setTimer(() => { record.detachedTimer = null; if (record.phase === "live") void cancel(handleFor(record), "detached-live-expired"); }, DETACHED_LIVE_MS); // R04-P: cancel by the owner handle
  };
  const disarmDetached = (record) => { if (record.detachedTimer) { clearTimer(record.detachedTimer); record.detachedTimer = null; } };
  const clearTimers = (record) => { disarmDetached(record); if (record.terminalTimer) { clearTimer(record.terminalTimer); record.terminalTimer = null; } };
  const handleFor = (record) => Object.freeze({ key: record.key, segmentId: record.segmentId,
    browserConversationId: record.browserConversationId, coordinatorId: record.coordinatorId,
    turnToken: record.turnToken, [RECORD]: record });

  const start = ({ key, browserConversationId, coordinatorId, turnToken, onCancel, replayFromEmptyRow = false }) => {
    if (retired) throw fail("MIRA_STREAM_RETIRED", 503);
    if (typeof key !== "string" || !key || typeof browserConversationId !== "string" || !browserConversationId
      || typeof coordinatorId !== "string" || !coordinatorId || typeof turnToken !== "string" || !turnToken
      || typeof onCancel !== "function") throw fail("MIRA_STREAM_START_INVALID", 400);
    // R31: the sticky physically-unsettled reader refuses every later start
    // before any record is touched (429, not 500/503).
    if (stickyUnsettled) throw fail("MIRA_STREAM_CAPACITY", 429);
    const existing = records.get(key);
    if (existing && existing.phase === "live") throw fail("MIRA_STREAM_CONFLICT", 409);
    if (existing) { detachAll(existing); clearTimers(existing); records.delete(key); } // safe same-key terminal replacement
    // R31: bounded admission. No pressure eviction of retained terminals — at
    // 64 records the 65th distinct stream is refused; the natural 30-second
    // expiry timer (finish -> forget) is what frees the slot later.
    if (stickyUnsettled || records.size >= MAX_RECORDS) throw fail("MIRA_STREAM_CAPACITY", 429);
    const record = { key, segmentId: randomUUID(), browserConversationId, coordinatorId, turnToken, replayFromEmptyRow,
      startedAt: now(), completedAt: null, totalBytes: 0, baseOffset: 0,
      chunks: [], chunkBytes: 0, readers: new Map(), waiters: new Set(),
      phase: "live", detachedTimer: null, terminalTimer: null, onCancel };
    records.set(key, record);
    armDetached(record);
    return handleFor(record);
  };

  const describe = (key) => {
    const record = records.get(key);
    if (!record) return null;
    return Object.freeze({ ...handleFor(record), phase: record.phase, totalBytes: record.totalBytes,
      baseOffset: record.baseOffset, startedAt: record.startedAt, completedAt: record.completedAt });
  };
  const current = (handle) => {
    const record = handle?.[RECORD];
    return record && records.get(record.key) === record ? record : null;
  };

  // R02-M physical reader finalization. A reader's response is closed exactly
  // once by the owner; peer close (the "close" event) is bookkeeping only.
  // R31: the owner now reports the physical outcome instead of swallowing it.
  // J4A-R31-P1-001: EVERY close-stage throw is retained and reported — the
  // primary end()/destroy() AND the one bounded destroy() fallback (end
  // mode) — and the forced destroy-mode close is bounded to exactly ONE
  // destroy() attempt (a throwing or no-op close that leaves the response
  // open is reported and latched, never retried). A response still neither
  // writableEnded nor destroyed after the bounded attempts latches the
  // sticky unsettled state and reports MIRA_STREAM_READER_UNSETTLED or the
  // exact grouped errors. A recoverable failure (a close attempt settled it)
  // retains the exact debt without latching. Closing a reader never aborts
  // the semantic operation.
  const settleReader = (record, readerId, mode) => {
    const reader = record.readers.get(readerId);
    if (!reader) return null;
    removeReader(record, readerId);
    if (reader.settled) return null;
    reader.settled = true;
    const res = reader.res;
    if (!res || res.writableEnded || res.destroyed) return null;
    const errors = [];
    if (mode === "destroy") {
      // Exactly ONE bounded destroy() attempt in the forced-close path.
      try { res.destroy(); } catch (error) { errors.push(error); }
    } else {
      try { res.end(); } catch (error) { errors.push(error); }
      if (!res.writableEnded && !res.destroyed) {
        // One bounded destroy() fallback when end left the response open;
        // its throw is retained, not swallowed.
        try { res.destroy(); } catch (error) { errors.push(error); }
      }
    }
    for (const error of errors) retainDebt(error);
    if (res.writableEnded || res.destroyed) return groupErrors(errors); // recoverable forced close
    stickyUnsettled = true; // still physically open after the bounded attempts
    if (errors.length === 0) { const error = fail("MIRA_STREAM_READER_UNSETTLED", 500); retainDebt(error); return error; }
    return groupErrors(errors);
  };
  const removeReader = (record, readerId) => {
    const reader = record.readers.get(readerId);
    if (!reader) return;
    record.readers.delete(readerId);
    if (reader.drainTimer) { clearTimer(reader.drainTimer); reader.drainTimer = null; }
    reader.stopped = true;
    reader.res?.removeListener("close", reader.onClose);
    if (reader.onDrain) {
      const onDrain = reader.onDrain;
      reader.res?.removeListener("drain", onDrain);
      onDrain(); // unblock a pending backpressure wait so the loop rechecks state
    }
    // A forget() has already fenced the record, so the exceptional terminal
    // path cannot re-arm the 120s detached-live timer on its last reader.
    if (record.phase === "live" && record.readers.size === 0) armDetached(record);
    wake(record);
  };
  const detach = (handle, readerId) => {
    const record = handle?.[RECORD];
    if (!record || !record.readers.get(readerId)) return;
    removeReader(record, readerId); // peer close: bookkeeping only
  };
  // J4A-R31-P1-001: every reader is finalized independently; ALL collected
  // close-stage errors (flattened to the distinct raw errors) are returned
  // as one grouped debt — no secondary failure is ever lost.
  const detachAll = (record) => {
    const errors = [];
    for (const [readerId] of [...record.readers]) {
      const error = settleReader(record, readerId, "end");
      if (error) { if (error instanceof AggregateError) errors.push(...error.errors); else errors.push(error); }
    }
    return errors.length === 0 ? null : groupErrors(errors);
  };

  // Copies supplied bytes, advances totalBytes by the exact length, keeps only
  // the 36MiB retained suffix (whole chunks dropped, oldest remaining sliced).
  const append = (handle, bytes) => {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("MIRA_STREAM_APPEND_BYTES");
    const record = current(handle);
    if (!record || record.phase !== "live") return false;
    if (!Number.isSafeInteger(record.totalBytes + bytes.length)) {
      record.phase = "fenced";
      clearTimers(record);
      records.delete(record.key);
      detachAll(record);
      trackCancel(record.onCancel(fail("MIRA_STREAM_OFFSET_OVERFLOW", 409)));
      return false;
    }
    const copy = new Uint8Array(bytes);
    record.chunks.push(copy);
    record.chunkBytes += copy.length;
    record.totalBytes += copy.length;
    while (record.chunkBytes > RETAINED_BYTES) {
      const oldest = record.chunks[0];
      const drop = record.chunkBytes - RETAINED_BYTES;
      if (drop < oldest.length) {
        record.chunks[0] = oldest.subarray(drop);
        record.baseOffset += drop;
        record.chunkBytes = RETAINED_BYTES;
        break;
      }
      record.chunks.shift();
      record.baseOffset += oldest.length;
      record.chunkBytes -= oldest.length;
    }
    for (const [readerId, reader] of [...record.readers]) {
      if (reader.next < record.baseOffset) settleReader(record, readerId, "destroy"); // headers already sent; the lagging response is destroyed, not leaked
    }
    wake(record);
    return true;
  };

  const finish = (handle) => {
    const record = current(handle);
    if (!record || record.phase !== "live") return false;
    record.phase = "terminal";
    record.completedAt = now();
    disarmDetached(record);
    record.terminalTimer = setTimer(() => { record.terminalTimer = null; forget(handle); }, TERMINAL_RETENTION_MS);
    wake(record);
    return true;
  };

  const sliceAt = (record, offset) => {
    if (offset < record.baseOffset || offset >= record.totalBytes) return null;
    let start = record.baseOffset;
    for (const chunk of record.chunks) {
      const end = start + chunk.length;
      if (offset >= start && offset < end) return chunk.subarray(offset - start, offset - start + Math.min(SLICE_BYTES, end - offset));
      start = end;
    }
    return null;
  };

  // attach validates the still-current handle, offset and reader capacity
  // before writing headers; it owns the successful response's drain.
  const attach = ({ handle, from, req, res }) => {
    if (retired) return { status: 503, code: "MIRA_STREAM_RETIRED" };
    // R31: while the sticky latch is set no NEW reader is admitted anywhere,
    // before headers or reader allocation (existing admitted readers continue).
    if (stickyUnsettled) return { status: 429, code: "MIRA_STREAM_READERS_FULL" };
    const record = current(handle);
    if (!record) return { status: 404, code: "MIRA_STREAM_UNKNOWN" };
    if (record.phase === "fenced") return { status: 409, code: "MIRA_STREAM_CONFLICT" };
    const offset = from === undefined ? 0 : from;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > record.totalBytes) return { status: 400, code: "MIRA_STREAM_OFFSET_INVALID" };
    if (offset < record.baseOffset) return { status: 400, code: "MIRA_STREAM_OFFSET_LOST" };
    if (readerTotal() >= MAX_READERS) return { status: 429, code: "MIRA_STREAM_READERS_FULL" };
    const readerId = ++readerSeq;
    const reader = { next: offset, res, stopped: false, settled: false, drainTimer: null, onClose: null, onDrain: null };
    record.readers.set(readerId, reader);
    disarmDetached(record); // first successful attachment cancels the deadline
    reader.onClose = () => detach(handle, readerId);
    res.once("close", reader.onClose);
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      "x-turn-token": record.turnToken,
      "x-mira-coordinator-id": record.coordinatorId,
      "x-mira-stream-id": record.segmentId,
      ...(offset === 0 && record.replayFromEmptyRow ? { "x-mira-full-row-replay": "1" } : {}),
    });
    // Resume headers must arrive even while no new model bytes exist.
    res.flushHeaders?.();
    void (async () => {
      for (;;) {
        if (reader.stopped) return;
        const slice = sliceAt(record, reader.next);
        if (slice) {
          const ok = res.write(slice);
          reader.next += slice.length;
          if (!ok && !reader.stopped) {
            let deadline = false;
            await new Promise((resolve) => {
              reader.onDrain = resolve;
              res.once("drain", reader.onDrain);
              reader.drainTimer = setTimer(() => { deadline = true; resolve(); }, DRAIN_DEADLINE_MS);
            });
            if (reader.drainTimer) { clearTimer(reader.drainTimer); reader.drainTimer = null; }
            if (deadline) { settleReader(record, readerId, "destroy"); return; } // 15s: destroy that reader only
            if (reader.stopped || res.writableEnded) return;
          }
          continue;
        }
        if (record.baseOffset > reader.next) { settleReader(record, readerId, "destroy"); return; }
        // R31: the normal terminal/fenced pump finalizes through the same
        // owner settlement path, so a failing physical close is reported and
        // latched like any other, never a bare swallowed res.end().
        if ((record.phase === "terminal" && reader.next >= record.totalBytes) || record.phase === "fenced") { settleReader(record, readerId, "end"); return; }
        await new Promise((resolve) => { if (reader.stopped) { resolve(); return; } record.waiters.add({ resolve }); });
        if (reader.stopped) return;
      }
    })().catch(() => settleReader(record, readerId, "destroy"));
    return { status: 200, readerId };
  };

  // Fences and forgets that exact record synchronously, then awaits onCancel
  // once if live; terminal cancellation only forgets.
  const cancel = (handle, reason) => {
    const record = handle?.[RECORD];
    if (!record) return Promise.resolve();
    const live = record.phase === "live" && records.get(record.key) === record;
    clearTimers(record);
    // Fence before finalizing the readers: the teardown must observe the
    // fenced state, and a terminal record is only forgotten (no onCancel).
    if (record.phase !== "terminal") record.phase = "fenced";
    detachAll(record);
    if (records.get(record.key) === record) records.delete(record.key);
    wake(record);
    return live ? trackCancel(record.onCancel(reason ?? "stream-cancelled")) : Promise.resolve();
  };

  // R31 synchronous exceptional-terminal forget: stale handles are a no-op
  // (null); a current record is fenced first (so the last-reader removal
  // cannot re-arm the 120s detached-live timer), its owned timers are
  // cleared before AND after the physical reader settlement, the same
  // current record is removed and its waiters woken; the aggregated reader
  // close debt (or null) is returned synchronously. No onCancel — the
  // semantic owner decides cancellation separately.
  const forget = (handle) => {
    const record = handle?.[RECORD];
    if (!record || records.get(record.key) !== record) return null;
    if (record.phase === "live") record.phase = "fenced";
    clearTimers(record);
    const debt = detachAll(record);
    clearTimers(record);
    records.delete(record.key);
    wake(record);
    return debt;
  };

  const lookup = (requestedIds) => {
    const matches = new Map();
    for (const id of requestedIds) {
      if (typeof id !== "string" || !id) continue;
      for (const [key, record] of records) {
        if ((key === id || key.startsWith(`${id}::`)) && !matches.has(key)) matches.set(key, record);
      }
    }
    return Object.freeze([...matches.values()]
      .sort((a, b) => a.startedAt - b.startedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((record) => Object.freeze({
        conversation_id: record.key,
        is_done: record.phase === "terminal",
        total_bytes: record.totalBytes,
        started_at: Math.floor(record.startedAt / 1000),
        completed_at: record.completedAt === null ? 0 : Math.floor(record.completedAt / 1000),
      })));
  };

  const beginRetire = () => {
    retired = true;
    const liveByCoordinator = new Map();
    for (const record of [...records.values()]) {
      const wasLive = record.phase === "live";
      clearTimers(record);
      if (wasLive) record.phase = "fenced"; // fence before finalizing the readers
      detachAll(record);
      if (wasLive && !liveByCoordinator.has(record.coordinatorId)) liveByCoordinator.set(record.coordinatorId, record);
      records.delete(record.key);
      wake(record);
    }
    for (const record of liveByCoordinator.values()) trackCancel(record.onCancel("retired"));
  };

  // R31: quiesce fences and disarms every record synchronously BEFORE
  // awaiting any held cancellation settlement, so no record timer can re-arm
  // or fire mid-drain; the drain then joins the cancellations and the
  // retained firstDebt (if any) rejects the owner.
  const quiesce = async () => {
    for (const record of [...records.values()]) {
      clearTimers(record);
      if (record.phase === "live") record.phase = "fenced";
      detachAll(record);
      records.delete(record.key);
      wake(record);
    }
    for (;;) {
      const held = [...pending];
      if (!held.length) break;
      await Promise.allSettled(held);
    }
    // J4A-R31-P1-001: the retained settlement debt rejects quiesce — the
    // exact single error by identity, or one grouped AggregateError exposing
    // every distinct physical failure.
    if (debts.length === 1) throw debts[0];
    if (debts.length > 1) throw new AggregateError(debts, `stream-continuity settlement debt: ${debts.map((error) => error?.message ?? String(error)).join(" | ")}`);
  };

  // Bounded by MAX_RECORDS, independent of the size of the chat archive.
  const hasLiveReply = () => Array.from(records.values()).some(record => record.phase === "live");
  return Object.freeze({ hasLiveReply, start, append, attach, detach, finish, describe, lookup, cancel, forget, beginRetire, quiesce });
}
