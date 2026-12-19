// Commit and delivery (O5, O9, O10, O15, O26): turns the owner's choices into
// placement's input, writes projects and sources through placement, and plans
// the batches in which the browser then receives the chats it is to write.
import { open } from "node:fs/promises";
import { delivery, toRecords } from "./records.mjs";
import { createHash } from "node:crypto";

import { recordRestore, restoreProjects } from "./backup/restore.mjs";

// A page can include only its own backup rows, plus projects contained in
// selected portfolios. Resolve membership from the scan, not from the client.
export function checkPageChoices(page, picked, rows) {
  if (!page) return;
  const portfolios = new Set(picked.filter(row => row.kind === "portfolios" && row.action !== "skip").map(row => row.id));
  const children = new Set(page === "portfolios" ? rows.filter(row => row.kind === "portfolios" && portfolios.has(row.id))
    .flatMap(row => row.children?.projects ?? []) : []);
  for (const row of picked) {
    if (row.part !== "projects-rag" || (row.kind !== page && !(row.kind === "projects" && children.has(row.id)))) invalidPiece();
  }
}

export function commitPlacement({ confirmed, projects, initialRevision, parts, backup, choices, picked, reserved, signal, ledger, mine, placement, job, limits, fingerprint }) {
  const run = async () => {
    // The All threads page's Import restores chats alone; one whose projects are not restored goes to Unsorted chats (O29).
    const restored = backup ? { ...(await restoreProjects({ parts, backup, choices: picked, jobId: reserved, signal })), loose: choices.page === "chats" } : null;
    if (backup) await ledger.record(reserved, entry => recordRestore(entry, restored.made, null, new Date().toISOString()));
    // Only the All threads page's Import brings chats that no restored project carries (O29).
    const scoped = backup && choices.page && choices.page !== "chats" ? { ...choices, kinds: { ...(choices.kinds ?? {}), unsorted: false } } : choices;
    const made = await commitJob({ confirmed, held: mine.held, choices: scoped, placement, job, limits, jobId: reserved, fingerprint, signal, membership: (conversationId) => projects.membership(conversationId), placementOf: (conversationId) => projects.placementOf?.(conversationId) ?? null,
      projectFor: (ref) => projects.findByImportOrigin("projects", { app: mine.held.app, sourceId: ref })?.id ?? ledger.merged(mine.held.app, ref),
      movedBy: id => projects.movedBy?.(id) ?? [],
      provisional: (sourceId, chatId) => ledger.provisional(mine.held.app, sourceId, chatId), placementsFor: (sourceId) => projects.placementsFor?.(mine.held.app, sourceId) ?? [], restored });
    return { made, restored };
  };
  return projects.withImportRevision ? projects.withImportRevision(initialRevision, run) : run();
}

// Bind recovery to the inputs and requested changes. Browser presence is an
// observation which can change after a successful write and lost acknowledgement.
export function resumeProjects(held, job, choices, ledger, writer) {
  const pending = ledger.retryFor(recoveryKey(held, job, {}));
  if (!pending || pending.mode !== "straight" || choices.mode === "newPortfolio") return choices;
  const projects = { ...choices.projects };
  for (const [key, action] of Object.entries(pending.retry.projects ?? {})) {
    if (Object.hasOwn(projects, key)) continue;
    const target = pending.projects[key];
    if (action === "merge" && target?.merged && ledger.merged(held.app, key) === target.id && writer.row("projects", target.id))
      projects[key] = action;
    if (action === "duplicate" && target && !target.merged && writer.findByImportOrigin("projects", { app: held.app, sourceId: key })?.id === target.id)
      projects[key] = action;
  }
  return Object.keys(projects).length ? { ...choices, projects } : choices;
}

// A withdrawn optional file cannot strand a durable partial import. Match
// every other choice exactly. These old IDs are never used to read a file.
export function commitFingerprint(held, job, choices, ledger) {
  const pending = held.search && ledger.retryFor(recoveryKey(held,job,{}));
  const original = pending?.retry.confirmed;
  if (original?.length && (choices.confirmed ?? []).every(id=>original.includes(id))) {
    const key = recoveryKey(held,job,{...choices,confirmed:original});
    if (key === pending.fingerprint) return key;
  }
  return recoveryKey(held,job,choices);
}

