// Usable primary-monitor bounds for window sizing and placement. Any
// failure (missing tool, parse miss, timeout) returns null so the caller
// falls back to its existing fixed default; a capped size is strictly an
// improvement, never a requirement for launch to proceed.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { browserPresentation } from './linux-browser-presentation.mjs';

const run = promisify(execFile);

async function linuxWorkArea(runFile, scale) {
  // The packaged GDK helper sees the desktop's logical units on both
  // Wayland and X11. Prefer them over raw X output dimensions.
  try {
    const { stdout } = await runFile('/usr/bin/python3', ['-I', browserPresentation, 'work-area'], { timeout: 500 });
    const match = stdout.trim().match(/^(-?\d{1,6}) (-?\d{1,6}) ([1-9]\d{0,5}) ([1-9]\d{0,5})$/);
    if (match) return { x: Number(match[1]), y: Number(match[2]), width: Number(match[3]), height: Number(match[4]) };
  } catch {}
  const pixels = await xWorkArea(runFile);
  if (!pixels) return null;
  const factor = Number.isFinite(scale) && scale >= 1 && scale <= 8 ? scale : 1;
  return { x: Math.floor(pixels.x / factor), y: Math.floor(pixels.y / factor), width: Math.floor(pixels.width / factor), height: Math.floor(pixels.height / factor) };
}

async function xWorkArea(runFile) {
  // The active desktop may span multiple outputs. Intersect its usable
  // rectangle with the primary output, not the first connected connector.
  const [desktop, outputs] = await Promise.all([
    runFile('wmctrl', ['-d'], { timeout: 500 }).catch(() => null),
    runFile('xrandr', ['--query'], { timeout: 500 }).catch(() => null),
  ]);
  const area = desktop?.stdout.match(/^\s*\d+\s+\*.*WA:\s*(-?\d+),(-?\d+)\s+(\d+)[x,](\d+)/m);
  const monitors = [...(outputs?.stdout ?? '').matchAll(/ connected (primary )?(\d+)x(\d+)([+-]\d+)([+-]\d+)/g)];
  const monitor = monitors.find(match => match[1]) ?? monitors[0];
  if (!monitor) return area ? { x: Number(area[1]), y: Number(area[2]), width: Number(area[3]), height: Number(area[4]) } : null;
  const [, , w, h, x, y] = monitor.map(Number);
  if (area) {
    const [, left, top, width, height] = area.map(Number);
    const overlapWidth = Math.min(x + w, left + width) - Math.max(x, left);
    const overlapHeight = Math.min(y + h, top + height) - Math.max(y, top);
    if (overlapWidth > 0 && overlapHeight > 0) return { x: Math.max(x, left), y: Math.max(y, top), width: overlapWidth, height: overlapHeight };
  }
  return { x, y, width: w, height: h };
}

async function windowsWorkArea(runFile) {
  try {
    const script = 'Add-Type -AssemblyName System.Windows.Forms; $wa=[System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; [PSCustomObject]@{width=$wa.Width;height=$wa.Height} | ConvertTo-Json -Compress';
    const { stdout } = await runFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 1500 });
    const { width, height } = JSON.parse(stdout.trim());
    if (Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0) return { width, height };
  } catch {}
  return null;
}

export async function resolvePrimaryWorkArea({ platform = process.platform, runFile = run, scale = Number(process.env.GDK_SCALE) } = {}) {
  if (platform === 'linux') return linuxWorkArea(runFile, scale);
  if (platform === 'win32') return windowsWorkArea(runFile);
  return null;
}

// Scales a candidate first-run size down, keeping its aspect ratio, to fit
// inside the usable monitor area with a visible margin on every side so the
// window never lands flush with the work-area edges (some window managers
// treat an edge-to-edge request as an implicit maximise). Never grows the
// candidate. `frame` is window-manager title bar height outside the
// requested size. The saved-geometry minimum yields to the work area.
export const MARGIN = 20;
export const MIN_WIDTH = 640;
export const MIN_HEIGHT = 600;
export function fitFirstRunSize({ width, height }, workArea, { frame = 0 } = {}) {
  if (!workArea || !(workArea.width > 0) || !(workArea.height > 0)) return { width, height };
  // Scale the exterior, not just the client. Cinnamon adds its title bar;
  // Chromium under WSLg includes its own decorations in the request.
  const hard = Math.min(1, workArea.width / width, workArea.height / height);
  const margined = Math.min(1, (workArea.width - MARGIN * 2) / width, (workArea.height - MARGIN * 2) / height);
  const floor = Math.max(MIN_WIDTH / width, (MIN_HEIGHT + frame) / height);
  const scale = Math.min(hard, Math.max(margined, floor));
  return { width: Math.round(width * scale), height: Math.max(1, Math.round(height * scale) - frame) };
}

// Top-left that centres the window, including its title bar, in the work
// area. Null when the work area has no origin (Windows probe).
export function centerFirstRunPosition({ width, height }, workArea, { frame = 0 } = {}) {
  if (!Number.isInteger(workArea?.x) || !Number.isInteger(workArea?.y) || !(workArea.width > 0) || !(workArea.height > 0)) return null;
  return {
    x: workArea.x + Math.floor((workArea.width - width) / 2),
    y: workArea.y + Math.floor((workArea.height - height - frame) / 2),
  };
}
