// Linux and WSL: consume the regular file the caller checked, not a new
// lookup after validation. Parent confinement and write policy stay with callers.
import { constants, closeSync, fstatSync, openSync, readSync } from "node:fs";
import { open } from "node:fs/promises";

const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
function changed() { throw new Error("MIRA_CHECKED_FILE_CHANGED"); }
function bufferFor(size) {
  // Preserve the fs.readFile ceiling for oversized/sparse files.
  if (!Number.isSafeInteger(size) || size < 0 || size > 0x7fffffff) changed();
  return Buffer.alloc(size);
}
function verify(expected, actual) {
  if (!expected.isFile() || !actual.isFile()) changed();
  for (const key of ["dev", "ino", "mode", "uid", "gid", "nlink", "size", "mtimeMs", "ctimeMs"]) {
    if (expected[key] !== actual[key]) changed();
  }
}

export async function readCheckedFile(path, expected, encoding, signal) {
  signal?.throwIfAborted();
  if (!expected.isFile()) changed();
  const file = await open(path, flags);
  try {
    verify(expected, await file.stat());
    // Never read past a caller's size check, even if the file grows.
    const bytes = bufferFor(expected.size);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, Math.min(524288, bytes.length - offset), offset);
      if (!bytesRead) changed();
      offset += bytesRead;
    }
    signal?.throwIfAborted();
    verify(expected, await file.stat());
    return encoding ? bytes.toString(encoding) : bytes;
  } finally { await file.close(); }
}

// The vendor manifest resolver is synchronous and reads installed metadata.
export function readCheckedFileSync(path, expected) {
  if (!expected.isFile()) changed();
  const fd = openSync(path, flags);
  try {
    verify(expected, fstatSync(fd));
    const bytes = bufferFor(expected.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) changed();
      offset += count;
    }
    verify(expected, fstatSync(fd));
    return bytes;
  } finally { closeSync(fd); }
}
