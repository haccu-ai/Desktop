// The chat import's desktop needs (A24, A25, D18, D19, D22), created by the
// composition beside the native files and handed to `chat-import`: where the
// Downloads folder is, opening it, which of the browsers Claude's extension
// runs in are installed, and opening one of the import's fixed addresses in
// one of them. Nothing here takes a path or an address from a request: the
// folder is the system's own, and the addresses are the ones it was given.
import { randomUUID } from "node:crypto";
import { lstat, opendir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { appleHost, hostCall } from "./apple/bridge.mjs";
import { authoriseDownloads } from "./apple/folders.mjs";
import { claudeStore } from "./claude-browser.mjs";
import { encodedRequest } from "./native-files.mjs";

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const BROWSERS = new Set(["chrome", "edge", "chromium"]);

// Claude's official extension (the id in its Chrome Web Store address). Only whether its manifest file exists is
// ever asked: no account, preference, credential, address or browsing state is opened. Chrome is tried first.
const CLAUDE_EXTENSION_ID = "fcoeoabgfenejglbffodgkkbkcdhcgfn";
const LINUX_PROFILE_ROOTS = [["chrome", ".config/google-chrome"], ["chromium", ".config/chromium"], ["chromium", "snap/chromium/common/chromium"]];
const PROFILE = /^(?:Default|Profile [1-9]\d?)$/u;

const plain = async (path) => { try { return (await lstat(path)).isDirectory(); } catch { return false; } };

// Names of the real (not symlinked) sub-folders of a real folder, reading at most `limit` entries; a failure is "none".
async function plainDirs(path, limit, signal) {
  const names = [];
  try {
    if (!(await plain(path))) return names;
    let seen = 0;
    for await (const entry of await opendir(path)) {
      signal?.throwIfAborted();
      if (++seen > limit) break;
      if (entry.isDirectory()) names.push(entry.name);
    }
  } catch (error) { if (signal?.aborted) throw error; }
  return names;
}

async function hasClaudeExtension(root, signal) {
  for (const profile of (await plainDirs(root, 256, signal)).filter((name) => PROFILE.test(name))) {
    const extensions = join(root, profile, "Extensions");
    if (!(await plain(extensions))) continue;
    const extension = join(extensions, CLAUDE_EXTENSION_ID);
    for (const version of await plainDirs(extension, 8, signal)) {
      try { if ((await lstat(join(extension, version, "manifest.json"))).isFile()) return true; } catch { signal?.throwIfAborted(); }
    }
  }
  return false;
}

// `linuxDesktop` is the app's Linux desktop (app-linux-desktop.mjs); `loadWindowsDesktop` (on Windows only)
// loads the fixed `windows-import-desktop.ps1` with its supervisor.
export function createImportDesktop({ repoRoot, appProcess, linuxDesktop = appProcess?.linuxDesktop, loadWindowsDesktop = null, addresses = [], home = homedir() } = {}) {
  if (!appProcess || !linuxDesktop) fail("MIRA_IMPORT_DESKTOP_INVALID");
  const allowed = new Set(addresses);
  async function mac(kind,signal) {
    const result = await hostCall([kind], {signal});
    if (result.status !== 0) fail("MIRA_DESKTOP_HANDOFF_FAILED");
    return result;
  }
  const windows = typeof loadWindowsDesktop === "function";
  async function ask(kind, { target = "-", browser = null, signal } = {}) {
    const [supervisor, script] = await loadWindowsDesktop();
    const operationId = randomUUID();
    const bytes = await appProcess.runWindowsUiChild({ operationId, supervisor, signal, encodedCommand: encodedRequest(script, { version: 1, operationId, kind, target, browser }) });
    let reply;
    try { reply = JSON.parse(new TextDecoder().decode(bytes)); } catch { fail("MIRA_DESKTOP_HANDOFF_FAILED"); }
    if (reply?.operationId !== operationId || reply.status !== "done") fail("MIRA_DESKTOP_HANDOFF_FAILED");
    return reply;
  }
  const bundled = repoRoot && linuxDesktop.claudeBrowser?.({repoRoot,home,downloadsFolder: options => desktop.downloadsFolder(options)});
  async function setup(browsers, extensionBrowser, signal) {
    if (extensionBrowser || !await bundled?.available()) return { browsers, extensionBrowser };
    const present = await hasClaudeExtension(bundled.profile, signal);
    return { browsers: ["bundled", ...browsers], extensionBrowser: present ? "bundled" : null };
  }
  const desktop = Object.freeze({
    ...(appleHost && {authoriseDownloads}),
    // `{ path, display }`: the path MIRA reads it at, and the path as the owner's system writes it.
    async downloadsFolder({ signal } = {}) {
      if (appleHost) return {display:(await mac("downloads",signal)).display};
      if (!windows) { const path = await linuxDesktop.runLinuxDownloadsFolder({ signal }); return { path, display: path }; }
      const { path: display } = await ask("downloads-folder", { signal });
      const path = String(await appProcess.runWslPath(display, { signal })).trim();
      return { path, display };
    },
    async openFolder({ signal } = {}) {
      if (appleHost) return mac("open-downloads",signal);
      if (windows) return ask("open-downloads", { signal });
      return linuxDesktop.runLinuxOpenFile({ path: await linuxDesktop.runLinuxDownloadsFolder({ signal }), signal });
    },
    // Of Google Chrome, Microsoft Edge (Windows) and Chromium (Linux), the ones installed.
    async findBrowsers({ signal } = {}) {
      if (appleHost) return ["bundled"];
      if (windows) return (await ask("find-browsers", { signal })).browsers.filter((name) => BROWSERS.has(name));
      return Object.keys(await linuxDesktop.findLinuxBrowsers()).filter((name) => BROWSERS.has(name));
    },
    // The browsers findBrowsers returns, and the first of them (Chrome preferred) whose profile holds Claude's
    // extension manifest; null when none does or it cannot be told. Installed, not enabled, is all it can know.
    async findClaudeSetup({ signal } = {}) {
      if (appleHost) return {browsers:["bundled"],extensionBrowser:(await mac("claude-installed",signal)).installed ? "bundled" : null};
      if (windows) {
        const reply = await ask("find-browsers", { target: "claude-extension", signal });
        const browsers = (Array.isArray(reply.browsers) ? reply.browsers : []).filter((name) => BROWSERS.has(name));
        return setup(browsers, browsers.includes(reply.extensionBrowser) ? reply.extensionBrowser : null, signal);
      }
      const browsers = Object.keys(await linuxDesktop.findLinuxBrowsers()).filter((name) => BROWSERS.has(name));
      for (const [browser, relative] of LINUX_PROFILE_ROOTS) {
        if (browsers.includes(browser) && await hasClaudeExtension(join(home, relative), signal)) return { browsers, extensionBrowser: browser };
      }
      return setup(browsers, null, signal);
    },
    async resumeClaude({signal} = {}) {
      if (appleHost && allowed.has(claudeStore)) return mac("resume-claude",signal);
      if (!bundled || !allowed.has(claudeStore)) fail("MIRA_IMPORT_DESKTOP_INVALID");
      const installed = await hasClaudeExtension(bundled.profile, signal);
      await bundled.open({url:claudeStore, signal, resume:installed});
      return {opened:true};
    },
    async openInBrowser({ browser, url, signal } = {}) {
      if (appleHost) {
        if (browser !== "bundled" || url !== claudeStore || !allowed.has(url)) fail("MIRA_IMPORT_DESKTOP_INVALID");
        return mac("install-claude",signal);
      }
      if (browser === "bundled" && bundled && allowed.has(url)) return bundled.open({url,signal});
      if (!BROWSERS.has(browser) || !allowed.has(url)) fail("MIRA_IMPORT_DESKTOP_INVALID");
      if (windows) { if (browser === "chromium") fail("MIRA_IMPORT_DESKTOP_INVALID"); return ask("open-in-browser", { target: url, browser, signal }); }
      if (browser === "edge") fail("MIRA_IMPORT_DESKTOP_INVALID");
      return linuxDesktop.runLinuxOpenInBrowser({ browser, url, signal });
    },
  });
  return desktop;
}
