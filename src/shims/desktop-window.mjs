// Retained Legacy14909a app-window mechanics, rebound to the current root.
// Chromium owns rendering/profile persistence; this adapter owns only its child.
import { access, mkdir, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { resolvePrimaryWorkArea, fitFirstRunSize } from './display-bounds.mjs';
// 34-navigation.css default sidebar + 00-tokens.css right pane + frame
// and scrollbar allowance. Keep Launch-DesktopRuntime.ps1 in step.
const NATURAL_WIDTH = 288 + 900 + 32;
const NATURAL_HEIGHT = 850;
export async function resolveDesktopBrowser() {
  const names = ['chromium', 'chromium-browser', 'google-chrome-stable', 'google-chrome', 'microsoft-edge-stable', 'microsoft-edge'];
  const candidates = process.env.MIRA_BROWSER_EXECUTABLE ? [resolve(process.env.MIRA_BROWSER_EXECUTABLE)] : (process.env.PATH || '').split(delimiter).filter(Boolean).flatMap(dir => names.map(name => join(dir, name)));
  if (!process.env.MIRA_BROWSER_EXECUTABLE) candidates.push(fileURLToPath(new URL('../../browser/chromium', import.meta.url)));
  let binary;
  for (const path of candidates) { try { await access(path, constants.X_OK); binary = path; break; } catch {} }
  if (!binary) throw Error('MIRA_BROWSER_UNAVAILABLE: install Chromium, Chrome or Edge, or use --no-browser and the displayed local URL.');
  return binary;
}
// Only the live app-window child is eligible to parent native file pickers.
// Never infer ownership from a browser name or a page title.
let desktopChild;
export function desktopWindowPid() {
  if (desktopChild?.exitCode === null && desktopChild.signalCode === null) return desktopChild.pid;
}
export async function openDesktopWindow(url, dataRoot, assertStarting) {
  const binary = await resolveDesktopBrowser();
  const profile = join(dataRoot, 'browser-profile');
  await mkdir(profile, { recursive: true, mode: 0o700 });
  const info = await lstat(profile);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid()) throw Error('MIRA_BROWSER_PROFILE_UNSAFE');
  const workArea = await resolvePrimaryWorkArea().catch(() => null);
  const { width, height } = fitFirstRunSize({ width: NATURAL_WIDTH, height: NATURAL_HEIGHT }, workArea);
  const args = [`--app=${url}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--disable-session-crashed-bubble', `--window-size=${width},${height}`];
  if (Number.isInteger(workArea?.x) && Number.isInteger(workArea?.y) && workArea.width > 0 && workArea.height > 0) {
    const x = workArea.x + Math.floor((workArea.width - width) / 2);
    const y = workArea.y + Math.floor((workArea.height - height) / 2);
    args.push(`--window-position=${x},${y}`);
  }
  assertStarting?.();
  const child = spawn(binary, args, { stdio: 'ignore', shell: false });
  const closed = once(child, 'close'); closed.catch(() => {});
  await once(child, 'spawn');
  desktopChild = child;
  child.once('close', () => { if (desktopChild === child) desktopChild = undefined; });
  return { child, closed };
}
