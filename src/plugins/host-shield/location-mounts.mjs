import { readFile } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";

const invalid = (cause) => Object.assign(new Error("HOST_LOCATION_MOUNT_INVALID"), { code: "HOST_LOCATION_MOUNT_INVALID", cause });
const inside = (value, root) => { const part = relative(root, value); return part === "" || (!part.startsWith(`..${sep}`) && !isAbsolute(part)); };
const unescape = (value) => value.replace(/\\040/g, " ").replace(/\\011/g, "\t").replace(/\\012/g, "\n").replace(/\\134/g, "\\");

export function parseMountInfo(text) {
  const rows = String(text).split("\n").filter(Boolean).map((line) => {
    const fields = line.split(" "), marker = fields.indexOf("-");
    if (marker < 6 || !/^\d+$/.test(fields[0]) || !/^\d+$/.test(fields[1]) || !/^\d+:\d+$/.test(fields[2])) throw invalid();
    const root = posix.normalize(unescape(fields[3])), mountPoint = posix.normalize(unescape(fields[4]));
    if (!posix.isAbsolute(root) || !posix.isAbsolute(mountPoint)) throw invalid();
    return Object.freeze({ mountId: fields[0], parentId: fields[1], device: fields[2], root, mountPoint });
  });
  if (new Set(rows.map((row) => row.mountId)).size !== rows.length) throw invalid();
  return Object.freeze(rows.sort((a, b) => b.mountPoint.length - a.mountPoint.length));
}
export async function readMountSnapshot(file = "/proc/self/mountinfo") { try { return parseMountInfo(await readFile(file, "utf8")); } catch (error) { throw error?.code === "HOST_LOCATION_MOUNT_INVALID" ? error : invalid(error); } }
export function mountIdentity(path, mounts) {
  const absolute = resolve(path), mount = mounts?.find((row) => inside(absolute, row.mountPoint));
  if (!mount) throw invalid();
  return Object.freeze({ device: mount.device, root: mount.root, mountPoint: mount.mountPoint, filesystemPath: posix.normalize(posix.join(mount.root, relative(mount.mountPoint, absolute).split(sep).join("/"))) });
}
export function aliasesForIdentity(identity, mounts) {
  if (!identity?.device || !Array.isArray(mounts)) throw invalid();
  return Object.freeze([...new Set(mounts.filter((mount) => mount.device === identity.device && (mount.root === "/" || identity.filesystemPath === mount.root || identity.filesystemPath.startsWith(`${mount.root}/`))).map((mount) => resolve(mount.mountPoint, posix.relative(mount.root, identity.filesystemPath))))]);
}
