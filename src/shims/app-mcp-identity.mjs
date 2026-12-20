import { constants } from "node:fs";
import { open, lstat } from "node:fs/promises";

// A live reference prevents the kernel recycling the original inode between
// bind and the post-join identity check. Never follow a substituted symlink.
export async function pinMcpConfiguration(path, entry) {
  const pin = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = await pin.stat({ bigint: true });
    if (!actual.isFile() || actual.dev !== entry.dev || actual.ino !== entry.ino ||
        actual.ctimeNs !== entry.ctimeNs || (actual.mode & 0o777n) !== 0o600n)
      throw new Error("MIRA_MCP_CONFIGURATION_INVALID");
    return pin;
  } catch (error) {
    await pin.close();
    throw error;
  }
}

export async function verifyMcpConfiguration(record) {
  if (!record) return undefined;
  const parent = await lstat(record.parent, { bigint: true });
  const entry = await lstat(record.path, { bigint: true });
  const parentValid = parent.isDirectory() && !parent.isSymbolicLink() && parent.dev === record.parentDev && parent.ino === record.parentIno;
  const entryValid = entry.isFile() && !entry.isSymbolicLink() && (entry.mode & 0o777n) === 0o600n && entry.dev === record.dev && entry.ino === record.ino;
  if (!parentValid || !entryValid) throw new Error("MIRA_MCP_CONFIGURATION_STALE");
  return record;
}
