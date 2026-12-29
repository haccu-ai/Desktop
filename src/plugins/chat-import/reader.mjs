// Turns staged files into entries (plan section 5, `reader.mjs`): zips entry
// by entry with unzipper, a .tar.gz with tar-stream through zlib, a top-level
// JSON array one element at a time by the reader's own splitter, other JSON
// whole within its limit, and JSONL one line at a time. Every entry ends up
// as a file in the job's staging; nothing from a file that fails reaches the
// caller.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32, createGunzip } from "node:zlib";
import { checkRelativePath, inputResult, JobError } from "./job.mjs";

const OPEN = 0x5b, CLOSE = 0x5d, OBRACE = 0x7b, CBRACE = 0x7d, QUOTE = 0x22, BACKSLASH = 0x5c, COMMA = 0x2c;
const space = byte => byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
const malformed = () => new JobError("MIRA_CHAT_IMPORT_MALFORMED", "reason.damaged");
const tooLarge = () => new JobError("MIRA_CHAT_IMPORT_TOO_LARGE", "reason.tooLarge");

// Decode only complete text records. A lossy decode can turn a damaged identifier into a valid one.
const decoder = new TextDecoder("utf-8", { fatal:true, ignoreBOM:true });
function decode(bytes) {
  try { return decoder.decode(bytes); } catch { throw malformed(); }
}

// Splits a top-level JSON array read as bytes into its elements, handing each
// complete element to onElement before reading on. Tracks string, escape and
// bracket depth byte by byte; refuses an element as soon as it passes
// maxElement; anything but whitespace after the closing `]`, or a stream
// that ends inside the array, is malformed.
export async function splitJsonArray(source, { maxElement, onElement, onMalformed, signal }) {
  let state = "start", depth = 0, inString = false, escaped = false, count = 0, size = 0, parts = [], position = 0;
  const finish = async () => {
    if(size>maxElement) {size=0;parts=[];onMalformed(count++,"reason.tooLarge");return;}
    const bytes = Buffer.concat(parts, size);
    parts = []; size = 0;
    try { JSON.parse(decode(bytes)); } catch {
      if(!onMalformed) throw malformed();
      onMalformed(count++,"reason.damaged");return;
    }
    await onElement(bytes, count++);
  };
  for await (const chunk of source) {
    signal?.throwIfAborted();
    let from = 0;
    for (let i = 0; i < chunk.length; i += 1) {
      const byte = chunk[i];
      if (state === "start") {
        if (position + i < 3 && byte === [0xef, 0xbb, 0xbf][position + i]) continue;
        if (space(byte)) continue;
        if (byte !== OPEN) throw malformed();
        state = "before"; continue;
      }
      if (state === "after") { if (!space(byte)) throw malformed(); continue; }
      if (state === "before" || state === "next") {
        if (space(byte)) continue;
        if (byte === CLOSE && state === "before" && count === 0) { state = "after"; continue; }
        if (byte === CLOSE || byte === COMMA) throw malformed();
        state = "element"; from = i; depth = 0; inString = false; escaped = false;
      }
      // state === "element"
      if (inString) {
        if (escaped) escaped = false;
        else if (byte === BACKSLASH) escaped = true;
        else if (byte === QUOTE) inString = false;
        continue;
      }
      if (byte === QUOTE) { inString = true; continue; }
      if (byte === OPEN || byte === OBRACE) { depth += 1; continue; }
      if ((byte === CLOSE || byte === CBRACE) && depth > 0) { depth -= 1; continue; }
      if (depth === 0 && (byte === COMMA || byte === CLOSE)) {
        const piece = chunk.subarray(from, i);
        size += piece.length;
        if (size > maxElement && !onMalformed) throw tooLarge();
        if(size<=maxElement) parts.push(piece);
        await finish();
        state = byte === COMMA ? "next" : "after";
        continue;
      }
      if (depth === 0 && (byte === CBRACE)) throw malformed();
    }
    position += chunk.length;
    if (state === "element") {
      const piece = chunk.subarray(from);
      size += piece.length;
      if (size > maxElement && !onMalformed) throw tooLarge();
      if(size<=maxElement) parts.push(Buffer.from(piece));
    }
  }
  if (state !== "after") throw malformed();
  return count;
}

