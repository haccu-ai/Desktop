// Back up everything (O3): the tick list built from every owner's backup part,
// and the archive. The archive is a .tar.gz streamed through Node's zlib into
// the job's folder, never held whole in memory, ending with its manifest
// `mira-backup.json`, which records each file's size and SHA-256.
import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { lstat, open, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

import { JOB_LIMITS } from "../job.mjs";

export const BACKUP_LIMIT = JOB_LIMITS.importBytes;
export const BACKUP_KINDS = Object.freeze(["chats", "projects", "portfolios", "sources", "personas", "models", "chatSettings", "computer", "indices"]);
// Never written, whatever a part offers: credentials and downloaded models (O3).
const NEVER = [/(^|\/)auth\.json$/u, /(^|\/)chatgpt-[^/]*$/u, /\.(gguf|safetensors|key|pem)$/iu];

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const key = ({ kind, id }) => `${kind}:${id}`;
const ID = /^[^\u0000-\u001f\u007f]{1,512}$/u;

// The tick list: each owner's items, merged where two owners hold parts of one item.
export async function backupContents(parts, signal, captures) {
  const merged = new Map();
  for (const [owner, part] of Object.entries(parts)) {
    // Keep each owner's Save-time inventory private, never on the UI list.
    const capture = captures ? {} : undefined;
    captures?.set(part, capture);
    for (const item of await part.list(signal, capture)) {
      if (!BACKUP_KINDS.includes(item.kind) || !ID.test(String(item.id))) fail("MIRA_BACKUP_PART_INVALID");
      const known = merged.get(key(item));
      if (known) { known.bytes += item.bytes; known.owners.push(owner); for (const field of ["labelKey", "name", "meta", "children"]) known[field] ??= item[field]; continue; }
      merged.set(key(item), { kind: item.kind, id: String(item.id), labelKey: item.labelKey, name: item.name, meta: item.meta, children: item.children, bytes: item.bytes, owners: [owner] });
    }
  }
  return BACKUP_KINDS.map((kind) => ({ kind, items: [...merged.values()].filter((item) => item.kind === kind).map(({ owners, ...item }) => item) }));
}

export function checkSelection(selection) {
  if (!Array.isArray(selection) || selection.length > 200_000) fail("MIRA_BACKUP_SELECTION_INVALID");
  const seen = new Set();
  return selection.map((item) => {
    if (!item || !BACKUP_KINDS.includes(item.kind) || typeof item.id !== "string" || !ID.test(item.id)) fail("MIRA_BACKUP_SELECTION_INVALID");
    if (seen.has(key(item))) fail("MIRA_BACKUP_SELECTION_INVALID");
    seen.add(key(item));
    // A page's Export (O29) may name which of a project's or library's documents to keep; without the list, all of them.
    if (item.documents === undefined) return Object.freeze({ kind: item.kind, id: item.id });
    if (!["projects", "sources", "personas", "indices"].includes(item.kind) || !Array.isArray(item.documents) || item.documents.length > 200_000
      || item.documents.some((id) => typeof id !== "string" || !ID.test(id))) fail("MIRA_BACKUP_SELECTION_INVALID");
    return Object.freeze({ kind: item.kind, id: item.id, documents: Object.freeze([...new Set(item.documents)]) });
  });
}

// The size the ticked items come to, from the tick list (O3's limit).
export function selectedBytes(contents, selection, browserBytes = 0) {
  const chosen = new Map(selection.map((item) => [key(item), item]));
  let total = browserBytes;
  for (const { items } of contents) for (const item of items) {
    const pick = chosen.get(key(item));
    if (!pick) continue;
    total += item.bytes;
    // Documents a page's Export left unticked are not written, so they do not count.
    if (pick.documents) { const kept = new Set(pick.documents); for (const doc of item.children?.documents ?? []) if (!kept.has(doc.id)) total -= doc.bytes; }
  }
  return total;
}

// Materialise the selected owner projections once. The job assigns private
// paths, limits the byte stream and records its digest as it is copied.
export async function captureBackup(parts, selection, job, signal, captures) {
  const names = new Set();
  async function capture(name, source) {
    signal?.throwIfAborted();
    if (NEVER.some(pattern => pattern.test(name))) fail("MIRA_BACKUP_SECRET_REFUSED");
    if (names.has(name)) fail("MIRA_BACKUP_PART_INVALID");
    names.add(name);
    if (names.size >= JOB_LIMITS.archiveEntries) fail("MIRA_BACKUP_TOO_LARGE");
    try { return await job.addFile(name, source(), { signal }); }
    catch (error) {
      if (error.code === "MIRA_CHAT_IMPORT_TOO_LARGE") fail("MIRA_BACKUP_TOO_LARGE");
      throw error;
    }
  }
  const sink = Object.freeze({
    async file(name, path) {
      // An owner can publish an index by atomic rename. Pin one file and
      // its extent, never combine a pathname's old size with new bytes.
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await handle.stat();
        if (!info.isFile()) fail("MIRA_BACKUP_PART_INVALID");
        const copy = await capture(name, () => info.size
          ? handle.createReadStream({ autoClose: false, end: info.size - 1, signal }) : []);
        if (copy.size !== info.size) fail("MIRA_BACKUP_CHANGED");
      } finally { await handle.close(); }
    },
    data: (name, bytes) => capture(name, () => [bytes]),
  });
  for (const part of Object.values(parts)) await part.write(selection, sink, signal, captures?.get(part));
}