export function recoveryKey(held, job, choices) {
  const { present, ...selection } = choices;
  const canonical = (_, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])) : value;
  const inputs = job.files.map((file) => file.sha256).sort();
  // The same set in a different order can select a different v1 backup.
  const accepted = held.backup && inputs.length > 1 ? job.files[held.backup.inputKey]?.sha256 : null;
  const plan = { app: held.app, inputs, ...(accepted ? { accepted } : {}), ...(held.recoveryInputs?.length ? { recoveryInputs: held.recoveryInputs } : {}), ...(held.mapSkipped ? { skipMap: true } : {}), selection: { mode: "straight", ...selection } };
  return createHash("sha256").update(JSON.stringify(plan, canonical)).digest("hex");
}

export const BATCH = Object.freeze({ chats: 50, bytes: 16 * 1024 * 1024 });
const DATA_URL = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/;


// A single encoded record at a time. Pieces are bound to the route's job,
// the next batch, the record and its digest. A malformed stream cannot publish.
const invalidPiece = () => { throw Object.assign(new Error("MIRA_CHAT_IMPORT_INPUT"), { code: "MIRA_CHAT_IMPORT_INPUT" }); };
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function assemble(owner, jobId, batch, body) {
  if (batch !== (owner.nextBatch ?? 0)) invalidPiece();
  if (!Object.hasOwn(body, "part")) {
    if (owner.partial || !Array.isArray(body.chats ?? []) || (body.chats?.length ?? 0) > BATCH.chats) invalidPiece();
    return body;
  }
  const part = body.part;
  if (Object.keys(body).length !== 1 || !part || part.jobId !== jobId || part.batch !== batch || part.version !== 1 ||
    typeof part.id !== "string" || !part.id || !Number.isSafeInteger(part.length) || part.length <= 0 || part.length > 256 * 1024 ** 2 ||
    !/^[a-f0-9]{64}$/u.test(part.digest) || typeof part.text !== "string" || !part.text) invalidPiece();
  const current = owner.partial ?? { id: part.id, digest: part.digest, length: part.length, bytes: 0, chunks: [] };
  if (current.id !== part.id || current.length !== part.length || current.digest !== part.digest ||
      part.ordinal !== current.chunks.length || part.offset !== current.bytes) invalidPiece();
  const chunk = Buffer.from(part.text);
  if (current.bytes + chunk.length > current.length || chunk.toString() !== part.text) invalidPiece();
  current.chunks.push(chunk);
  current.bytes += chunk.length;
  owner.partial = current;
  if (current.bytes < current.length) return null;
  const raw = Buffer.concat(current.chunks);
  if (sha256(raw) !== current.digest) invalidPiece();
  let value;
  try { value = JSON.parse(raw.toString()); } catch { invalidPiece(); }
  if (!Array.isArray(value?.chats) || value.chats.length !== 1 ||
      (value.chats[0]?.conversationId ?? value.chats[0]?.id) !== current.id || Object.keys(value).length !== 1) invalidPiece();
  return value;
}
const uploads = new WeakMap();
export function selectionBody(job, id, body) {
  if (!Object.hasOwn(body, "part")) {
    if (uploads.has(job)) invalidPiece();
    return body;
  }
  if (body.part?.id !== "selection") invalidPiece();
  if (body.part.ordinal === 0) uploads.set(job, {});
  const owner = uploads.get(job);
  if (!owner) invalidPiece();
  const ready = assemble(owner, id, 0, body);
  if (!ready) return null;
  uploads.delete(job);
  return ready.chats[0].value;
}