// Splits JSONL into lines, each refused as soon as it passes maxLine.
export async function splitLines(source, { maxLine, onLine, onMalformed, onTornTail, signal }) {
  let parts = [], size = 0, count = 0;
  function append(bytes) {
    if(size>maxLine||!bytes.length) return;
    size+=bytes.length;
    if(size>maxLine) {
      if(!onMalformed) throw tooLarge();
      parts=[];return;
    }
    parts.push(bytes);
  }
  const finish = async (tail = false) => {
    if(size>maxLine) {size=0;onMalformed(count++,"reason.tooLarge");return;}
    const bytes = Buffer.concat(parts, size);
    parts = []; size = 0;
    let text;
    try {
      text=decode(bytes).replace(/^\uFEFF/u,"").trim();
      if(!text) return;
      JSON.parse(text);
    } catch {
      if (!onMalformed && tail && count && await onTornTail?.(count)) return;
      if(!onMalformed) throw malformed();
      onMalformed(count++,"reason.damaged");return;
    }
    await onLine(Buffer.from(text, "utf8"), count++);
  };
  for await (const chunk of source) {
    signal?.throwIfAborted();
    let from = 0;
    for (let at = chunk.indexOf(0x0a); at >= 0; at = chunk.indexOf(0x0a, from)) {
      append(chunk.subarray(from,at));
      await finish();
      from = at + 1;
    }
    append(chunk.subarray(from));
  }
  await finish(true);
  return count;
}

async function head(path, length = 65_536) {
  const handle = await open(path, "r");
  try { const buffer = Buffer.alloc(length); const { bytesRead } = await handle.read(buffer, 0, length, 0); return buffer.subarray(0, bytesRead); }
  finally { await handle.close(); }
}

export function classify(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5)) return "zip";
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return "gzip";
  let at = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (at < bytes.length && space(bytes[at])) at += 1;
  if (bytes[at] === OPEN) return "json-array";
  if (bytes[at] === OBRACE) return "json-object";
  return "file";
}

// An archive member, kept whole beside the entries read from it, with its size and SHA-256 (O28).
const memberOf = (fields) => Object.freeze({ ...fields, async buffer() { return readFile(fields.staged); } });
const entry = (fields) => Object.freeze({ ...fields,
  async buffer() { return readFile(fields.staged); },
  async text() { return decode(await readFile(fields.staged)).replace(/^﻿/u, ""); },
  async json() { return JSON.parse(await this.text()); },
});

