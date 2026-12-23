// The native supervisor owns both this worker and its Chromium child.
import { lstat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { basename, dirname } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { openBrowserPipe } from '../../shims/browser-verification.mjs';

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
const child = spawn(executable,[`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--disable-background-mode','--remote-debugging-pipe','--start-minimized','--app=about:blank'],
  {env,stdio:['ignore','ignore','ignore','pipe','pipe']});
const closed = once(child,'close');
const pipe = openBrowserPipe(child);
try {
  let target;
  for (let i=0;i<80 && pipe.alive() && !target;i++) {
    target=(await pipe.call('Target.getTargets')).targetInfos.find(t=>t.type==='page');
    if (!target) await delay(100);
  }
  if (!target) throw Error('Search window unavailable');
  const {targetId}=target;
  const {sessionId}=await pipe.call('Target.attachToTarget',{targetId,flatten:true});
  const {windowId}=await pipe.call('Browser.getWindowForTarget',{targetId});
  const page=(method,params)=>pipe.call(method,params,sessionId);
  const windowState=state=>pipe.call('Browser.setWindowBounds',{windowId,bounds:{windowState:state}});
  await windowState('minimized');
  while (pipe.alive()) {
    const job=await post('/next').catch(()=>null);
    if (!job || job.retire) break;
    if (!job.id) continue;
    const {query,id,maxResults}=job;
    let shown=false;
    try {
      let previous=(await page('Page.getFrameTree')).frameTree.frame.loaderId;
      const address=new URL('https://www.google.com/search');
      address.searchParams.set('q',query);
      const navigation=await page('Page.navigate',{url:address.href});
      if (navigation.errorText) throw Error('Search navigation failed');
      const expression=`(${captureExpression})(${JSON.stringify(query)},${JSON.stringify(maxResults)})`;
      const deadline=Date.now()+15000;
      while (pipe.alive()) {
        await delay(450);
        await post('/alive',id);
        if (previous && previous===(await page('Page.getFrameTree')).frameTree.frame.loaderId) continue;
        previous=null;
        const result=(await page('Runtime.evaluate',{expression,returnByValue:true}))?.result?.value;
        if (result?.results) { await post('/result',id,result); break; }
        if (result?.challenge && !shown && (await post('/challenge',id)).show) {
          await windowState('normal');
          await page('Page.bringToFront');
          await presentBrowser(child);
          shown=true;
        } else if (!shown && !result?.challenge && Date.now()>deadline) {
          await post('/result',id,{unrecognized:true}); break;
        }
      }
      if (!pipe.alive()) throw Error('Search window closed');
    } catch { await post('/result',id,{closed:true}).catch(()=>{}); }
    finally { if (shown && pipe.alive()) await windowState('minimized'); }
  }
} finally {
  if (pipe.alive()) await pipe.call('Browser.close').catch(()=>child.kill());
  pipe.close();
  await closed;
}
