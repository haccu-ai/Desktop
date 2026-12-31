// Retained Legacy14909a app-window mechanics, rebound to the current root.
// Chromium owns rendering/profile persistence; this adapter owns only its child.
import { observeBrowser } from './browser-diagnostics.mjs';
import { readCheckedFile } from "../lib/checked-read.mjs";
import { readFile, mkdtemp, rm, writeFile, stat, access, mkdir, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { resolvePrimaryWorkArea, fitFirstRunSize, centerFirstRunPosition } from './display-bounds.mjs';
import { decodeGeometry } from './app-shell.mjs';
// Exterior first-launch size (#644), as saved by WSLg Chromium at 1:1.
export const FIRST_RUN_WIDTH = 1126;
export const FIRST_RUN_HEIGHT = 1299;
// Logical title bar of native Linux desktops (Cinnamon), outside the requested size.
const LINUX_TITLEBAR = 32;

// Once the page has recorded a valid window, the user owns its size and place.
async function windowAlreadyRecorded(dataRoot) {
  try {
    const path = join(dataRoot, 'browser-window.json');
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) return false;
    const { x, y, width, height } = JSON.parse(await readCheckedFile(path, info, 'utf8'));
    return decodeGeometry({ x, y, width, height }) !== null;
  } catch { return false; }
}
export async function resolveDesktopBrowser() {
  // Desktop and search share the packaged runtime, never a browser found on PATH.
  const binary = process.env.MIRA_BROWSER_EXECUTABLE
    ? resolve(process.env.MIRA_BROWSER_EXECUTABLE)
    : fileURLToPath(new URL('../../browser/chromium', import.meta.url));
  try {
    if (!(await stat(binary)).isFile()) throw Error('not a file');
    await access(binary, constants.X_OK);
  } catch (cause) {
    throw Error('MIRA_BROWSER_UNAVAILABLE: use --no-browser and the displayed local URL.', { cause });
  }
  return binary;
}
// #882: these Linux GL builds can spin in NVIDIA's command worker during
// a Chromium frame copy. Keep GPU compositing; never change the host or inference.
export async function desktopGraphicsEnvironment(env, read = readFile) {
  if (process.platform !== 'linux' || env.MIRA_WINDOWS_BROWSER_HOST) return;
  let version;
  try { version = (await read('/sys/module/nvidia/version', 'utf8')).trim(); }
  catch { return; }
  if (version === '595.112.07' || version === '595.112.13') {
    return { ...env, __GL_THREADED_OPTIMIZATIONS: '0' };
  }
}

// Only the live app-window child is eligible to parent native file pickers.
// Never infer ownership from a browser name or a page title.
// Scope window decorations to the WSLg app child, not search or the user's desktop.
async function windowEnvironment(args) {
  if (!process.env.MIRA_WINDOWS_BROWSER_HOST) return { env: await desktopGraphicsEnvironment(process.env) };
  if (process.env.MIRA_WINDOWS_DARK === '1') args.push('--force-dark-mode');
  const { XDG_RUNTIME_DIR, WAYLAND_DISPLAY } = process.env;
  if (!XDG_RUNTIME_DIR || !WAYLAND_DISPLAY ||
      !(await stat(join(XDG_RUNTIME_DIR, WAYLAND_DISPLAY)).catch(() => null))?.isSocket()) return {};
  const dir = await mkdtemp('/tmp/haccu-frame-');
  const cleanup = () => rm(dir, { recursive: true, force: true }).catch(() => {});
  try {
    const layout = ':minimize,maximize,close';
    for (const gtk of ['gtk-3.0', 'gtk-4.0']) {
      await mkdir(join(dir, gtk));
      await writeFile(join(dir, gtk, 'settings.ini'), `[Settings]\ngtk-decoration-layout=${layout}\n`);
    }
    const settings = join(dir, 'glib-2.0', 'settings');
    await mkdir(settings, { recursive: true });
    await writeFile(join(settings, 'keyfile'), `[org/gnome/desktop/wm/preferences]\nbutton-layout='${layout}'\n`);
    args.push('--ozone-platform=wayland');
    return { env: { ...process.env, XDG_CONFIG_HOME: dir, GSETTINGS_BACKEND: 'keyfile' }, cleanup };
  } catch (error) { await cleanup(); throw error; }
}

let desktopChild;
export function desktopWindowPid() {
  if (desktopChild?.exitCode === null && desktopChild.signalCode === null) return desktopChild.pid;
}
export async function openDesktopWindow(url, dataRoot, assertStarting, pickInput) {
  const binary = await resolveDesktopBrowser();
  const profile = join(dataRoot, 'browser-profile');
  await mkdir(profile, { recursive: true, mode: 0o700 });
  const info = await lstat(profile);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid()) throw Error('MIRA_BROWSER_PROFILE_UNSAFE');
  // Chromium stores log-base-1.2 zoom in its Default partition. Seed only
  // a new app profile; Chromium owns subsequent defaults and per-site zoom.
  const initial = join(profile, 'Default');
  if (await mkdir(initial, { recursive: true, mode: 0o700 })) {
    const factor = process.env.MIRA_WINDOWS_BROWSER_HOST ? 1.10 : 0.90;
    const partition = { default_zoom_level: { x: Math.log(factor) / Math.log(1.2) } };
    await writeFile(join(initial, 'Preferences'), JSON.stringify({ partition }), { flag: 'wx', mode: 0o600 });
  }
  const args = [`--app=${url}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--disable-session-crashed-bubble'];
  if (process.platform === "linux") args.push("--class=Haccu-desktop");
  if (!(await windowAlreadyRecorded(dataRoot))) {
    const workArea = await resolvePrimaryWorkArea().catch(() => null);
    const frame = process.platform === 'linux' && !process.env.MIRA_WINDOWS_BROWSER_HOST ? LINUX_TITLEBAR : 0;
    const size = fitFirstRunSize({ width: FIRST_RUN_WIDTH, height: FIRST_RUN_HEIGHT }, workArea, { frame });
    args.push(`--window-size=${size.width},${size.height}`);
    const position = centerFirstRunPosition(size, workArea, { frame });
    if (position) args.push(`--window-position=${position.x},${position.y}`);
  }
  const bridge = pickInput && await import('./windows-browser-picker.mjs');
  const { env, cleanup } = await windowEnvironment(args);
  if (bridge) args.push('--remote-debugging-pipe');
  let child;
  try {
    assertStarting?.();
    child = spawn(binary, args, { stdio: bridge ? ['ignore','ignore','pipe','pipe','pipe'] : ['ignore','ignore','pipe'], shell: false, env });
    if (cleanup) child.once('close', cleanup);
  } catch (error) { await cleanup?.(); throw error; }
  const symptoms = observeBrowser(child.stderr);
  const closed = once(child, 'close'); closed.catch(() => {});
  await once(child, 'spawn');
  desktopChild = child;
  if (bridge) bridge.connectPicker(child, url, pickInput);
  child.once('close', () => { if (desktopChild === child) desktopChild = undefined; });
  return { child, closed, symptoms };
}