// Results travel on the original request. Frame large metadata separately
// from chat payloads so the client can check order and completeness.
export function* metadataPages(path, value) {
  const { chats, recoverable, ...head } = value;
  const ids = head.last?.conversationIds;
  if (ids) head.last = { ...head.last, conversationIds: [] };
  let batch = 0;
  function* emit(key, data) {
    const bytes = Buffer.from(JSON.stringify({ key, data }));
    const info = pieceInfo(bytes, path, key, batch++);
    const ranges = slices(bytes, 7 * 1024 ** 2);
    for (const [piece, [offset, end]] of ranges.entries())
      yield JSON.stringify({ ...info, piece, offset, pieces: ranges.length, text: bytes.toString("utf8", offset, end) }) + "\n";
  }
  yield* emit("head", head);
  for (const [key, rows] of Object.entries({ chats, recoverable, ids })) {
    if (!Array.isArray(rows)) continue;
    for (let start = 0; start < rows.length || start === 0; start += BATCH.chats)
      yield* emit(key, rows.slice(start, start + BATCH.chats));
  }
  yield* emit("end", batch);
}

export function published(owner) {
  owner.partial = null;
  owner.nextBatch = (owner.nextBatch ?? 0) + 1;
}
export function pieceInfo(bytes, jobId, id, batch) {
  return { version: 1, jobId, id, batch, length: bytes.length, digest: sha256(bytes) };
}

// The owner's grid, as placement takes it: switching a kind off is the same as skipping each of its items.
function normalise(choices, source) {
  const kinds = choices.kinds ?? {};
  if (choices.mode === "newPortfolio") return { mode: "newPortfolio", portfolioName: choices.portfolioName,
    projects: {}, memory: kinds.memory === false ? false : choices.memory, chats: {} };
  const projects = { ...(choices.projects ?? {}) };
  if (kinds.projects === false) for (const project of source.projects) projects[project.sourceId] = "skip";
  return { mode: choices.mode === "newPortfolio" ? "newPortfolio" : "straight", portfolioName: choices.portfolioName, projects,
    unsorted: kinds.unsorted === false ? false : choices.unsorted, memory: kinds.memory === false ? false : choices.memory, chats: {} };
}

// What to do with each chat (O9, O20, O26), from what the browser reported is already in MIRA.
// The browser says whether a chat is there, the same, and carries this import's receipt;
// whether it still needs filing is the catalog's to say.
// A chat already here whose import's own placement still stands, and which now has a project (a map, O18), is moved.
function actionOf(copyMode, present, own, needsFiling, movable = false) {
  if (copyMode) return "write";
  if (movable && (present === "same" || present === "unassigned")) return "move";
  if (!present) return "write";
  if (present === "same") return "none";
  if (present === "unassigned") return needsFiling ? "confirm" : "none";
  return own === "duplicate" || own === "overwrite" ? own : "skip";
}

// UTF-8-safe slices of at most `size` bytes.
export function slices(buffer, size) {
  const out = [];
  for (let at = 0; at < buffer.length;) {
    let end = Math.min(buffer.length, at + size);
    while (end < buffer.length && (buffer[end] & 0xc0) === 0x80) end -= 1;
    out.push([at, end]);
    at = end;
  }
  return out;
}

const producedAsFile = (item, key, occurrences) => {
  const url = item.dataUrl ? DATA_URL.exec(item.dataUrl) : null;
  // Adjacent turns may fold into one record. Distinct outputs can then
  // share both the record and basename. Leave numbering to Projects.
  const origin = `${key}#produced:${item.messageId}:${item.name}`;
  const ordinal = occurrences.get(origin) ?? 0;
  occurrences.set(origin, ordinal + 1);
  const sourceId = ordinal || Buffer.byteLength("file:" + origin) > 512
    ? "output:" + createHash("sha256").update(JSON.stringify([origin,ordinal])).digest("hex") : origin;
  const base = { name: item.name, projectRef: null, chatRef: key, sourceId };
  if (item.bytes) return { ...base, bytes:item.bytes, content:"" };
  return url ? { ...base, bytes: Buffer.from(url[2], "base64"), content: "" } : { ...base, content: item.content ?? "" };
};

