#!/usr/bin/env node
// S-APP desktop entry: existing incarnation + retained distribution/browser
// mechanics only. No model, Pi, tool, transcript or package policy lives here.
import { watch } from 'node:fs';
import { mkdir, lstat, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { atomicReplaceFile } from './lib/atomic-file.mjs';
import { discoverDesktop } from './shims/desktop-discovery.mjs';
import * as installation from './shims/linux-install-choice.mjs';
import { openDesktopWindow } from './shims/desktop-window.mjs';
import { startStartupSplash } from './shims/startup-splash.mjs';

const launcherPath = fileURLToPath(import.meta.url), repoRoot = resolve(dirname(launcherPath), '..');
const dataRoot = resolve(process.env.MIRA_DATA_ROOT || process.env.LOCAL_LLM_DATA_DIR || join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'local-llm-desktop'));
const noBrowser = process.argv.includes('--no-browser');
let app, window, stopping, incarnationId, failed = false, splash;
const closeSplash = () => { splash?.close(); splash = null; };
const startup = new AbortController();
// File > Exit has already been acknowledged. Ask only our own window to
// close, without waiting for model retirement. stop() still joins both.
let exitNotice;
function onDesktopExit(id) {
  if (window && window.child.exitCode === null && window.child.signalCode === null) {
    window.child.kill('SIGTERM');
  } else if (noBrowser && process.env.MIRA_WINDOWS_BROWSER_DATA_ROOT) {
    const path = join(process.env.MIRA_WINDOWS_BROWSER_DATA_ROOT, 'logs', 'exit-' + id);
    exitNotice = writeFile(path, '', { flag:'wx', mode:0o600 }).then(() => path).catch(() => {});
  }
}
async function stop() {
  startup.abort(Error('MIRA_DESKTOP_STOP'));
  return stopping ??= (async () => {
    if (running && window && !noBrowser) splash = startStartupSplash({ noBrowser, closing:true });
    let cleanupError;
    try { await app?.stop(); } catch (error) { cleanupError = error; }
    if (window && window.child.exitCode === null && window.child.signalCode === null) {
      if (!window.child.killed) window.child.kill('SIGTERM');
      let timer, settled;
      try { settled = await Promise.race([window.closed.then(() => true), new Promise(done => { timer = setTimeout(() => done(false), 5000); timer.unref(); })]); }
      finally { clearTimeout(timer); }
      if (!settled) { window.child.kill('SIGKILL'); await window.closed; cleanupError ??= Error('MIRA_BROWSER_STOP_TIMEOUT'); }
    }
    if (app) {
      let receipt;
      try { receipt = JSON.parse(await readFile(join(dataRoot, 'runtime.json'), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (receipt) {
        if (receipt.pid !== process.pid || receipt.incarnationId !== incarnationId) throw Error('MIRA_DESKTOP_DISCOVERY_CHANGED');
        await rm(join(dataRoot, 'runtime.json'));
      }
    }
    if (cleanupError) throw cleanupError;
  })();
}
// While startup owns pending writes or a window handoff, let its continuation
// settle those resources before the single cleanup pass takes ownership.
let running = false;
let activation;
function listenForActivation() {
  if (noBrowser || process.env.MIRA_DESKTOP_LOCK_FD !== '9') return;
  let pending = false;
  try {
    activation = watch('/proc/self/fd/9', { persistent: false }, () => {
      if (pending || !running || startup.signal.aborted) return;
      pending = true;
      void app.app.runLinuxRestoreFocus({signal:startup.signal}).finally(() => { pending = false; });
    });
    activation.on('error', () => activation.close());
  } catch { /* The window and launch lock still work without file notifications. */ }
}
const reported = new Set();
function reportFailure(error) {
  failed = true;
  process.exitCode = 1;
  if (reported.has(error)) return;
  // Nested errors can carry file names or provider data. Emit only diagnostic
  // identifiers; main records the responsible owner even for free-text errors.
  const pending = [error];
  while (pending.length) {
    const cause = pending.pop();
    if (!cause || reported.has(cause)) continue;
    reported.add(cause);
    const code = cause.code || cause.message;
    if (typeof code === "string" && /^(?:MIRA_|PI_|LOCAL_MODEL_|APP_SHELL_|LLAMA_|PHASE[0-9]_|E)[A-Z_0-9]{1,80}$/.test(code)) console.error(code);
    else if (cause === error) console.error("MIRA_DESKTOP_FAILED");
    if (Array.isArray(cause.cleanupErrors)) pending.push(...cause.cleanupErrors);
    if (cause instanceof AggregateError) pending.push(...cause.errors);
  }
}
const signal = () => {
  if (!running) closeSplash();
  startup.abort(Error('MIRA_DESKTOP_STOP'));
  if (running) stop().catch(reportFailure);
};
process.on('SIGTERM', signal); process.on('SIGINT', signal);
try {
  if (process.argv.slice(2).some(arg => arg !== '--no-browser')) throw Error('MIRA_LAUNCH_ARGUMENT_INVALID');
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  const info = await lstat(dataRoot);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid()) throw Error('MIRA_DATA_ROOT_UNSAFE');
  if (info.mode & 0o077) {
    installation.reportSharedDataRoot({ dataRoot, headless:noBrowser });
    throw Error('MIRA_DATA_ROOT_UNSAFE');
  }
  if (!await installation.prepareLinuxInstallation({ dataRoot, repoRoot, headless:noBrowser })) process.exit(0);
  startup.signal.throwIfAborted();
  splash = startStartupSplash({ noBrowser });
  const existing = await discoverDesktop(dataRoot, launcherPath);
  startup.signal.throwIfAborted();
  if (existing) {
    console.log(JSON.stringify({ event: 'MIRA_REUSED', uiUrl: existing.publicUrl }));
    if (!noBrowser) window = await openDesktopWindow(existing.publicUrl, dataRoot);
    startup.signal.throwIfAborted();
    closeSplash();
  } else {
    let saved;
    try { saved = JSON.parse(await readFile(join(dataRoot, 'browser-origin.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const explicit = process.env.MIRA_UI_PORT;
    const port = explicit === undefined ? saved?.port ?? 0 : Number(explicit);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('MIRA_UI_PORT_INVALID');
    const { startPhase2 } = await import('./main.mjs');
    startup.signal.throwIfAborted();
    app = await startPhase2({ repoRoot, dataRoot, uiPort: port, openDuringModelRestore: true, desktopLauncher: true, onDesktopExit, abortSignal: startup.signal });
    incarnationId = app.host.status().incarnationId;
    const nativeClosed = app.app.childClosePromise;
    function assertStarting() {
      startup.signal.throwIfAborted();
      if (app.app.dead) throw Error('LLAMA_CHILD_EXITED');
    }
    assertStarting();
    const publicUrl = `http://127.0.0.1:${app.uiPort}`;
    await atomicReplaceFile(join(dataRoot, 'browser-origin.json'), JSON.stringify({ port: app.uiPort }) + '\n');
    assertStarting();
    await atomicReplaceFile(join(dataRoot, 'runtime.json'), JSON.stringify({ pid: process.pid, publicUrl, progressUrl: publicUrl, startedAt: new Date().toISOString(), incarnationId }) + '\n');
    assertStarting();
    console.log(JSON.stringify({ event: 'MIRA_READY', uiUrl: publicUrl }));
    if (!noBrowser) window = await openDesktopWindow(publicUrl, dataRoot, assertStarting, app.pickInput);
    closeSplash();
    assertStarting();
    running = true;
    listenForActivation();
    await (window ? Promise.race([nativeClosed, window.closed]) : nativeClosed);
    await stop();
  }
} catch (error) {
  if (!startup.signal.aborted || error !== startup.signal.reason) {
    reportFailure(error);
  }
  try { await stop(); } catch (cleanupError) {
    reportFailure(cleanupError);
  }
} finally {
  const notice = await exitNotice;
  if (notice) await rm(notice, { force:true }).catch(() => {});
  activation?.close();
  closeSplash();
  process.removeListener('SIGTERM', signal); process.removeListener('SIGINT', signal);
  if (failed) process.exitCode = 1;
}
