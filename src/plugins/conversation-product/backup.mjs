// conversation-product's backup part (O3): each chat's Pi session files, found
// by the browser conversation their first correlation or pending-turn record
// names, and Pi's settings (reasoning preferences) with the role assignments.
// Pi's credentials (`pi/auth.json`) are never listed. Restoring (O28): a chat
// that is new here gets its session files at once, under names no file has;
// an overwritten chat's are swapped at the next start, never under an open
// session; a duplicated chat has a new id and continues by history import.
import { isReasoningBackup } from "./reasoning-preferences.mjs";
import { createReadStream } from "node:fs";
import { link, lstat, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { atomicReplaceFile, syncDirectory, VerifiedFile } from "../../lib/atomic-file.mjs";
import { fileBackupPart } from "../../lib/backup-files.mjs";
import { createPendingStore, hashOf } from "../../lib/backup-pending.mjs";

const CORRELATION = "mira.browser.correlation.v1";
const PENDING = "mira.browser.turn.pending.v1";

async function conversationOf(path) {
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.includes(CORRELATION) && !line.includes(PENDING)) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry?.type !== "custom") continue;
      if (entry.customType === CORRELATION && typeof entry.data?.browserConversationId === "string") return { conversationId: entry.data.browserConversationId, persona: entry.data.personaId ?? null };
      if (entry.customType === PENDING && typeof entry.data?.conversationId === "string") return { conversationId: entry.data.conversationId, persona: entry.data.personaId ?? null };
    }
    return null;
  } finally { lines.close(); }
}

