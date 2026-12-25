// The native supervisor owns both this worker and its Chromium child.
import { lstat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { basename, dirname } from 'node:path';
import { once } from 'node:events';
import { serveSearchPipe } from '../../shims/search-pipe.mjs';
import { hostedSearch } from '../../shims/search-session-transport.mjs';

import { presentBrowser } from '../../shims/linux-browser-presentation.mjs';
import { readCheckedFile } from '../../lib/checked-read.mjs';

const {file} = JSON.parse(Buffer.from(process.argv[2],'base64url'));
const requestInfo = await lstat(file), requestDirectory = await lstat(dirname(file));
if (basename(file) !== 'session.json' || !requestInfo.isFile() || requestInfo.uid !== process.getuid() || (requestInfo.mode & 0o077) || requestInfo.size > 1048576 ||
    !requestDirectory.isDirectory() || requestDirectory.uid !== process.getuid() || (requestDirectory.mode & 0o077)) throw Error('Invalid search request');
const {url,profile,executable,captureExpression,login,accountOrigin} = JSON.parse(await readCheckedFile(file,requestInfo,'utf8'));
const env = {...process.env,HOME:dirname(profile)};
if (login) {
  if (url !== 'https://accounts.google.com/') throw Error('Invalid sign-in address');
  if (hostedSearch) {
    if (await hostedSearch(true)) await writeFile(dirname(file)+'/ready','account-return',{flag:'wx',mode:0o600});
    process.exit(0);
  }
  env.ACCESSIBILITY_ENABLED='1';
  if (!env.AT_SPI_BUS_ADDRESS && env.XDG_RUNTIME_DIR) {
    const base = env.XDG_RUNTIME_DIR+'/at-spi/bus';
    const display = /^:(\d+)(?:\.\d+)?$/.exec(env.DISPLAY ?? '');
    for (const bus of display ? [base+'_'+display[1],base] : [base]) {
      if ((await lstat(bus).catch(()=>null))?.isSocket()) {
        env.AT_SPI_BUS_ADDRESS='unix:path='+bus;
        break;
      }
    }
  }
  // WSLg can provide a display without a desktop accessibility bus. Give
  // Chromium and its observer one session, scoped to the supervised login.
  if (!env.AT_SPI_BUS_ADDRESS && !env.DBUS_SESSION_BUS_ADDRESS) {
    const session = spawn('/usr/bin/dbus-run-session',
      ['--', process.execPath, process.argv[1], process.argv[2]], {env,stdio:'ignore'});
    const [status] = await once(session,'close');
    process.exit(status === 0 ? 0 : 1);
  }
  const browser = spawn(executable,[`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--disable-background-mode','--force-renderer-accessibility','--new-window',url],
    {env,stdio:'ignore'});
  const closed = once(browser,'close');
  const watcher = spawn('/usr/bin/python3',[fileURLToPath(new URL('./linux-login-return.py',import.meta.url)),String(browser.pid),accountOrigin],{env,stdio:'ignore'});
  watcher.on('error',()=>{}); // A missing observer cannot confirm sign-in.
  let code, presented = false;
  const finish = () => {
    if (presented && watcher.exitCode === 0 && browser.exitCode === null) browser.kill('SIGTERM');
  };
  watcher.once('exit',finish);
  try {
    try { await presentBrowser(browser); }
    catch (error) { if (browser.exitCode === null) throw error; }
    presented = true;
    finish();
    [code] = await closed;
  } finally { watcher.kill(); if (browser.exitCode === null) browser.kill(); }
  // Chromium exits normally on cancellation too. Only the owned observer
  // can confirm the account landing; never export credentials or page data.
  if (code === 0 && watcher.exitCode === 0) {
    await writeFile(dirname(file)+'/ready','account-return',{flag:'wx',mode:0o600});
  }
  process.exit(code === 0 ? 0 : 1);
}
const broker = new URL(url);
if (broker.protocol !== 'http:' || broker.hostname !== '127.0.0.1' || !broker.port || broker.username || broker.password || !/^#[a-f0-9]{64}$/.test(broker.hash)) throw Error('Invalid search broker');
async function post(path,id,body) {
  const response = await fetch(broker.origin+path,{method:'POST',redirect:'error',
    headers:{Authorization:'Bearer '+broker.hash.slice(1), ...(id ? {'X-Mira-Search':id} : {})},
    body:body && JSON.stringify(body)});
  if (!response.ok) throw Error('Search ended');
  return response.json();
}
if (hostedSearch) {
  await hostedSearch(false,post);
  process.exit(0);
}
const child = spawn(executable,[`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--disable-background-mode','--remote-debugging-pipe','--start-minimized','--app=about:blank'],
  {env,stdio:['ignore','ignore','ignore','pipe','pipe']});
await serveSearchPipe({ child, captureExpression, presentBrowser, post });
