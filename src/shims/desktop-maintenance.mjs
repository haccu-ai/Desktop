#!/usr/bin/env node
// S-DIST bridge: existing AppProcess admission and native group supervision.
// Hold mode serves confirmed erasure; install mode owns one fixed Bash installer.
import { mkdir, readdir, lstat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { finished } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { AppProcess } from './app-process.mjs';
import { closeControlInput } from './app-child-transport.mjs';
import { readAuxiliarySupervisorProtocol } from './auxiliary-supervisor.mjs';

const [data, program, mode, ...extra] = process.argv.slice(2), installing = mode === '--install';
if (!data || !program || extra.length || (mode !== undefined && !installing)) throw Error('MIRA_MAINTENANCE_ARGUMENT_INVALID');
const dataRoot = resolve(data), repoRoot = resolve(program);
const supervisor = join(repoRoot, 'build/phase2-supervisor/bin/mira-process-supervisor');
const app = new AppProcess({ dataRoot, repoRoot, llamaPort: 0, supervisor });
let inputClosed = false, releaseInput, monitor, stopping = false, physicallySettled = true, outputClosed = false;
const closedInput = new Promise(done => { releaseInput = done; });
// A lost Windows caller cannot release admission around a surviving installer.
// The Linux installer mode owns its child until the native group is joined.
if (!installing) {
  process.stdin.on('end', () => { inputClosed = true; app.cancel(); releaseInput(); });
  process.stdin.on('error', error => { console.error(error.message); inputClosed = true; app.cancel(); releaseInput(); });
  process.stdin.resume();
}
process.stdout.on('error', () => { outputClosed = true; });
process.stderr.on('error', () => {}); // A disconnected caller cannot abort physical settlement.
const stop = () => { stopping = true; if (monitor) closeControlInput(monitor); else app.cancel(); releaseInput(); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
try {
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  await app.acquire();
  // Its own legacy sentinel is already held. Retained discovery/auxiliary work
  // is not permission to replace or erase data.
  try { await lstat(join(dataRoot, 'runtime.json')); throw Error('MIRA_MAINTENANCE_DISCOVERY_RETAINED'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const auxiliary = join(dataRoot, 'auxiliary-containment');
  try { const info = await lstat(auxiliary); if (!info.isDirectory() || info.isSymbolicLink() || (await readdir(auxiliary)).length) throw Error('MIRA_AUXILIARY_CONTAINMENT_DEBT'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (inputClosed || stopping) throw Error('MIRA_MAINTENANCE_PARENT_CLOSED');
  if (!installing) {
    console.log('MIRA_MAINTENANCE_READY');
    await closedInput;
  } else {
    const stage = resolve(repoRoot, '../..');
    if (!/^\/var\/tmp\/mira-package\.[A-Za-z0-9]{8}$/.test(stage)) throw Error('MIRA_MAINTENANCE_STAGE_INVALID');
    await app.createMarker();
    if (stopping) throw Error('MIRA_MAINTENANCE_CANCELLED');
    const log = createWriteStream(join(stage, 'install-output.log'), { flags: 'wx', mode: 0o600 });
    let captureError;
    const logDone = finished(log).catch(error => { captureError = error; });
    physicallySettled = false;
    try {
      monitor = spawn(supervisor, ['--auxiliary', '--owner-pid', String(process.pid),
        '--containment-marker', app.markerPath, '--containment-root', app.legacyDigest,
        '--containment-nonce', app.markerNonce, '--', '/bin/bash', join(stage, 'install.sh'), repoRoot, join(stage, 'package.deb')],
      { stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    } catch (error) { physicallySettled = true; log.end(); await logDone; throw error; }
    const monitorClosed = new Promise(done => monitor.once('close', (code, signal) => done({ code, signal })));
    const protocol = readAuxiliarySupervisorProtocol(monitor);
    // A failed monitor cannot supply settlement. Close our readers so an
    // unproved descendant holding a pipe cannot turn debt into an endless wait.
    monitor.once('exit', (code, signal) => { if (code !== 0 || signal !== null) { monitor.stdout.destroy(); monitor.stderr.destroy(); } });
    monitor.stdin.on('error', () => {});
    monitor.stdout.on('data', bytes => { if (!captureError) log.write(bytes); });
    monitor.stderr.pipe(log, { end: false });
    log.on('error', () => { monitor.stderr.resume(); });
    monitor.stderr.on('data', bytes => { if (!outputClosed) process.stdout.write(bytes); });
    if (stopping) closeControlInput(monitor);
    const [handshake, receipt, outcome] = await Promise.allSettled([protocol.handshake, protocol.receipt, monitorClosed]);
    log.end(); await logDone;
    if (handshake.status !== 'fulfilled' || receipt.status !== 'fulfilled' || outcome.status !== 'fulfilled' || outcome.value.code !== 0 || outcome.value.signal !== null) throw Error('MIRA_MAINTENANCE_CLEANUP_DEBT');
    physicallySettled = true;
    if (!outputClosed) console.log(JSON.stringify(receipt.value));
    if (captureError) throw captureError;
    if (stopping || receipt.value.stopped || receipt.value.exitCode !== 0 || receipt.value.signal !== null) throw Error(`MIRA_INSTALL_FAILED exit=${receipt.value.exitCode} signal=${receipt.value.signal}`);
  }
} catch (error) {
  console.error(error.code || error.message); process.exitCode = physicallySettled ? 1 : 2;
} finally {
  try { await app.releaseIncarnation({ clean: physicallySettled }); }
  catch (error) { console.error(error.code || error.message); process.exitCode = 2; app.lease?.unref(); }
  // Reserve3 for an observed failed operation whose physical ownership joined;
  // Node's default unexpected exit1 must never authorize stage deletion.
  if (installing && process.exitCode === 1) process.exitCode = 3;
  process.stdin.pause();
  process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop);
}
