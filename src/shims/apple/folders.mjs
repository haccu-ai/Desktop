import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { hostCall } from "./bridge.mjs";

const mount = "/mnt/haccu-folders/";
const valid = id => /^[0-9A-F]{8}-(?:[0-9A-F]{4}-){3}[0-9A-F]{12}$/.test(id);
const unavailable = () => Object.assign(Error("HOST_LOCATION_INPUT_INVALID"),{code:"HOST_LOCATION_INPUT_INVALID"});

// VirtioFS can publish a successful grant after the host replies. Recheck
// only the opaque key in the synthetic root, not the picker or the user's files.
async function grantVisible(directory,key,signal) {
  for (const wait of [0,25,75,200,400,800]) {
    if (wait) await delay(wait,undefined,{signal});
    const ids = await readdir(directory);
    signal?.throwIfAborted();
    if (ids.includes(key)) return true;
  }
  return false;
}

export async function chooseHostDirectory({signal,readOnly=true}={}) {
  const result = await hostCall([readOnly ? "import-directory" : "directory"],{signal,timeout:600000});
  if (result.status !== 0) throw unavailable();
  if (result.key === "") return {cancelled:true};
  if (!valid(result.key)) throw unavailable();
  const directory = readOnly ? "/run/haccu/imports/" : mount;
  if (!await grantVisible(directory,result.key,signal)) throw unavailable();
  return {path:directory+result.key};
}

// Send only opaque capabilities. Return native names for presentation only.
export async function reconcileFolders(locations) {
  const keys = new Set();
  for (const row of locations) {
    const path = row.canonicalPath ?? row.displayPath;
    if (!path?.startsWith(mount)) continue;
    const id = path.slice(mount.length).split("/")[0];
    if (valid(id)) keys.add(id);
  }
  const result = await hostCall(["retain-directories",...keys]);
  if (result.status !== 0 || !result.labels) throw unavailable();
  // Re-enumerate after a removal or restart before releasing the policy
  // slot. A stale host directory may be absent; an extra grant is unsafe.
  if ((await readdir(mount)).some(id => !keys.has(id))) throw unavailable();
  return locations.map(row => {
    const path = row.canonicalPath ?? row.displayPath;
    if (!path?.startsWith(mount)) return row;
    const [id, ...suffix] = path.slice(mount.length).split("/");
    const label = valid(id) && result.labels[id];
    return typeof label === "string" ? { ...row, displayPath: [label,...suffix].join("/") } : row;
  });
}

// Separate ephemeral capability, not a persistent Shield location. A cancelled
// picker or denied macOS permission falls back to selecting files manually.
export async function authoriseDownloads({signal}) {
  const key = randomUUID().toUpperCase();
  const release = async () => {
    if ((await hostCall(["end-downloads",key])).status !== 0) throw unavailable();
  };
  try {
    const result = await hostCall(["permit-downloads",key],{signal,timeout:600000});
    if (result.status === 0 && result.key === key && await grantVisible("/run/haccu/imports/",key,signal))
      return {display:result.display,path:"/run/haccu/imports/"+key,release};
  } catch { /* Retire even if the native response was interrupted. */ }
  await release();
  signal?.throwIfAborted();
  return {display:""};
}