export function createReader({ job, resolvePublic, adapters=[], records=null }) {
  const load = name => createRequire(import.meta.url)(resolvePublic(name));
  const limits = job.limits;

  // Reads one staged file (given, or expanded from an archive) into entries.
  async function readOne(file, out, { container, archive, signal }) {
    const before = out.entries.length;
    const kind = classify(await head(file.staged));
    if(records==="ndjson" || (records==="auto" && kind!=="json-array")) return readLines(file,out,container,signal);
    if (archive && (kind === "zip" || kind === "gzip")) kind === "zip" ? await readZip(file, out, signal) : await readTarGz(file, out, signal);
    else if (kind === "json-array") {
      await splitJsonArray(createReadStream(file.staged), { maxElement: limits.elementBytes, signal,
        onMalformed:records?(index,reason)=>out.refused.push({path:file.path,container,index,reason}):null,
        onElement: async (bytes, index) => {
        out.staged.push(await job.stageBuffer(bytes));
        out.entries.push(entry({ kind: "json-element", path: file.path, container, index, staged: out.staged.at(-1), size: bytes.length }));
      } });
    } else if (kind === "json-object") await readObject(file, out, container, signal);
    else out.entries.push(entry({ kind: "file", path: file.path, container, staged: file.staged, size: file.size }));
    // Each entry from an archive member names that member; a member that gave no entry (an empty array) still has one.
    if (file.member) {
      if (out.entries.length === before) out.entries.push(entry({ kind: "file", path: file.path, container, staged: file.staged, size: file.size }));
      for (let at = before; at < out.entries.length; at += 1) out.entries[at] = Object.freeze({ ...out.entries[at], member: file.member });
    }
  }

  async function readLines(file,out,container,signal) {
    const start = out.entries.length;
    await splitLines(createReadStream(file.staged), { maxLine: limits.lineBytes, signal,
      // Only a recognised append-only transcript can admit a torn last
      // record. Never relax the archive or ordinary export readers.
      onTornTail: file.member ? null : async index => {
        for (const adapter of adapters) {
          if (!adapter.appendOnly) continue;
          const complete = out.entries.slice(start);
          if ((await adapter.recognise(complete)).length !== complete.length) continue;
          out.refused.push({path:file.path, container, index, reason:"reason.damaged"});
          return true;
        }
        return false;
      },
      onMalformed:records?(index,reason)=>out.refused.push({path:file.path,container,index,reason}):null,
      onLine:async(bytes,index)=>{
        out.staged.push(await job.stageBuffer(bytes));
        out.entries.push(entry({kind:"jsonl-line",path:file.path,container,index,staged:out.staged.at(-1),size:bytes.length}));
      }
    });
  }

  async function readObject(file, out, container, signal) {
    // JSONL when its first line is a whole JSON value and another line follows.
    const chunks = [];
    let size = 0, complete = false, jsonl = false;
    for await (const chunk of createReadStream(file.staged, { signal })) {
      let start = 0;
      if (!complete) {
        const newline = chunk.indexOf(10);
        const part = newline < 0 ? chunk : chunk.subarray(0, newline);
        size += part.length;
        if (size > limits.lineBytes) { jsonl = file.size > limits.jsonBytes; break; }
        chunks.push(part);
        if (newline < 0) continue;
        try { JSON.parse(decode(Buffer.concat(chunks)).replace(/^\uFEFF/u, "")); }
        catch { break; }
        complete = true;
        start = newline + 1;
      }
      if (chunk.subarray(start).some((byte) => !space(byte))) { jsonl = true; break; }
    }
    chunks.length = 0;
    if (jsonl) return readLines(file,out,container,signal);
    if (file.size > limits.jsonBytes) throw tooLarge();
    const text = decode(await readFile(file.staged)).replace(/^\uFEFF/u, "");
    try { JSON.parse(text); } catch {
      // Do not apply the smaller line limit to a valid single JSON object.
      const newline = text.indexOf("\n");
      if (size > limits.lineBytes && newline >= 0 && text.slice(newline + 1).trim()) {
        try { JSON.parse(text.slice(0, newline)); } catch { throw malformed(); }
        throw tooLarge();
      }
      throw malformed();
    }
    out.entries.push(entry({ kind: "json", path: file.path, container, staged: file.staged, size: file.size }));
  }

  // Archive entries: refuse absolute paths, `..` parts, links and clashes.
  function admitPath(raw, seen, out, container, directory = false) {
    const path = checkRelativePath(directory ? raw.replace(/\/$/u, "") : raw);
    const lower = path?.toLowerCase();
    const clash = !path || seen.files.has(lower) || (directory ? seen.explicit?.has(lower) : seen.dirs.has(lower)) || lower.split("/").slice(0, -1).some((_, index, parts) => seen.files.has(parts.slice(0, index + 1).join("/")));
    if (clash) { out.refused.push({ path: raw, container, reason: "reason.damaged" }); return null; }
    if (directory) { (seen.explicit ??= new Set()).add(lower); seen.dirs.add(lower); }
    else seen.files.add(lower);
    lower.split("/").slice(0, -1).forEach((_, index, parts) => seen.dirs.add(parts.slice(0, index + 1).join("/")));
    return path;
  }

  async function extractTo(stream, signal, out, member) {
    const staged = job.stagePath(), hash = createHash("sha256");
    let checksum = 0, bytes = 0;
    const hashing = new Transform({ transform(chunk, _encoding, callback) {
      hash.update(chunk);
      if (member) { checksum = crc32(chunk, checksum); bytes += chunk.length; }
      callback(null, chunk);
    } });
    try {
      await pipeline(stream, job.expandedLimit(out, tooLarge), hashing, createWriteStream(staged, { flags: "wx" }), { signal });
      if (member && (bytes !== member.uncompressedSize || checksum !== member.crc32)) throw malformed();
    }
    catch (error) { await rm(staged, { force: true }); throw error; }
    return { staged, sha256: hash.digest("hex") };
  }

  async function readZip(file, out, signal) {
    const unzipper = load("unzipper");
    let directory;
    try { directory = await unzipper.Open.file(file.staged); } catch { throw malformed(); }
    job.admitMembers(out, directory.files.length, tooLarge);
    const seen = { files: new Set(), dirs: new Set() };
    for (const item of directory.files) {
      signal?.throwIfAborted();
      const mode = (item.externalFileAttributes >>> 16) & 0o170000;
      if (item.type === "Directory" && mode !== 0o120000) {
        admitPath(item.path, seen, out, file.path, true);
        continue;
      }
      if (mode === 0o120000 || item.type !== "File") { out.refused.push({ path: item.path, container: file.path, reason: "reason.damaged" }); continue; }
      const path = admitPath(item.path, seen, out, file.path);
      if (!path) continue;
      let extracted;
      try { extracted = await extractTo(item.stream(), signal, out, item); }
      catch (error) { if (error instanceof JobError) throw error; throw malformed(); }
      const { staged, sha256 } = extracted;
      out.staged.push(staged);
      out.pending.push({ path, staged, sha256 });
    }
    await readMembers(file, out, signal);
  }

  async function readMembers(file, out, signal) {
    const pending = out.pending.splice(0);
    const root = pending.find((item) => item.path === "mira-backup.json");
    let backup = false;
    if (root && await job.size(root.staged) <= limits.jsonBytes) {
      const value = JSON.parse(decode(await readFile(root.staged)));
      backup = value?.format === "mira-backup" && value.version === 1 && Array.isArray(value.files);
    }
    if (backup && out.refused.length) throw malformed();
    const opaque = new Set(backup ? [] : adapters.flatMap(a=>a.payloadPaths?.(pending.map(item=>item.path))??[]));
    for (const { path, staged, sha256 } of pending) {
      signal?.throwIfAborted();
      const size = await job.size(staged), container = file.path;
      const member = memberOf({ path, container, staged, size, sha256 });
      if (opaque.has(path) || (backup && path !== root.path && !path.startsWith("browser/chats/"))) {
        out.entries.push(entry({ kind: "file", path, container, staged, size, member }));
      } else await readOne({ path, staged, size, member }, out, { container, archive: false, signal });
    }
  }

  async function readTarGz(file, out, signal) {
    const tar = load("tar-stream");
    const extract = tar.extract();
    const seen = { files: new Set(), dirs: new Set() };
    let failure = null;
    const done = new Promise((resolve, reject) => { extract.on("finish", resolve); extract.on("error", reject); });
    done.catch(() => {});
    extract.on("entry", (header, stream, next) => {
      const handle = async () => {
        job.admitMembers(out, 1, tooLarge);
        const directory = header.type === "directory";
        const path = directory || header.type === "file" ? admitPath(header.name, seen, out, file.path, directory) : null;
        if (!path || directory) {
          if (!directory && header.type !== "file") out.refused.push({ path: header.name, container: file.path, reason: "reason.damaged" });
          await pipeline(stream, job.expandedLimit(out, tooLarge), async chunks => {
            for await (const chunk of chunks) signal?.throwIfAborted();
          }, { signal });
          return;
        }
        const { staged, sha256 } = await extractTo(stream, signal, out);
        out.staged.push(staged);
        out.pending.push({ path, staged, sha256 });
      };
      handle().then(() => next(), error => { failure = error; stream.resume(); extract.destroy(error); });
    });
    try { await pipeline(createReadStream(file.staged), createGunzip(), extract, { signal }); await done; }
    catch (error) { throw failure ?? (error instanceof JobError ? error : malformed()); }
    await readMembers(file, out, signal);
  }

  // Reads every given file; a file that fails discards everything staged from
  // it and is listed with its reason, and the rest go ahead.
  async function readFiles(files, { signal } = {}) {
    const entries = [], refused = [];
    for (const [inputIndex, file] of files.entries()) {
      signal?.throwIfAborted();
      const cached = job.scanOf(file);
      const out = cached ?? { entries: [], refused: [], staged: [], pending: [], bytes: 0, members: 0 };
      try {
        if (!cached) {
          await readOne(file, out, { container: null, archive: true, signal });
          job.remember(file, out);
        }
        for (const item of out.entries) entries.push(Object.freeze({ ...item, inputIndex, inputHash: file.sha256 }));
        for (const item of out.refused) refused.push(inputResult(inputIndex, { ...item }));
      } catch (error) {
        await Promise.all(out.staged.map(path => rm(path, { force: true })));
        if (signal?.aborted) throw error;
        refused.push(inputResult(inputIndex, { path: file.path, container: null, reason: error instanceof JobError ? error.reason : "reason.damaged" }));
      }
    }
    return { entries, refused };
  }

  return Object.freeze({ readFiles });
}
