// A plugin's backup part for state it keeps in whole files under the data
// root (O3). The plugin names its items and the files each one is made of;
// this lists the ones present and writes the chosen ones. Secrets are never
// named, so never written. Restoring (O28) sets values aside for the next
// start (backup-pending.mjs), never writing under the running owner.
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { createPendingStore, hashOf } from "./backup-pending.mjs";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const RELATIVE = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._\/-]+$/u;

async function sizeOf(path) {
  try {
    const info = await lstat(path);
    return info.isFile() ? info.size : null;
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
    throw error;
  }
}

// `items()` resolves to `[{ kind, id, labelKey?, name?, meta?, files?, data?, fit? }]`:
// `files` are paths relative to the data root, `data` an async producer of a
// small JSON value written as `parts/<owner>/<id>.json`. `fit({ files, data }, signal)`
// checks a backup's item against this computer: it returns `{ files, notHere }`,
// `files` the map it was given with each file not usable here set to null, and
// `notHere` the plain names of what is missing (a GPU, a model, a folder). An
// item's `data` is never restored; it is the same as here or not usable here.
export function fileBackupPart({ dataRoot, readImportRecovery, owner, items }) {
  if (typeof dataRoot !== "string" || !dataRoot || typeof owner !== "string" || !owner || typeof items !== "function") fail("MIRA_BACKUP_PART_INVALID");
  // Keep local paths and hashes inside the owner, scoped to this staged backup.
  const previews = new WeakMap();
  async function present(signal) {
    const out = [];
    for (const item of await items()) {
      signal?.throwIfAborted();
      const files = [];
      let bytes = 0;
      for (const relative of item.files ?? []) {
        if (!RELATIVE.test(relative)) fail("MIRA_BACKUP_PART_INVALID");
        const size = await sizeOf(join(dataRoot, relative));
        if (size !== null) { files.push({ relative, size }); bytes += size; }
      }
      const data = item.data ? await item.data() : null;
      const body = data === null || data === undefined ? null : Buffer.from(JSON.stringify(data));
      if (body) bytes += body.length;
      if (!files.length && !body) continue;
      out.push({ item, files, body, bytes });
    }
    return out;
  }
  async function itemFor(relative) {
    return (await items()).find(item => item.files?.includes(relative));
  }
  async function validate(relative, bytes, signal, companion, refusal) {
    const item = await itemFor(relative);
    if (!item || !RELATIVE.test(relative) || !item.validate) return false;
    if (bytes === null) return true;
    try {
      const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (!value || typeof value !== "object" || !item.validate(value, relative, bytes)) return false;
      if (!item.fit) return true;
      const files = new Map([[relative, bytes]]);
      if (companion) for (const other of item.files) {
        if (other !== relative) files.set(other, await companion(other));
      }
      const fitted = await item.fit({ files, data: null, exact: true }, signal);
      if (fitted.files.get(relative)?.equals(bytes)) return true;
      if (refusal && fitted.notHere?.length) refusal.unavailable = true;
      return false;
    } catch { signal?.throwIfAborted(); return false; }
  }
  const identify = async relative => (await itemFor(relative))?.labelKey;
  const store = createPendingStore({ dataRoot, readImportRecovery, owner, validate, identify });
  async function checkedVersion(relative, expected) {
    const version = await store.version(relative);
    if (expected && (version.current !== expected.current || version.next !== expected.next || version.pending !== expected.pending))
      fail("MIRA_CHAT_IMPORT_STALE");
    return version;
  }
  // A backup's own files for one item, after the computer check.
  async function fromBackup(item, source, signal) {
    const files = new Map();
    for (const relative of item.files ?? []) if (RELATIVE.test(relative) && source.has(`data/${relative}`)) files.set(relative, await source.buffer(`data/${relative}`));
    const dataName = `parts/${owner}/${item.id}.json`;
    let data;
    if (source.has(dataName)) { try { data = JSON.parse((await source.buffer(dataName)).toString("utf8")); } catch { data = null; } }
    if (!files.size && data === undefined) return null;
    const fitted = item.fit ? await item.fit({ files, data: data ?? null }, signal) : { files, notHere: [] };
    let notHere = [...(fitted.notHere ?? [])];
    if (data !== undefined && !files.size) {
      const here = item.data ? await item.data() : null;
      if (JSON.stringify(here) !== JSON.stringify(data)) notHere = notHere.length ? notHere : [typeof data?.name === "string" ? data.name : ""];
      return { files: new Map(), notHere, dataSame: !notHere.length };
    }
    for (const [relative, bytes] of fitted.files) {
      if (bytes !== null && !await validate(relative, bytes, signal)) {
        fitted.files.set(relative, null);
        notHere.push(item.labelKey);
      }
    }
    return { files: fitted.files, notHere };
  }
  return Object.freeze({
    // For each item the backup holds: new, the same as here, different, or not usable here (O28).
    async preview(source, signal) {
      const rows = [], versions = new Map();
      previews.set(source, versions);
      for (const item of await items()) {
        signal?.throwIfAborted();
        const found = await fromBackup(item, source, signal);
        if (!found) continue;
        const usable = [...found.files].filter(([, bytes]) => bytes !== null);
        let state = "notHere";
        if (found.dataSame) state = "same";
        else if (usable.length) {
          const files = new Map(await Promise.all(usable.map(async ([relative]) => [relative, await store.version(relative)])));
          versions.set(JSON.stringify([item.kind, item.id]), files);
          const same = usable.every(([relative, bytes]) => hashOf(bytes) === files.get(relative).next);
          const absent = [...files.values()].every(file => file.current === "ABSENT" && file.next === "ABSENT");
          state = same ? "same" : absent ? "new" : "different";
        }
        rows.push({ kind: item.kind, id: item.id, labelKey: item.labelKey, name: item.name, meta: item.meta, state, notHere: found.notHere,
          bytes: usable.reduce((sum, [, bytes]) => sum + bytes.length, 0) });
      }
      return rows;
    },
    async checkRestore(source, choices, signal) {
      for (const { kind, id } of choices) {
        const expected = previews.get(source)?.get(JSON.stringify([kind, id]));
        if (!expected) continue;
        for (const [relative, version] of expected) {
          signal?.throwIfAborted();
          await checkedVersion(relative, version);
        }
      }
    },
    // Sets the chosen items' usable files aside for the next start, keeping
    // what each replaces under the job. With `context.expect` (undo), sets the
    // given values aside only for files still as the restore left them.
    async restore(source, choices, context, signal) {
      const chosen = new Set(choices.map(({ kind, id }) => `${kind}:${id}`));
      const out = { setAside: [], notHere: [], changed: [] };
      for (const item of await items()) {
        signal?.throwIfAborted();
        if (!chosen.has(`${item.kind}:${item.id}`)) continue;
        if (context.expect) {
          for (const relative of item.files ?? []) {
            if (!context.expect.has(relative) || !source.has(`data/${relative}`)) continue;
            if ((await store.hash(relative)) !== context.expect.get(relative)) { out.changed.push({ kind: item.kind, id: item.id, relative }); continue; }
            // A verified original may depend on a model, GPU or directory
            // no longer here. Never substitute a filtered setting during Undo.
            const refusal = { companion: other => source.has(`data/${other}`) ?
              source.buffer(`data/${other}`) : store.now(other) };
            await store.setAside(context.jobId, relative, await source.buffer(`data/${relative}`), context.expect.get(relative), signal, false, refusal);
            if (refusal.unavailable) {
              out.changed.push({ kind: item.kind, id: item.id, relative, reason: "reason.notHere" });
              continue;
            }
            out.setAside.push({ kind: item.kind, id: item.id, relative });
          }
          continue;
        }
        const found = await fromBackup(item, source, signal);
        if (!found) continue;
        out.notHere.push(...found.notHere.filter(Boolean));
        for (const [relative, bytes] of found.files) {
          if (bytes === null) continue;
          const preview = previews.get(source)?.get(JSON.stringify([item.kind, item.id]));
          if (previews.has(source) && !preview?.has(relative)) fail("MIRA_CHAT_IMPORT_STALE");
          const { current, next } = await checkedVersion(relative, preview?.get(relative));
          if (next === hashOf(bytes)) continue;
          // Even bytes identical to the live file must supersede a conflicting
          // queued value. Keep the old job intact for Undo before startup.
          const expected = await store.keep(context.jobId, relative, bytes, signal, current, context.gated, context.beforeIndex);
          await store.setAside(context.jobId, relative, bytes, expected, signal, context.gated);
          out.setAside.push({ kind: item.kind, id: item.id, relative });
        }
      }
      return out;
    },
    // At start, before the owner reads its state: puts what a restore set aside in place.
    validate, identify,
    applyPending(signal) { return store.apply(signal); },
    async list(signal, capture) {
      const rows = await present(signal);
      if (capture) capture.rows = rows;
      return rows.map(({ item, bytes }) => ({ kind: item.kind, id: item.id, labelKey: item.labelKey, name: item.name, meta: item.meta, bytes }));
    },
    async write(selection, sink, signal, capture) {
      const chosen = new Set(selection.map(({ kind, id }) => `${kind}:${id}`));
      for (const { item, files, body } of capture?.rows ?? await present(signal)) {
        if (!chosen.has(`${item.kind}:${item.id}`)) continue;
        for (const { relative } of files) await sink.file(`data/${relative}`, join(dataRoot, relative), signal);
        if (body) await sink.data(`parts/${owner}/${item.id}.json`, body, signal);
      }
    },
  });
}

// A count for a tick-list description, read from an owner's own file; an
// absent or unreadable file counts as none.
export async function countIn(path, pick) {
  try {
    const { readFile } = await import("node:fs/promises");
    const value = pick(JSON.parse(await readFile(path, "utf8")));
    return Array.isArray(value) ? value.length : 0;
  } catch { return 0; }
}