function skippedKinds(normal, backup, decisions, rejected, preview) {
  const bad = new Set(rejected.map(row => row.sourceId));
  const skipped = { chats: [...decisions].filter(([key, action]) => action === "skip" && !bad.has(key)).length,
    projects: Object.values(normal.projects).filter(action => action === "skip").length };
  const seen = new Set();
  for (const row of backup ?? []) {
    if (row.action !== "skip" || seen.has(row.kind + ":" + row.id)) continue;
    if (preview?.rows?.some(item => item.applied && item.kind === row.kind && item.part === row.part && item.id === row.id)) continue;
    seen.add(row.kind + ":" + row.id);
    const kind = ["models", "computer", "chatSettings"].includes(row.kind) ? "settings" : row.kind === "sources" ? "libraries" : row.kind;
    if (["settings","projects","portfolios","libraries","indices","personas"].includes(kind)) skipped[kind] = (skipped[kind] ?? 0) + 1;
  }
  return skipped;
}

export async function commitJob({ confirmed, held, choices, placement, job, limits = BATCH, jobId, signal, fingerprint = recoveryKey(held, job, choices), membership = () => [], placementOf = () => null, movedBy = () => [], placementsFor = () => [], projectFor = () => null, provisional = () => false, restored = null }) {
  const normal = normalise(choices, held.source);
  const copyMode = normal.mode === "newPortfolio";
  const usable = held.chats.filter((row) => row.ok);
  const ledgerId = placement.jobFor({ app: held.app, fingerprint, choices: normal, jobId });

  const prior = placement.ledger?.job(ledgerId);
  const moved = new Map(movedBy(ledgerId).map(row => [row.sourceId,row.conversationId]));
  const previous = prior?.chats ?? {};
  const recoverable = [], rejected = [];
  const decisions = new Map();
  const placed = [], written = [], produced = [], attachments = [];
  for (let row of usable) {
    signal?.throwIfAborted();
    const ref = row.chat.projectRef;
    const selected = restored ? (restored.loose ? normal.unsorted !== false :
      ref ? Boolean(restored.chats[row.conversationId]?.projectIds.length) : normal.unsorted !== false)
      : ref ? normal.projects[ref] !== "skip" : normal.unsorted !== false;
    if (!selected) {
      decisions.set(row.key, "skip");
      normal.chats[row.key] = "skip";
      placed.push({ ...row.chat, sourceId: row.key, conversationId: row.conversationId });
      continue;
    }
    const own = choices.chats?.[row.key];
    if (!copyMode && own !== "duplicate" && choices.present?.[row.key] === "collision") {
      rejected.push({ sourceId: row.key, title: row.chat.title, reason: "reason.damaged" });
      continue;
    }
    // A completed replacement retains its filing. Require the browser's sealed
    // receipt before counting it, even if its messages now compare equal.
    if (own === "overwrite" && Object.hasOwn(prior?.replaced ?? {}, row.conversationId)) {
      const present = choices.present?.[row.key];
      if (present === "unassigned") {
        recoverable.push({ key:row.key, id:row.conversationId, overwrite:true });
        decisions.set(row.key, "overwrite");
        normal.chats[row.key] = "overwrite";
        placed.push({ ...row.chat, sourceId:row.key, conversationId:row.conversationId });
        continue;
      }
      if (present !== "differs") throw Object.assign(new Error("MIRA_CHAT_IMPORT_STALE"), { code:"MIRA_CHAT_IMPORT_STALE" });
    }
    // Movable: the import's own placement still stands and is not already the project the chat now belongs in.
    let standing = row.chat.projectRef ? placementOf(row.conversationId) : null, moving = row.conversationId;
    const home = row.chat.projectRef ? projectFor(row.chat.projectRef) : null;
    // Placed provisionally as D4's copy: that copy is the chat to move (O18).
    if (!standing && row.chat.projectRef && !copyMode && !choices.present?.[row.key]) {
      const copies = placementsFor(row.key).filter((entry) => entry.conversationId !== row.conversationId);
      if (copies.length === 1) { standing = copies[0]; moving = copies[0].conversationId; }
    }
    const movable = Boolean(standing) && provisional(row.key, moving) && !(home && standing.projectIds.includes(home));
    // Placed provisionally by an earlier import, then filed, moved or unfiled by the owner: left as it is, and reported.
    const touched = !copyMode && !standing && Boolean(row.chat.projectRef) && provisional(row.key, row.conversationId) && !(home && membership(row.conversationId).includes(home));
    const resuming = previous[row.key]?.conversationId === row.conversationId && previous[row.key].state !== "moved";
    // A browser receipt can survive a stop before the host records an
    // unfiled placement. Confirm it too, so a later map can find the chat.
    const needsFiling = resuming && (previous[row.key].state === "awaiting map" || Boolean(previous[row.key].personas) ||
      (Boolean(row.chat.projectRef) && membership(row.conversationId).length === 0));
    // The catalogue can have committed the move before the source was published.
    if (moved.has(row.key)) moving = moved.get(row.key);
    const action = moved.has(row.key) || (moving !== row.conversationId && movable) ? "move" : touched && choices.present?.[row.key] ? "movedSince" : actionOf(copyMode, choices.present?.[row.key], own, needsFiling, movable);
    decisions.set(row.key, action);
    if ((action === "none" || action === "confirm") && choices.present?.[row.key] === "unassigned" &&
        resuming) recoverable.push({ key: row.key, id: row.conversationId });
    if (action === "none") continue;
    if (action === "skip" || action === "movedSince") {
      normal.chats[row.key] = action;
      placed.push({ ...row.chat, sourceId:row.key, conversationId:row.conversationId });
      continue;
    }
    if (action === "duplicate" || action === "overwrite" || action === "move") normal.chats[row.key] = action;
    if (confirmed && action !== "move" && action !== "confirm") row = await confirmed.attach(row);
    if (confirmed && action === "overwrite" && !confirmed.agrees(row.key)) {
      normal.chats[row.key] = "skip";
      decisions.set(row.key,"skip");
      continue;
    }
    const asCopy = copyMode || action === "duplicate";
    const made = toRecords(row.chat, { app: held.app, jobId: ledgerId, copy: asCopy, replace: action === "overwrite" });
    if (!made.ok) {
      rejected.push({ sourceId: row.key, title: row.chat.title, reason: made.reason });
      decisions.set(row.key, "skip");
      continue;
    }
    placed.push({ ...row.chat, sourceId: row.key, conversationId: action === "move" ? moving : made.conversation.id });
    // A late map adds sources via placement's guarded chat target, but
    // must never deliver another copy of the existing conversation.
    if (action !== "confirm" && action !== "move") {
      attachments.push({key:row.key, dropped:made.droppedImages, missing:made.missingFiles});
      written.push({ row, action, conversationId: made.conversation.id, bytes: made.bytes + 1 });
    }
    if (action !== "confirm") {
      const occurrences = new Map();
      for (const item of made.producedFiles) produced.push(producedAsFile(item, row.key, occurrences));
    }
  }
  // A knowledge item can belong to more than one group. A single selected
  // group is sufficient. An unrelated account file is not a group member.
  const excluded=new Set(copyMode?[]:choices.excludedGroups);
  const linked=new Set(),selectedFiles=new Set();
  for(const group of held.groups??[]) for(const id of group.files) {
    linked.add(id);
    if(!excluded.has(group.id)) selectedFiles.add(id);
  }
  const keep=held.looseFiles&&!copyMode&&normal.unsorted===false?[]:held.source.files.filter(f=>!linked.has(f.sourceId)||selectedFiles.has(f.sourceId));
  const source = { ...held.source, groupsInPortfolio:Boolean(held.groups||held.looseFiles), chats: placed, needsMap: held.needsMap, files: [...keep, ...produced] };
  const result = await placement.commit({ jobId: ledgerId, app: held.app, appName: held.appName, fingerprint, source, choices: normal, restored, signal });

  // Only chats placement kept are written; a skipped project's chats are not.
  const kept = new Set([...result.chats.map((row) => row.sourceId), ...result.replaced]);
  const planned = written.filter((item) => kept.has(item.row.key));
  const batches = [];
  let current = null;
  for (const item of planned) {
    signal?.throwIfAborted();
    const entry = { key: item.row.key, action: item.action, copy: copyMode || item.action === "duplicate", conversationId: item.conversationId };
    if (item.bytes + 12 > limits.bytes) {
      // A chat larger than a batch arrives in pieces of its own, which the browser gathers and writes in one transaction.
      const made = toRecords(item.row.chat, { app: held.app, jobId: ledgerId, copy: entry.copy, replace: item.action === "overwrite" });
      const whole = Buffer.from(JSON.stringify(delivery(made, item.action === "overwrite")), "utf8");
      const staged = await job.stageBuffer(whole);
      batches.push({ keys: [entry.key], entries: [entry], bytes: whole.length, staged, info: pieceInfo(whole, jobId, entry.conversationId, batches.length), pieces: slices(whole, Math.min(limits.bytes, 7 * 1024 ** 2)) });
      current = null;
      continue;
    }
    if (!current || current.keys.length >= limits.chats || current.bytes + item.bytes + 12 > limits.bytes) { current = { keys: [], entries: [], bytes: 0, pieces: null }; batches.push(current); }
    current.keys.push(entry.key); current.entries.push(entry); current.bytes += item.bytes;
  }
  const notImported = [...rejected, ...held.chats.filter((row) => !row.ok).map((row) => ({ sourceId: row.chat.sourceId, title: row.chat.title, reason: row.reason })),
    ...held.chats.filter((row) => row.ok && row.readOnly).map((row) => ({ sourceId: row.key, title: row.chat.title, reason: "reason.readOnly", imported: true }))];
  const selected = attachments.filter(item => kept.has(item.key));
  notImported.push(...(confirmed?.failures ?? []), ...result.emptyFiles, ...selected.flatMap(item => item.dropped));
  const missing = selected.flatMap(item => item.missing);
  const originals = new Set(planned.filter(item => item.action === "overwrite").map(item => item.conversationId));
  const transfer = { backupChoices: choices.backup, found:confirmed?.chats, skipped: skippedKinds(normal, choices.backup, decisions, rejected, held.previewSummary), originals, ledgerId, recoverable, copyMode, decisions, batches, fingerprint, notImported, missing, movedSince: result.movedSince ?? [] };
  return { transfer, response: { ...result, recoverable, jobId: ledgerId, batches: batches.map((batch, index) => ({ index, chats: batch.keys.length, pieces: batch.pieces?.length ?? 0 })),
    unchanged: [...decisions].filter(([, action]) => action === "none").map(([key]) => key), notImported } };
}

