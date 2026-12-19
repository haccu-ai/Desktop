// Browser process mechanics reuse the same native group/settlement protocol as
// specialist and installer work. No browser, search or document semantics here.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, lstat, realpath, readdir } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { createAuxiliaryMarkerOps } from './auxiliary-markers.mjs';
import { readAuxiliarySupervisorProtocol } from './auxiliary-supervisor.mjs';
import { closeControlInput } from './app-child-transport.mjs';

export async function createSearchBrowserProcess({ dataRoot, supervisor, worker }) {
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  const root = await realpath(dataRoot), stat = await lstat(dataRoot);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Error('MIRA_SEARCH_BROWSER_ROOT_UNSAFE');
  const digest = createHash('sha256').update(`${root}:${stat.dev}:${stat.ino}`).digest('hex');
  const markers = createAuxiliaryMarkerOps({ dataRoot, rootDigest: () => digest });
  await markers.assertStartupClear();
  return Object.freeze({
    async run(request, signal, onSettled) {
      if (typeof onSettled !== "function") throw Error("MIRA_SEARCH_BROWSER_PROCESS_INVALID");
      signal.throwIfAborted();
      const nonce = randomBytes(32).toString('hex'), marker = await markers.create({ nonce });
      let child;
      if (signal.aborted) { onSettled({ release: () => markers.removeAfterSettled(marker) }); signal.throwIfAborted(); }
      try {
        child = spawn(supervisor, ['--auxiliary', '--owner-pid', String(process.pid),
          '--containment-marker', marker.path, '--containment-root', digest, '--containment-nonce', nonce,
          '--', process.execPath, worker, Buffer.from(JSON.stringify(request)).toString('base64url')],
        { shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (error) { onSettled({ release: () => markers.removeAfterSettled(marker) }); throw error; }
      const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
      const protocol = readAuxiliarySupervisorProtocol(child);
      child.stdin.on('error', () => {});
      let diagnostics = '';
      child.stderr.on('data', chunk => { if (diagnostics.length < 8192) diagnostics += chunk.toString('utf8').slice(0, 8192 - diagnostics.length); });
      const stop = () => closeControlInput(child);
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
      // On an invalid monitor, close readers so surviving pipes cannot invent
      // settlement or leave the caller waiting indefinitely. Marker is retained.
      child.once('exit', (code, signal) => { if (code !== 0 || signal !== null) { child.stdout.destroy(); child.stderr.destroy(); } });
      try {
        const [hello, receipt, outcome] = await Promise.allSettled([protocol.handshake, protocol.receipt, closed]);
        if (hello.status !== 'fulfilled' || receipt.status !== 'fulfilled' || outcome.status !== 'fulfilled' || outcome.value.code !== 0 || outcome.value.signal !== null) throw Error('MIRA_SEARCH_BROWSER_CLEANUP_DEBT');
        onSettled({ release: () => markers.removeAfterSettled(marker) });
        signal.throwIfAborted();
        if (receipt.value.stopped || receipt.value.exitCode !== 0 || receipt.value.signal !== null) throw new Error('MIRA_SEARCH_BROWSER_FAILED', { cause: new Error(diagnostics) });
      } finally { signal.removeEventListener('abort', stop); }
    },
  });
}

export const searchBrowserStorageRoot = (browserRoot, windowsHost, windowsDataRoot) => {
  if (!windowsHost) return browserRoot;
  if (!isAbsolute(windowsDataRoot || '')) throw Error('MIRA_SEARCH_BROWSER_DATA_ROOT_INVALID');
  return join(windowsDataRoot, 'web-browser', createHash('sha256').update(browserRoot).digest('hex'));
};

export async function assertSearchBrowserSettled(dataRoot, { final = false, windowsHost, windowsDataRoot } = {}) {
  const path = join(dataRoot, 'web-browser', 'auxiliary-containment');
  const deadline = Date.now() + 12000;
  for (;;) {
    try {
      const stat = await lstat(path);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('MIRA_SEARCH_BROWSER_CLEANUP_DEBT');
      if (!(await readdir(path)).length) {
        if (final) {
          const storage = searchBrowserStorageRoot(join(dataRoot, 'web-browser'), windowsHost, windowsDataRoot);
          if ((await readdir(storage)).some(name => /^request-/.test(name))) throw Error('MIRA_SEARCH_BROWSER_CLEANUP_DEBT');
        }
        return;
      }
    } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (Date.now() >= deadline) throw Error('MIRA_SEARCH_BROWSER_CLEANUP_DEBT');
    await new Promise(done => setTimeout(done, 50));
  }
}
