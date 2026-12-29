// Optional desktop progress. EOF on the parent pipe also settles the dialog if
// the launcher itself exits before calling close().
import { spawn } from 'node:child_process';
import { release } from 'node:os';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('./startup-splash.py', import.meta.url));

export function startStartupSplash({ noBrowser, closing = false, env = process.env, platform = process.platform, kernel = release(), launch = spawn }) {
  if (!noBrowser && closing && env.MIRA_WINDOWS_BROWSER_HOST) {
    console.error('HACCU_CLOSING');
    return null;
  }
  if (noBrowser || platform !== 'linux' || !(env.DISPLAY || env.WAYLAND_DISPLAY)) return null;
  // WSLg cannot place a guest splash on the host screen reliably. The
  // Windows launcher already owns a centred, non-activating indicator.
  if (env.MIRA_WINDOWS_BROWSER_HOST || env.WSL_INTEROP || env.WSL_DISTRO_NAME || /microsoft/i.test(kernel)) return null;
  let child;
  try {
    child = launch('/usr/bin/python3', ['-I', helper, closing ? 'HACCU is closing down…' : 'HACCU is starting up…'], { stdio: ['pipe', 'ignore', 'ignore'], shell: false });
  } catch { return null; }
  // An unavailable helper or early user dismissal must never prevent startup.
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  return {
    close() {
      if (!child.stdin.writable) return;
      child.stdin.end();
    },
  };
}