// Tally this delivery and the previous, independently verified browser receipts separately.
export function expectedWrites(transfer) {
  return { written: new Set(transfer.batches.flatMap(batch => batch.entries.map(row => row.conversationId))),
    resumed: new Set(transfer.recoverable.map(row => row.id)) };
}
export function completedWrites(transfer, counts) {
  const { written: expected, resumed } = expectedWrites(transfer);
  const written = new Set();
  for (const [required, received] of [[expected, counts.written], [resumed, counts.resumed]]) {
    for (const id of received ?? []) {
      if (!required.delete(id) || written.has(id)) return null;
      written.add(id);
    }
    if (required.size) return null;
  }
  return written;
}

// One batch of chats, or one piece of a chat larger than a batch.
export async function serveBatch({ held, transfer, index, piece, jobId }) {
  const batch = transfer.batches[index];
  if (!batch) return null;
  if (batch.pieces) {
    if (!Number.isInteger(piece) || piece < 0 || piece >= batch.pieces.length) return null;
    const [from, to] = batch.pieces[piece];
    const handle = await open(batch.staged, "r");
    try { const bytes = Buffer.alloc(to - from); if ((await handle.read(bytes, 0, bytes.length, from)).bytesRead !== bytes.length) invalidPiece(); return { ...batch.info, offset: from, piece, pieces: batch.pieces.length, text: bytes.toString("utf8") }; }
    finally { await handle.close(); }
  }
  const chats = batch.entries.map((entry) => {
    const row = held.chats.find((candidate) => candidate.ok && candidate.key === entry.key);
    const made = toRecords(transfer.found?.get(row.key) ?? row.chat, { app: held.app, jobId: transfer.ledgerId, copy: entry.copy, replace: entry.action === "overwrite" });
    return delivery(made, entry.action === "overwrite");
  });
  return { chats };
}
