import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { mkdir, open } from "node:fs/promises";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const LIMIT = 64 * 1024 * 1024;

// One held no-follow directory descriptor per intermediate component; each
// is registered in the admitted scope's cleanup before the next await.
const walk = async (base, parts, track, signal) => {
  let handle = base;
  for (const part of parts) {
    signal?.throwIfAborted();
    handle = await open(`/proc/self/fd/${handle.fd}/${part}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    track(handle);
  }
  return handle;
};

export const readInput = async (lease, viewName, signal) => {
  const entry = lease.manifest.inputs.find((value) => value.viewName === viewName);
  if (!entry) fail("DOCUMENT_INPUT_INVALID");
  signal?.throwIfAborted();
  // The manifest path is exactly inputs/<id>/<basename>: strip the single
  // reserved leading component once and walk the remainder under the held
  // inputs descriptor.  The viewName is logical authorization, not path
  // authority.
  const parts = entry.relativePath.split("/");
  if (parts.length < 3 || parts[0] !== "inputs" || !/^[0-9a-f]{32}$/.test(parts[1])) fail("DOCUMENT_INPUT_INVALID");
  const dirHandle = await walk(lease.inputs, parts.slice(1, -1), (handle) => lease.track(handle), signal);
  const handle = await open(`/proc/self/fd/${dirHandle.fd}/${parts.at(-1)}`, constants.O_RDONLY | constants.O_NOFOLLOW);
  lease.track(handle);
  const info = await handle.stat();
  if (!info.isFile() || info.isSymbolicLink() || info.size !== entry.bytes || info.size > LIMIT) fail("DOCUMENT_INPUT_INVALID");
  // Enforce the bound while reading on the same held descriptor.
  const bytes = Buffer.alloc(info.size);
  for (let offset = 0; offset < info.size;) {
    if (offset > LIMIT) fail("DOCUMENT_LIMIT_EXCEEDED");
    const { bytesRead } = await handle.read(bytes, offset, info.size - offset, offset);
    if (!bytesRead) fail("DOCUMENT_INPUT_INVALID");
    offset += bytesRead;
  }
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) fail("DOCUMENT_INPUT_INVALID");
  return bytes;
};

export const readInputText = async (lease, viewName, signal) => (await readInput(lease, viewName, signal)).toString("utf8");

// Valid nested output segments are owned intermediate directories: create
// the missing ones under the held outputs descriptor before the exclusive
// final file open; an existing segment is adopted, never replaced.
const ensureDir = async (base, parts, track, signal) => {
  let handle = base;
  for (const part of parts) {
    signal?.throwIfAborted();
    try {
      handle = await open(`/proc/self/fd/${handle.fd}/${part}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      try { await mkdir(`/proc/self/fd/${handle.fd}/${part}`, { mode: 0o700 }); }
      catch (mkdirError) { if (mkdirError?.code !== "EEXIST") throw mkdirError; }
      handle = await open(`/proc/self/fd/${handle.fd}/${part}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    }
    track(handle);
  }
  return handle;
};

export const writeOutput = async (lease, relativePath, bytes, mediaType, signal) => {
  bytes = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (bytes.byteLength > LIMIT) fail("DOCUMENT_LIMIT_EXCEEDED");
  const parts = String(relativePath).split("/");
  if (!parts.length || parts.some((part) => !part || part === "." || part === "..")) fail("DOCUMENT_OUTPUT_INVALID");
  signal?.throwIfAborted();
  const dirHandle = await ensureDir(lease.outputs, parts.slice(0, -1), (handle) => lease.track(handle), signal);
  const handle = await open(`/proc/self/fd/${dirHandle.fd}/${parts.at(-1)}`, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  lease.track(handle);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } catch (error) {
    // An abort after the write must not leave an untracked writer: the
    // tracked descriptor is closed by the scope's settlement.
    throw error;
  }
  return Object.freeze({ relativePath: `outputs/${parts.join("/")}`, mediaType, bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") });
};
