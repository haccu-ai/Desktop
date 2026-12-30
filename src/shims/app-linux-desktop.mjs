import { fileURLToPath } from "node:url";
import { createClaudeBrowser } from "./claude-browser.mjs";
import { desktopWindowPid } from "./desktop-window.mjs";
import { browserPresentation } from './linux-browser-presentation.mjs';
import { linuxTargets, sendLinuxMail } from "./share-targets.mjs";
import { spawn } from "node:child_process";
import { createLinuxFileClipboard } from "../lib/linux-file-clipboard.mjs";
import { access, constants as fsConstants } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const desktopKeys = Object.freeze([
  "HOME", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS", "XDG_CONFIG_HOME", "XDG_CONFIG_DIRS",
  "XDG_DATA_HOME", "XDG_DATA_DIRS", "XDG_CURRENT_DESKTOP", "DESKTOP_SESSION",
]);

// The browsers the chat import may open a link in (D19, A25), by their fixed install paths.
const LINUX_BROWSERS = Object.freeze({ chrome: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome"], chromium: ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"] });
const executable = async (path) => { try { await access(path, fsConstants.X_OK); return true; } catch { return false; } };

export function createLinuxDesktop({ parentSignal, runCycleAChild } = {}) {
  if (!parentSignal || typeof runCycleAChild !== "function") {
    throw new Error("MIRA_LINUX_DESKTOP_DEPENDENCY_INVALID");
  }
  // xdg-utils must see the user's desktop and default-application settings.
  // Capture only public desktop context, never provider credentials or loader overrides.
  const desktopEnvironment = Object.freeze({
    PATH: "/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TZ: "UTC",
    ...Object.fromEntries(desktopKeys.filter(key => typeof process.env[key] === "string")
      .map(key => [key, process.env[key]])),
  });
  async function modelPicker({signal} = {}) {
    const args = ["--file-selection", "--title=Choose a GGUF model", "--file-filter=GGUF models | *.gguf", "--modal"];
    const options = {timeout:600000, successExitCodes:[0,1], signal};
    return attachedChooser(args, options);
  }
  async function attachedChooser(args, options) {
    const {signal} = options;
    const pid = desktopWindowPid();
    if (pid && desktopEnvironment.DISPLAY) {
      // Some Zenity builds accept --attach but use a GTK native chooser
      // without a transient hint. Give the WM an activation timestamp too.
      const parent = await runCycleAChild("/usr/bin/python3", [browserPresentation, "parent", String(pid)], {
        timeout:1500, signal, context:{env:desktopEnvironment}, errorPrefix:"MIRA_MODEL_PICKER_PARENT"
      }).catch(() => null);
      signal?.throwIfAborted();
      parentSignal.throwIfAborted();
      const match = /^([1-9]\d{0,9}) ([1-9]\d{0,9})\n$/.exec(parent?.stdout);
      if (match && Number(match[1]) <= 0xffffffff && Number(match[2]) <= 0xffffffff && pid === desktopWindowPid()) {
        args.push("--attach=" + match[1]);
        options.context = {env:{...(options.context?.env ?? desktopEnvironment), DESKTOP_STARTUP_ID:"_TIME" + match[2]}};
      }
    }
    return runCycleAChild("zenity",args,options);
  }
  const chooser = async (args, signal, errorPrefix) => {
    const env = { ...process.env };
    for (const prefix of ["ZENITY", "DIALOG"])
      for (const key of ["OK", "CANCEL", "ESC", "ERROR", "EXTRA", "TIMEOUT"])
        delete env[`${prefix}_${key}`];
    const result = await attachedChooser([...args, "--modal"], {
      timeout: 600000,
      successExitCodes: [0, 1],
      rawStdout: true,
      includeExitCode: true,
      context: { env },
      signal,
      errorPrefix,
    });
    if (result.exitCode === 1) return Object.freeze({ cancelled: true, path: null });
    let selected;
    try {
      selected = new TextDecoder("utf-8", { fatal: true }).decode(result.stdout);
    } catch {
      throw new Error(`${errorPrefix}_OUTPUT_INVALID`);
    }
    if (!selected.endsWith("\n")) throw new Error(`${errorPrefix}_OUTPUT_INVALID`);
    selected = selected.slice(0, -1);
    if (!isAbsolute(selected) || selected.includes("\0"))
      throw new Error(`${errorPrefix}_OUTPUT_INVALID`);
    return Object.freeze({ cancelled: false, path: selected });
  };
  const wslPath = async (path, direction, signal, reveal = false) => {
    if (
      typeof path !== "string" ||
      !path ||
      path.includes("\0") ||
      (direction === "-u" ? !/^[A-Za-z]:[\\/]/.test(path) : !isAbsolute(path))
    )
      throw new Error("MIRA_WSLPATH_INPUT_INVALID");
    const result = await runCycleAChild("/usr/bin/wslpath", [direction, path], {
      timeout: 30000,
      signal,
      rawStdout: true,
      includeExitCode: true,
      errorPrefix: "MIRA_WSLPATH",
      context: { env: desktopEnvironment },
    });
    let output;
    try {
      output = new TextDecoder("utf-8", { fatal: true }).decode(result.stdout);
    } catch {
      throw new Error("MIRA_WSLPATH_OUTPUT_INVALID");
    }
    if (!output.endsWith("\n") || output.slice(0, -1).includes("\n"))
      throw new Error("MIRA_WSLPATH_OUTPUT_INVALID");
    const converted = output.slice(0, -1);
    if (reveal) {
      const distro = process.env.WSL_DISTRO_NAME;
      const suffix = path.replaceAll("/", "\\");
      if (!/^[\w.-]+$/.test(distro || "") || !/\/projects-rag\/blobs\/[a-f0-9]{64}$/.test(path) ||
          !["wsl.localhost","wsl$"].some(host => converted === "\\\\" + host + "\\" + distro + suffix))
        throw new Error("MIRA_WSLPATH_OUTPUT_INVALID");
      return converted;
    }
    if (
      !converted ||
      converted.includes("\0") ||
      (direction === "-u" ? !isAbsolute(converted) : !/^[A-Za-z]:[\\/]/.test(converted))
    )
      throw new Error("MIRA_WSLPATH_OUTPUT_INVALID");
    return converted;
  };
  const singleLine = async (command, args, signal, errorPrefix, env = desktopEnvironment) => {
    const result = await runCycleAChild(command, args, {
      timeout: 10000,
      signal,
      rawStdout: true,
      context: { env },
      errorPrefix,
    });
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(result.stdout);
    } catch {
      throw new Error(`${errorPrefix}_OUTPUT_INVALID`);
    }
    if (!text.endsWith("\n") || text.slice(0, -1).includes("\n") || !text.slice(0, -1))
      throw new Error(`${errorPrefix}_OUTPUT_INVALID`);
    return text.slice(0, -1);
  };
  const mailLookup = signal => env => singleLine("/usr/bin/xdg-mime",
    ["query","default","x-scheme-handler/mailto"],signal,"MIRA_MAIL_DISCOVERY",env);
  const openDesktopItem = async (target, signal, mode = "open") => {
    await runCycleAChild("/usr/bin/python3", [browserPresentation, mode, target], {
      // GIO may pass stdout/stderr on to the browser. Wait for the helper's
      // exit status, not for the user to close the application it launched.
      timeout: 10000, context: { env: desktopEnvironment, stdio: "ignore" }, signal, errorPrefix: "MIRA_DESKTOP_HANDOFF",
    });
    return Object.freeze({ handedOff: true });
  };
  const desktopHandoff = (command, args, signal, env = desktopEnvironment, observe) => {
    if (signal?.aborted || parentSignal.aborted)
      return Promise.reject(new Error("MIRA_DESKTOP_HANDOFF_ABORTED"));
    let child;
    try {
      child = spawn(command, args, {
        shell: false,
        detached: true,
        windowsHide: true,
        stdio: "ignore",
        env,
      });
    } catch {
      return Promise.reject(new Error("MIRA_DESKTOP_HANDOFF_FAILED"));
    }
    child.unref();
    return new Promise((resolveHandoff, rejectHandoff) => {
      const cancelled = () => rejectHandoff(
        Object.assign(new Error("MIRA_DESKTOP_HANDOFF_UNCERTAIN"), { dispatched: true }),
      );
      const clear = () => signal?.removeEventListener("abort", cancelled);
      child.once("spawn", () => {
        clear();
        if (signal?.aborted) return cancelled();
        resolveHandoff(observe ? observe(child, signal) : Object.freeze({ handedOff: true }));
      });
      child.once("error", () => {
        clear();
        rejectHandoff(new Error("MIRA_DESKTOP_HANDOFF_FAILED"));
      });
      signal?.addEventListener("abort", cancelled, { once: true });
    });
  };
  const fileClipboard = createLinuxFileClipboard({ spawn, env: desktopEnvironment, parentSignal });
  return Object.freeze({
    copyLinuxFile: (path, signal) => fileClipboard.copyLinuxFile(path, signal),
    claudeBrowser: options => createClaudeBrowser({ ...options, launch: desktopHandoff }),
    shareTargets: signal => linuxTargets({mailEnv:desktopEnvironment, defaultMail:mailLookup(signal)}),
    sendDocument: (desktop,path,signal) => desktopHandoff("/usr/bin/gio",["launch",desktop,path],signal),
    runCycleAZenity: modelPicker,
    runLinuxDirectoryChooser: ({ signal } = {}) =>
      chooser(
        ["--file-selection", "--directory", "--title=Choose a location"],
        signal,
        "MIRA_DIRECTORY_CHOOSER",
      ),
    runLinuxSaveChooser: ({ fileName, signal, title = "Save export" } = {}) => {
      if (
        typeof fileName !== "string" ||
        !fileName ||
        fileName.length > 255 ||
        /[\x00-\x1f/\\<>:"|?*]/.test(fileName) ||
        [".", ".."].includes(fileName)
      )
        throw new Error("MIRA_SAVE_CHOOSER_FILENAME_INVALID");
      return chooser(
        [
          "--file-selection",
          "--save",
          "--confirm-overwrite",
          `--title=${title}`,
          `--filename=${join(homedir(), fileName)}`,
        ],
        signal,
        "MIRA_SAVE_CHOOSER",
      );
    },
    warmWindowsModel({ path, dev, ino, size }, signal) {
      const reader = fileURLToPath(new URL("./windows-model-readahead.py", import.meta.url));
      return runCycleAChild("/usr/bin/python3", [
        "-I", "-S", reader, path, String(dev), String(ino), String(size),
      ], { timeout: 180000, signal, context: { env: {} } });
    },
    runWslPath: (path, { signal } = {}) => wslPath(path, "-u", signal),
    runWslPathToWindows: (path, { signal, reveal } = {}) => wslPath(path, "-w", signal, reveal),
    // The Downloads folder (A24): xdg-user-dir's answer, or ~/Downloads when it gives none.
    async runLinuxDownloadsFolder({ signal } = {}) {
      try { const path = await singleLine("/usr/bin/xdg-user-dir", ["DOWNLOAD"], signal, "MIRA_XDG_USER_DIR"); if (isAbsolute(path)) return path; } catch (error) { if (signal?.aborted) throw error; }
      return join(homedir(), "Downloads");
    },
    // Which of the import's browsers are installed, and the path each is found at.
    async findLinuxBrowsers() {
      const found = {};
      for (const [browser, paths] of Object.entries(LINUX_BROWSERS)) for (const path of paths) if (!found[browser] && await executable(path)) found[browser] = path;
      return found;
    },
    // Opens one address in one of those browsers; the caller has already checked the address is the import's own.
    async runLinuxOpenInBrowser({ browser, url, signal } = {}) {
      const path = (await this.findLinuxBrowsers())[browser];
      if (!path || typeof url !== "string" || !/^https:\/\//u.test(url)) throw new Error("MIRA_DESKTOP_BROWSER_UNAVAILABLE");
      return desktopHandoff(path, [url], signal);
    },
    async runLinuxOpenFile({ path, signal, reveal } = {}) {
      if (!isAbsolute(path || "") || path.includes("\0"))
        throw new Error("MIRA_DESKTOP_FILE_INVALID");
      if (reveal) return openDesktopItem(path, signal, "reveal");
      let mime;
      try {
        mime = await singleLine(
          "/usr/bin/xdg-mime",
          ["query", "filetype", path],
          signal,
          "MIRA_XDG_MIME",
        );
      } catch (error) {
        if (error.message === "MIRA_XDG_MIME_OUTPUT_INVALID")
          throw new Error("MIRA_DEFAULT_APPLICATION_UNAVAILABLE");
        throw error;
      }
      if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mime))
        throw new Error("MIRA_DEFAULT_APPLICATION_UNAVAILABLE");
      let application;
      try {
        application = await singleLine(
          "/usr/bin/xdg-mime",
          ["query", "default", mime],
          signal,
          "MIRA_XDG_MIME",
        );
      } catch (error) {
        if (error.message === "MIRA_XDG_MIME_OUTPUT_INVALID")
          throw new Error("MIRA_DEFAULT_APPLICATION_UNAVAILABLE");
        throw error;
      }
      if (!application || /[\r\n]/.test(application))
        throw new Error("MIRA_DEFAULT_APPLICATION_UNAVAILABLE");
      return openDesktopItem(path, signal);
    },
    async runLinuxOpenUrl({ url, signal, onRetire } = {}) {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error("MIRA_DESKTOP_URL_INVALID");
      }
      if (
        !["http:", "https:"].includes(parsed.protocol) ||
        parsed.username ||
        parsed.password ||
        parsed.href.includes("\0")
      )
        throw new Error("MIRA_DESKTOP_URL_INVALID");
      if (!onRetire || !parsed.searchParams.get("state")) return openDesktopItem(parsed.href, signal);
      const receipt = await singleLine("/usr/bin/python3", [browserPresentation, "login", parsed.href], signal, "MIRA_DESKTOP_HANDOFF");
      if (/^[1-9]\d*:[1-9]\d*(?::[1-9]\d*)?:[a-f0-9]{64}$/.test(receipt) && !signal?.aborted) {
        let retired = false;
        onRetire(complete => {
          if (retired) return;
          retired = true;
          if (complete !== true || signal?.aborted) return;
          return runCycleAChild("/usr/bin/python3", [browserPresentation, "retire", receipt], {
            timeout: 1800, context: { env: desktopEnvironment, stdio: "ignore" },
            errorPrefix: "MIRA_FOCUS_RESTORE",
          }).catch(() => {});
        });
      }
      return Object.freeze({ handedOff: true });
    },
    // Best effort only: a missed or failed activation never surfaces to the caller.
    async runLinuxRestoreFocus({ signal } = {}) {
      const pid = desktopWindowPid();
      if (!pid) return;
      await runCycleAChild("/usr/bin/python3", [browserPresentation, "reclaim", String(pid)], {
        timeout: 3000, context: { env: desktopEnvironment }, signal, errorPrefix: "MIRA_FOCUS_RESTORE",
      }).catch(() => {});
    },
    runLinuxMail(options = {}) {
      return sendLinuxMail(options, desktopEnvironment, mailLookup(options.signal), desktopHandoff);
    },
  });
}
