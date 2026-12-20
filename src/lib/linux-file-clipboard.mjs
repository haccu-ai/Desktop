import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const READY_TIMEOUT_MS = 5000;
const OUTPUT_LIMIT = 256;

// GTK3 via python3-gi, already a package dependency. The helper owns the clipboard
// until another application replaces it, or until the parent's stdin pipe closes.
const HELPER = `
import sys, gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, Gtk, GLib
uri = sys.argv[1]
uris = (uri + "\\r\\n").encode()
gnome = ("copy\\n" + uri).encode()
TARGETS = {"text/uri-list": uris, "x-special/gnome-copied-files": gnome}
clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
owner = Gtk.Invisible()
owner.realize()
names = list(TARGETS)
for i, name in enumerate(names):
    Gtk.selection_add_target(owner, Gdk.SELECTION_CLIPBOARD, Gdk.Atom.intern(name, False), i)
def get(_widget, selection, info, _time):
    selection.set(Gdk.Atom.intern(names[info], False), 8, TARGETS[names[info]])
def hangup(*_a):
    if Gtk.main_level():
        Gtk.main_quit()
    return False
owner.connect("selection-get", get)
owner.connect("selection-clear-event", hangup)
if not Gtk.selection_owner_set(owner, Gdk.SELECTION_CLIPBOARD, Gdk.CURRENT_TIME):
    sys.exit(3)
seen = clipboard.wait_for_contents(Gdk.Atom.intern("text/uri-list", False))
if seen is None or bytes(seen.get_data()) != uris:
    sys.exit(4)
GLib.io_add_watch(0, GLib.IO_HUP | GLib.IO_ERR, hangup)
sys.stdout.write("READY\\n")
sys.stdout.flush()
Gtk.main()
`;

export function linuxFileUri(path) {
  if (typeof path !== "string" || !isAbsolute(path) || /[\0\r\n]/u.test(path))
    throw new Error("MIRA_LINUX_CLIPBOARD_PATH_INVALID");
  return pathToFileURL(path).href;
}

export function createLinuxFileClipboard({ spawn, env, parentSignal, python = "/usr/bin/python3", stat = lstat } = {}) {
  if (typeof spawn !== "function" || !env || !parentSignal)
    throw new Error("MIRA_LINUX_CLIPBOARD_DEPENDENCY_INVALID");
  let owner = null;

  const release = child => {
    if (!child) return;
    try { child.stdin?.destroy(); } catch {}
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGTERM"); } catch {}
      const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 1000);
      timer.unref?.();
      child.once("exit", () => clearTimeout(timer));
    }
  };
  const releaseOwner = () => { const old = owner; owner = null; release(old); };
  parentSignal.addEventListener?.("abort", releaseOwner, { once: true });

  async function copyLinuxFile(path, signal) {
    const uri = linuxFileUri(path);
    if (signal?.aborted || parentSignal.aborted) throw new Error("MIRA_LINUX_CLIPBOARD_ABORTED");
    let info;
    try { info = await stat(path); } catch { throw new Error("MIRA_LINUX_CLIPBOARD_FILE_MISSING"); }
    if (!info.isFile()) throw new Error("MIRA_LINUX_CLIPBOARD_FILE_MISSING");
    if (signal?.aborted || parentSignal.aborted) throw new Error("MIRA_LINUX_CLIPBOARD_ABORTED");

    // An unfocused GTK Wayland owner may read its own rejected selection.
    // Use X11/XWayland for this helper only.
    if (!env.DISPLAY) throw new Error("MIRA_LINUX_CLIPBOARD_FAILED");
    releaseOwner();
    let child;
    try {
      child = spawn(python, ["-I", "-c", HELPER, uri], {
        shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
        env: { ...env, GDK_BACKEND: "x11" },
      });
    } catch {
      throw new Error("MIRA_LINUX_CLIPBOARD_FAILED");
    }
    owner = child;
    return new Promise((resolve, reject) => {
      let out = "";
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (error) {
          if (owner === child) owner = null;
          release(child);
          reject(error);
        } else resolve(value);
      };
      const onAbort = () => finish(new Error("MIRA_LINUX_CLIPBOARD_ABORTED"));
      const timer = setTimeout(() => finish(new Error("MIRA_LINUX_CLIPBOARD_TIMEOUT")), READY_TIMEOUT_MS);
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdin?.on("error", () => {});
      child.stderr?.resume();
      child.stdout?.on("data", chunk => {
        if (out.length < OUTPUT_LIMIT) out += chunk.toString("utf8", 0, OUTPUT_LIMIT);
        if (out === "READY\n") finish(null, Object.freeze({ copied: true, uri }));
        else if (out.length >= OUTPUT_LIMIT || !"READY\n".startsWith(out))
          finish(new Error("MIRA_LINUX_CLIPBOARD_OUTPUT_INVALID"));
      });
      child.once("error", () => finish(new Error("MIRA_LINUX_CLIPBOARD_FAILED")));
      child.once("exit", code => {
        if (owner === child) owner = null;
        finish(new Error(code === 4 ? "MIRA_LINUX_CLIPBOARD_VERIFY_FAILED" : "MIRA_LINUX_CLIPBOARD_FAILED"));
      });
    });
  }
  return Object.freeze({ copyLinuxFile, release: releaseOwner });
}