// Writes the chosen items into `target` (a new file in the job's folder):
// each owner's part writes its own files through the sink, then the browser's
// staged chats and settings, then the manifest. Any failure or cancel removes
// the file, so nothing partial is left.
export async function writeBackup({ parts = {}, selection, captured = [], browser = [], target, resolvePublic, appVersion = "", limit = BACKUP_LIMIT, limits = JOB_LIMITS, onProgress = () => {}, signal }) {
  const tar = createRequire(import.meta.url)(resolvePublic("tar-stream"));
  const { Readable, Transform } = await import("node:stream");
  const pack = tar.pack();
  const written = [];
  const names = new Set();
  let total = 0;
  // The file's own size and SHA-256, for the native export writer's check.
  const fileHash = createHash("sha256");
  let fileBytes = 0;
  const measure = new Transform({ transform(chunk, _encoding, done) { fileHash.update(chunk); fileBytes += chunk.length; done(null, chunk); } });
  const output = pipeline(pack, createGzip(), measure, createWriteStream(target, { flags: "wx", mode: 0o600 }));
  output.catch(() => {});
  async function entry(name, size, source) {
    signal?.throwIfAborted();
    if (typeof name !== "string" || !name || name.startsWith("/") || name.split("/").some((part) => !part || part === "." || part === "..") || names.has(name)) fail("MIRA_BACKUP_PART_INVALID");
    if (NEVER.some((pattern) => pattern.test(name))) fail("MIRA_BACKUP_SECRET_REFUSED");
    names.add(name);
    total += size;
    if (total > limit || total > limits.expandedBytes || names.size > limits.archiveEntries || (name === "mira-backup.json" && size > limits.jsonBytes)) fail("MIRA_BACKUP_TOO_LARGE");
    const hash = createHash("sha256");
    let seen = 0, line = 0, overflow = false;
    const session = name.startsWith("browser/chats/");
    const count = new Transform({ transform(chunk, _encoding, done) {
      if (session) {
        for (let from = 0; from < chunk.length;) {
          const end = chunk.indexOf(10, from);
          line += (end < 0 ? chunk.length : end) - from;
          if (line > limits.lineBytes) { overflow = true; return done(new Error("MIRA_BACKUP_TOO_LARGE")); }
          if (end < 0) break;
          line = 0;
          from = end + 1;
        }
      }
      hash.update(chunk); seen += chunk.length; done(null, chunk);
    } });
    await new Promise((resolve, reject) => {
      const sink = pack.entry({ name, size, mode: 0o644, mtime: new Date(0) }, (error) => (error ? reject(error) : resolve()));
      pipeline(typeof source === "string" ? createReadStream(source) : source, count, sink, { signal }).catch(reject);
    }).catch(error => {
      // tar-stream can signal premature close before pipeline returns the limit error.
      if (overflow) fail("MIRA_BACKUP_TOO_LARGE");
      throw error;
    });
    if (seen !== size) fail("MIRA_BACKUP_CHANGED");
    const sha256 = hash.digest("hex");
    if (/^data\/projects-rag\/blobs\/[a-f0-9]{64}$/u.test(name) && !name.endsWith(sha256)) fail("MIRA_BACKUP_CHANGED");
    written.push({ name, bytes: size, sha256 });
    onProgress({ files: written.length, bytes: total });
  }
  const sink = Object.freeze({
    async file(name, path) {
      const info = await lstat(path);
      if (!info.isFile()) fail("MIRA_BACKUP_PART_INVALID");
      await entry(name, info.size, path);
    },
    async data(name, body) { await entry(name, body.length, Readable.from([body])); },
  });
  try {
    const chosen = checkSelection(selection);
    for (const part of Object.values(parts)) await part.write(chosen, sink, signal);
    for (const { path, staged, size, sha256 } of captured) {
      await sink.file(path, staged);
      const archived = written.at(-1);
      if (archived.bytes !== size || archived.sha256 !== sha256) fail("MIRA_BACKUP_CHANGED");
    }
    for (const { name, path } of browser) await sink.file(`browser/${name}`, path);
    const manifest = { format: "mira-backup", version: 1, createdAt: new Date().toISOString(), appVersion, items: chosen, excluded: ["secrets", "downloadedModels"], files: written };
    await sink.data("mira-backup.json", Buffer.from(JSON.stringify(manifest, null, 1)));
    pack.finalize();
    await output;
    if (fileBytes > limits.importBytes) fail("MIRA_BACKUP_TOO_LARGE");
    return { bytes: total, files: written.length, manifest, fileBytes, sha256: fileHash.digest("hex") };
  } catch (error) {
    pack.destroy(error);
    await output.catch(() => {});
    await rm(target, { force: true });
    throw error;
  }
}