export function createConversationBackup({ dataRoot, readImportRecovery, publishSessions = (_ids, publish) => publish() }) {
  const settings = fileBackupPart({ dataRoot, readImportRecovery, owner: "conversation-product", items: async () => [{ kind: "models", id: "roles", labelKey: "backup.roles", files: ["pi/settings.json"],
    validate: isReasoningBackup }] });
  const directory = join(dataRoot, "pi", "sessions");
  // Session files by browser conversation, each with its size.
  async function sessions(signal) {
    let names;
    try { names = (await readdir(directory)).filter((name) => name.endsWith(".jsonl")).sort(); }
    catch (error) { if (error?.code === "ENOENT") return new Map(); throw error; }
    const byChat = new Map();
    for (const name of names) {
      signal?.throwIfAborted();
      const path = join(directory, name);
      const info = await lstat(path);
      if (!info.isFile()) continue;
      const { conversationId, persona } = await conversationOf(path) ?? {};
      if (!conversationId) continue;
      byChat.set(conversationId, [...(byChat.get(conversationId) ?? []), { name, path, persona, size: info.size }]);
    }
    return byChat;
  }
  const session = relative => SESSION.test("data/" + relative);
  // At startup each pending batch shares one companion reader. A new
  // continuation may have claimed an absent slot since staging.
  const inventories = new WeakMap();
  const store = createPendingStore({ dataRoot, readImportRecovery, owner: "conversation-product",
    identify: relative => session(relative) ? "report.kindChats" : settings.identify(relative),
    async validate(relative, bytes, signal, companion) {
      if (!session(relative)) return settings.validate(relative, bytes, signal);
      if (bytes === null) return true;
      try {
        const decoder = new TextDecoder("utf-8", {fatal:true});
        let pending = "", count = 0;
        function valid(line) {
          if (!line) return true;
          const entry = JSON.parse(line);
          return count++ ? typeof entry?.type === "string" : entry?.type === "session" && typeof entry.id === "string";
        }
        for await (const chunk of bytes instanceof VerifiedFile ? bytes.chunks(signal) : [bytes]) {
          const lines = decoder.decode(chunk, {stream:true}).split("\n");
          lines[0] = pending + lines[0];
          pending = lines.pop();
          if (pending.length > 64 * 1024 ** 2 || !lines.every(valid)) return false;
        }
        if (!valid(pending + decoder.decode()) || !count) return false;
      } catch { return false; }
      if (companion && bytes instanceof VerifiedFile) {
        const slot = await conversationOf(bytes.path);
        if (!slot) return false;
        if (!inventories.has(companion)) inventories.set(companion, await sessions(signal));
        const inventory = inventories.get(companion);
        const existing = inventory.get(slot.conversationId) ?? [];
        if (existing.some(row => row.persona === slot.persona && relative !== `pi/sessions/${row.name}`)) return false;
        // The newest committed, verified file claims even an initially
        // absent slot. An older path cannot create a second Pi mapping.
        inventory.set(slot.conversationId, [...existing, { persona: slot.persona, name: relative.slice("pi/sessions/".length) }]);
      }
      return true;
    },
  });
  const SESSION = /^data\/pi\/sessions\/([A-Za-z0-9._-]+\.jsonl)$/u;
  // The backup's session files by the chat they belong to.
  async function backupSessions(source, signal) {
    const byChat = new Map();
    for (const name of source.names()) {
      const match = SESSION.exec(name);
      if (!match) continue;
      signal?.throwIfAborted();
      const { conversationId, persona } = await conversationOf(source.path(name)) ?? {};
      if (conversationId) byChat.set(conversationId, [...(byChat.get(conversationId) ?? []), { name, persona, file: match[1] }]);
    }
    return byChat;
  }
  return Object.freeze({
    checkRestore: settings.checkRestore,
    preview(source, signal) { return settings.preview(source, signal); },
    async restore(source, choices, context, signal) {
      const out = await settings.restore(source, choices.filter((choice) => choice.kind !== "chats"), context, signal);
      const written = [], links = [];
      if (context.expect) {
        for (const [relative, expected] of context.expect) {
          if (!relative.startsWith("pi/sessions/") || !source.has(`data/${relative}`)) continue;
          if ((await store.hash(relative)) !== expected) { out.changed.push({ kind: "chats", relative }); continue; }
          await store.setAside(context.jobId, relative, await source.buffer(`data/${relative}`), expected, signal);
          out.setAside.push({ kind: "chats", relative });
        }
        return { ...out, written };
      }
      const actions = new Map(choices.filter((choice) => choice.kind === "chats").map((choice) => [choice.id, choice.action]));
      if (!actions.size) return { ...out, written };
      return publishSessions(actions.keys(), async live => {
        const here = await sessions(signal);
        const incoming = await backupSessions(source, signal);
        const queued = new Map(), reserved = new Map();
        // The filename can already belong to a different chat or persona
        // even before startup publishes the file. Reserve it for that slot.
        for await (const { relative, bytes } of store.stagedCreations(session, signal)) {
          const slot = await conversationOf(bytes.path);
          const name = relative.slice("pi/sessions/".length);
          reserved.set(name, slot);
          if (!slot || actions.get(slot.conversationId) !== "overwrite") continue;
          if (!queued.has(slot.conversationId)) queued.set(slot.conversationId, []);
          queued.get(slot.conversationId).push({ name, persona: slot.persona, queued: true });
        }
        // A predecessor may have removed the colliding file on restart.
        // Its name still belongs to this job's removal, not the new persona.
        const originals = new Map((await store.replaced(context.jobId)).map(row => [row.relative, row]));
        const alias = file => `restore-${context.jobId}-${hashOf(file).slice(0, 24)}.jsonl`;
        function alternate(file) {
          const name = alias(file);
          if (reserved.has(name) || source.has(`data/pi/sessions/${name}`))
            throw Object.assign(new Error("MIRA_BACKUP_CHANGED"), { code:"MIRA_BACKUP_CHANGED" });
          return name;
        }
        for (const [conversationId, files] of incoming) {
          const action = actions.get(conversationId);
          if (action !== "new" && action !== "overwrite") continue;
          const existing = here.get(conversationId) ?? [];
          // A persona slot is one Pi history, even if another host named
          // the file differently. Overwrite in place under a single hash
          // guard, never a separate delete + create across a continuation.
          if (new Set(files.map(row => row.persona)).size !== files.length)
            throw Object.assign(new Error("MIRA_BACKUP_CHANGED"), { code: "MIRA_BACKUP_CHANGED" });
          for (const file of files) {
            const same = existing.find(row => row.persona === file.persona);
            if (same) file.file = same.name;
            const prior = reserved.get(file.file);
            if (reserved.has(file.file) && (prior?.conversationId !== conversationId || prior.persona !== file.persona)) {
              file.file = alternate(file.file);
            }
          }
          // Disjoint first-time persona imports coexist. Replacing an existing
          // history must also suppress absent personas queued for that chat.
          const queuedRows = queued.get(conversationId) ?? [];
          const replacing = existing.length || queuedRows.some(row => files.some(file => file.persona === row.persona));
          if (action === "overwrite" && replacing) for (const current of [...existing, ...queuedRows]) {
            // A file named like an omitted persona belongs to a different
            // slot and will be redirected; it cannot witness retention.
            if (files.some(file => file.persona === current.persona && (current.queued || file.file === current.name))) continue;
            const relative = `pi/sessions/${current.name}`;
            // Startup can publish a predecessor before this job retries.
            // Rebase removals under the same ledger gate as replacements.
            const expected = await store.keep(context.jobId, relative, null, signal, current.queued ? "ABSENT" : await store.hash(relative), context.gated, context.beforeIndex);
            await store.setAside(context.jobId, relative, null, expected, signal, context.gated);
            out.setAside.push({ kind: "chats", id: conversationId, relative });
          }
          for (const { name, file, persona } of files) {
            const bytes = await VerifiedFile.from(source.path(name), signal);
            let relative = `pi/sessions/${file}`, current = await store.hash(relative);
            const previous = originals.get(`pi/sessions/${alias(file)}`);
            const redirected = current === "ABSENT" && previous?.saved === "ABSENT" && previous.restored === hashOf(bytes);
            if ((current === "ABSENT" && originals.get(relative)?.restored === "ABSENT") || redirected ||
                (current !== "ABSENT" && !existing.some(row => row.name === file && row.persona === persona))) {
              relative = `pi/sessions/${alternate(file)}`;
              current = await store.hash(relative);
              if (current !== "ABSENT" && current !== hashOf(bytes)) throw Object.assign(new Error("MIRA_BACKUP_CHANGED"), { code:"MIRA_BACKUP_CHANGED" });
            }
            const stage = join(dataRoot, "chat-import", "replaced", context.jobId, "conversation-product", hashOf(relative) + ".link");
            // An explicit overwrite can select the live history over a
            // conflicting queued replacement or removal of this slot.
            const identical = current === hashOf(bytes);
            const next = identical && (await store.version(relative, current)).next;
            // Undo leaves the session live until restart. A new import of
            // those exact bytes must supersede that removal, but only once
            // its own ledger job finishes. Never claim an unrelated live file.
            const adoptRemoval = action === "new" && next === "ABSENT";
            if (identical && !adoptRemoval && (action === "new" || next === current)) {
              const staged = await lstat(stage).catch(error => { if (error.code !== "ENOENT") throw error; });
              if (action === "new" && staged) {
                const linked = await lstat(join(dataRoot, relative));
                if (linked.dev === staged.dev && linked.ino === staged.ino && linked.isFile()) {
                  written.push({ kind: "chats", id: conversationId, relative });
                  links.push(stage);
                }
              }
              continue;
            }
            if (action === "new" && !adoptRemoval && (current !== "ABSENT" || live?.occupied(conversationId, persona))) continue;
            const expected = await store.keep(context.jobId, relative, bytes, signal, current,
              (action === "overwrite" || adoptRemoval) && context.gated, context.beforeIndex, { adoptRemoval });
            if (action === "new" && expected === "ABSENT") {
              await mkdir(directory, { recursive: true, mode: 0o700 });
              // A hard link in the original's job directory witnesses publication
              // until the ledger acknowledges this exact inode.
              await atomicReplaceFile(stage, bytes, { signal });
              signal?.throwIfAborted();
              await link(stage, join(dataRoot, relative));
              live?.linked(conversationId, persona, join(dataRoot, relative));
              await syncDirectory(directory);
              links.push(stage);
              written.push({ kind: "chats", id: conversationId, relative });
            } else if (action === "overwrite" || adoptRemoval) {
              await store.setAside(context.jobId, relative, bytes, expected, signal, context.gated);
              out.setAside.push({ kind: "chats", id: conversationId, relative });
            }
          }
        }
        return { ...out, written, async journaled() { for (const path of links) await rm(path, { force: true }); } };
      });
    },
    applyPending(signal) { return store.apply(signal, { newestFirst: true }); },
    async list(signal, capture) {
      const filesByChat = await sessions(signal);
      if (capture) capture.filesByChat = filesByChat;
      const chats = [...filesByChat].map(([id, files]) => ({ kind: "chats", id, bytes: files.reduce((sum, file) => sum + file.size, 0) }));
      return [...chats, ...(await settings.list(signal, capture))];
    },
    async write(selection, sink, signal, capture) {
      const chosen = new Set(selection.filter((item) => item.kind === "chats").map((item) => item.id));
      if (chosen.size) for (const [id, files] of capture?.filesByChat ?? await sessions(signal)) {
        if (!chosen.has(id)) continue;
        for (const file of files) await sink.file(`data/pi/sessions/${file.name}`, file.path, signal);
      }
      await settings.write(selection, sink, signal, capture);
    },
  });
}
