// Fixed Chromium CLI worker. The existing native supervisor owns this entire
// process group. Chromium owns rendering, JavaScript and the persistent profile.
import { spawn } from 'node:child_process';
import { writeFile, lstat } from 'node:fs/promises';
import { once } from 'node:events';
import { captureVerifiedPage } from '../../shims/browser-verification.mjs';
const request = JSON.parse(Buffer.from(process.argv[2], 'base64url').toString('utf8'));
const { executable, profile, output, ready, url, visible } = request;
const address = URL.parse(url);
if (!executable?.startsWith('/') || !profile?.startsWith('/') || !output?.startsWith('/') || !ready?.startsWith('/') ||
    typeof visible !== 'boolean' || address?.protocol !== 'https:' || address.origin !== 'https://www.google.com' ||
    address.username || address.password || address.pathname !== '/search') throw Error('MIRA_SEARCH_BROWSER_INPUT_INVALID');
let stopping = false, child;
process.on('SIGTERM', () => { stopping = true; if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); });
const info = await lstat(profile);
if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o077)) throw Error('MIRA_SEARCH_BROWSER_PROFILE_UNSAFE');
const args = [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--disable-session-crashed-bubble'];
if (visible) args.push('--remote-debugging-pipe', `--app=${url}`);
else args.push('--headless=new', '--dump-dom', '--timeout=15000', '--virtual-time-budget=2500', url);
if (stopping) throw Error('MIRA_SEARCH_BROWSER_CANCELLED');
child = spawn(executable, args, { shell: false, stdio: visible ? ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'] });
const closed = once(child, 'close');
let bytes = 0, tooLarge = false;
const chunks = [];
child.stdout.on('data', chunk => {
  bytes += chunk.length;
  if (bytes > 5 * 1048576) { tooLarge = true; child.kill('SIGTERM'); }
  else chunks.push(chunk);
});
child.stderr.resume(); // Chromium diagnostics are not Google result content.
await once(child, 'spawn');
await writeFile(ready, 'spawned\n', { flag: 'wx', mode: 0o600 });
if (visible) {
  const html = await captureVerifiedPage({ child, expression: request.captureExpression });
  await writeFile(output, html, { flag: 'wx', mode: 0o600 });
}
const [code, signal] = await closed;
if (stopping || tooLarge || code !== 0 || signal !== null) throw Error('MIRA_SEARCH_BROWSER_RENDER_FAILED');
if (!visible) await writeFile(output, Buffer.concat(chunks), { flag: 'wx', mode: 0o600 });
