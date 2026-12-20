// Discover desktop registrations that explicitly accept documents. A URL
// handler alone cannot carry a generated PDF or Word attachment.
import { access, readFile, readdir, mkdir, mkdtemp, copyFile, lstat, rmdir, unlink, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { homedir } from "node:os";

import { targetIds } from "../lib/share-destinations.mjs";
export { targetIds };
const unavailable = () => new Error("This app is no longer available to receive the document.");
async function hasExecutable(entry, env) {
  const command = /^TryExec=(.+)$/m.exec(entry)?.[1]?.trim() || /^Exec=(?:"([^"]+)"|(\S+))/m.exec(entry)?.slice(1).find(Boolean);
  if (!command || (!isAbsolute(command) && command.includes("/"))) return false;
  const paths = isAbsolute(command) ? [command] : (env.PATH || "/usr/local/bin:/usr/bin:/bin").split(":").filter(isAbsolute).map(dir => join(dir,command));
  for (const path of paths) {
    try { await access(path,constants.X_OK); if ((await stat(path)).isFile()) return true; }
    catch { /* Try the remaining search path. */ }
  }
  return false;
}
export async function linuxTargets({home = homedir(), env = process.env, defaultMail} = {}) {
  const targets = new Map();
  const dirs = [env.XDG_DATA_HOME || join(home,".local/share"), ...(env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":")];
  const mail = (await defaultMail?.().catch(() => "") || "").trim();
  for (const root of dirs) {
    const dir = join(root,"Thunar/sendto");
    for (const name of await readdir(dir).catch(() => [])) {
      if (!name.endsWith(".desktop")) continue;
      const path = join(dir,name);
      const entry = (await readFile(path,"utf8").catch(() => "")).split("[Desktop Entry]")[1]?.split(/^\[/m)[0] || "";
      if (!/^Type=Application\s*$/m.test(entry) || !/^Exec=.*%[fFuU]/m.test(entry) || /^Hidden=true/m.test(entry)) continue;
      const label = /^Name=(.+)$/m.exec(entry)?.[1]?.trim().toLowerCase() || "";
      const id = targetIds.find(id => label === id || label.startsWith(id+" ") || label.endsWith(" "+id));
      if (id === "email" && mail) continue;
      if (id && !targets.has(id) && await hasExecutable(entry,env)) targets.set(id,{desktop:path});
    }
  }
  if (mail && await attachmentMailClient(mail,dirs,env) && await hasMailAccount(home)) targets.set("email",{mail:true});
  return targets;
}
// Inspect registrations only. Leave invocation to xdg-email, including
// vendor-packaged Thunderbird launchers. Never execute a desktop entry here.
async function attachmentMailClient(desktopId, dirs, env) {
  if (desktopId !== basename(desktopId) || !desktopId.endsWith(".desktop")) return false;
  for (const root of dirs) {
    const entry = (await readFile(join(root,"applications",desktopId),"utf8").catch(() => "")).split("[Desktop Entry]")[1]?.split(/^\[/m)[0];
    if (!entry) continue;
    if (!/^Type=Application\s*$/m.test(entry) || /^Hidden=true/m.test(entry) || !/^MimeType=(?:.*;)?x-scheme-handler\/mailto(?:;|\s*$)/m.test(entry)) return false;
    const exec = /^Exec=(.+)$/m.exec(entry)?.[1] || "";
    const command = /^(?:"([^"]+)"|(\S+))/.exec(exec)?.slice(1).find(Boolean);
    if (!command || !(await hasExecutable(entry,env))) return false;
    if (/^(?:thunderbird|icedove)(?:-bin)?$/.test(basename(command))) return true;
    if (desktopId === "thunderbird_thunderbird.desktop" && basename(command) === "env") {
      const snap = /^(?:\/usr\/bin\/)?env\s+(?:\w+=\S+\s+)+(\/snap\/bin\/thunderbird)(?:\s|$)/.exec(exec);
      return Boolean(snap && await hasExecutable("Exec="+snap[1],env));
    }
    return desktopId === "org.mozilla.Thunderbird.desktop" && basename(command) === "flatpak" &&
      /\srun\s+(?:--\S+\s+)*org\.mozilla\.Thunderbird(?:\s|$)/.test(exec);
  }
  return false;
}
async function hasMailAccount(home) {
  for (const dir of [join(home,".thunderbird"),join(home,".icedove"),join(home,"snap/thunderbird/common/.thunderbird"),join(home,".var/app/org.mozilla.Thunderbird/.thunderbird")]) {
    for (const name of await readdir(dir).catch(() => [])) {
      const prefs = await readFile(join(dir,name,"prefs.js"),"utf8").catch(() => "");
      if (/user_pref\("mail\.identity\.id\d+\.useremail",\s*"[^"]+@/.test(prefs)) return true;
    }
  }
  return false;
}
// Artifact storage uses the extensionless leaf "content". Only give the
// disposable copy a shell association. Never rename the source.
function desktopSourceName(fileName) {
  const name = fileName || "source";
  const visible = /^(?:\.|(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$))/iu.test(name)
    ? "source-" + name : name;
  return /\.(?:txt|md|csv|pdf|docx|xlsx|pptx|odt|ods|odp|png|jpe?g|webp|bmp|tiff?|mp3|wav|webm|m4a|ogg)$/i.test(visible)
    ? visible : visible + ".txt";
}

// Only the runtime adapter can resolve the live source lease. Never
// export, launch or rename the extensionless canonical file.
export async function revealSource({action, assertFileAction, platform, appProcess, loadWindowsUrlHost, desktop}) {
  const {path} = assertFileAction(action);
  const {signal} = action;
  if (platform === "linux") return appProcess.runLinuxOpenFile({path,signal,reveal:true});
  const [supervisor,script] = await loadWindowsUrlHost();
  const target = await appProcess.runWslPathToWindows(path,{signal,reveal:true});
  assertFileAction(action);
  return desktop("reveal-source",target,null,signal,{supervisor,script});
}

export async function sourceTarget({lease, signal, platform, appProcess, loadWindowsUrlHost, fileName, purpose}) {
  let target = lease.path, host;
  if (platform === "wsl" && loadWindowsUrlHost) {
    const [supervisor, script] = await loadWindowsUrlHost(purpose);
    host = { supervisor, script };
    lease.assertCurrent();
    target = await namedAttachment(target, desktopSourceName(fileName));
    lease.assertCurrent();
  }
  if (platform === "wsl") target = await appProcess.runWslPathToWindows(target, { signal });
  return {target, host};
}

export async function namedAttachment(path, fileName) {
  if (!fileName || fileName !== basename(fileName) || /[\\:\x00-\x1f]/.test(fileName) || fileName.startsWith(".")) throw unavailable();
  const root = process.env.MIRA_WINDOWS_BROWSER_DATA_ROOT
    ? join(process.env.MIRA_WINDOWS_BROWSER_DATA_ROOT,"share-cache")
    : join(homedir(),".cache/mira/share");
  await mkdir(root,{recursive:true,mode:0o700});
  if (!(await lstat(root)).isDirectory()) throw unavailable();
  for (const entry of await readdir(root,{withFileTypes:true})) {
    if (!entry.isDirectory() || !/^doc-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    const dir = join(root,entry.name);
    // Only expire the single-file shape created below; never sweep a tree.
    try {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.mtimeMs >= Date.now()-86400000) continue;
      const files = await readdir(dir, {withFileTypes:true});
      if (files.length > 1) continue;
      if (files.length) {
        const [file] = files;
        if (!file.isFile() || file.name.startsWith(".") || /[\\:\x00-\x1f]/.test(file.name)) continue;
        await unlink(join(dir,file.name));
      }
      await rmdir(dir);
    } catch (error) {
      if (!["ENOENT","ENOTEMPTY"].includes(error.code)) throw error;
    }
  }
  const pathOut = join(await mkdtemp(join(root,"doc-")),fileName);
  await copyFile(path,pathOut);
  return pathOut;
}

export const uncertainDesktopError = (cause) => {
  const error = Object.assign(new Error("MIRA_DESKTOP_HANDOFF_UNCERTAIN"), {
    cause,
    dispatched: true,
  });
  if (cause?.physicalSettlement instanceof Promise)
    Object.defineProperty(error, "physicalSettlement", { value: cause.physicalSettlement });
  return error;
};
// Discovery and lease checks happen before this boundary. Once a helper
// starts, a missing receipt (including timeout) cannot prove non-delivery.
export async function dispatchShare(invoke, gio = false) {
  try { return await invoke(); }
  catch (error) {
    if (error?.dispatched) throw error;
    if (!error?.physicalSettlement && [
      "MIRA_NATIVE_DIALOG_INVALID", "MIRA_NATIVE_DIALOG_SPAWN_FAILED",
      "MIRA_DESKTOP_MAIL_INVALID", "MIRA_DESKTOP_MAIL_SPAWN_FAILED",
      // GIO resolves at spawn; these two errors precede a successful spawn.
      ...(gio ? ["MIRA_DESKTOP_HANDOFF_ABORTED", "MIRA_DESKTOP_HANDOFF_FAILED"] : [])
    ].includes(error?.code ?? error?.message)) throw error;
    throw uncertainDesktopError(error);
  }
}

// Unlike an attachment target, this registration only activates an installed app.
export async function launchRegisteredApp({destination,signal,lease,shareTargets,windowsShare}) {
  if (!windowsShare || !(await shareTargets(signal)).includes(destination))
    throw Object.assign(unavailable(), {code:"MIRA_SHARE_UNAVAILABLE"});
  signal?.throwIfAborted();
  lease.assertCurrent();
  const result = await windowsShare({kind:"launch-app",destination},signal,lease);
  if (result.status !== "handed-off") throw uncertainDesktopError(unavailable());
  return {handedOff:true};
}
