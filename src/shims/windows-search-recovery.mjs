// Windows setup calls this only while holding both application incarnation guards.
import { readCheckedFile } from "../lib/checked-read.mjs";
import { runCycleAChild } from './app-child-transport.mjs';
import { directoryIdentity } from './app-vendor-launch.mjs';
import { createHash } from 'node:crypto';
import { lstat, open, readFile, readdir, realpath, rename, rmdir, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, dirname } from 'node:path';

const run = (command, args, options) => runCycleAChild({command, args, ...options, registerChild() {}, settleChild() {}});
const fail = () => { throw Error('MIRA_SEARCH_BROWSER_CLEANUP_DEBT'); };
const hash = value => createHash('sha256').update(value).digest('hex');
const win = path => {
  const match = /^\/mnt\/([a-z])\/(.+)$/.exec(path);
  if (!match) fail();
  return match[1].toUpperCase() + ':\\' + match[2].replaceAll('/', '\\');
};
async function directory(path) {
  if (await realpath(path) !== path) fail();
  return open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
}
async function nativeProof(root, shell, storage) {
  if (!/^\/mnt\/[a-z]\/[^\n]+\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe$/i.test(shell)) fail();
  const host = dirname(root);
  const binary = join(host, 'mira-browser-supervisor.exe');
  const config = JSON.parse(await readFile(new URL('../../config/distribution/windows-browser.json', import.meta.url), 'utf8'));
  if (hash(await readCheckedFile(binary, await lstat(binary))) !== config.sha256) fail();
  const identity = await directoryIdentity({supervisor:binary, dataRoot:win(host), platform:'win32', runCycleAChild:run});
  // UI mode uses a non-breakaway, kill-on-close Job. Refuse any remaining
  // supervisor, unreadable Edge identity, or Edge using this search profile.
  const profile = win(join(storage,'profile')).replaceAll("'", "''");
  const script = "$ErrorActionPreference='Stop'; $p=@(Get-CimInstance Win32_Process -Filter \"Name='mira-browser-supervisor.exe' OR Name='msedge.exe'\"); foreach($i in $p){if($i.Name -eq 'mira-browser-supervisor.exe' -or !$i.CommandLine -or $i.CommandLine.IndexOf('" + profile + "',[StringComparison]::OrdinalIgnoreCase) -ge 0){exit 1}}; Write-Output 'settled'";
  const result = await run(shell, ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')], {timeout:15000});
  if (result.stdout.trim() !== 'settled') fail();
  return identity;
}

async function finishRetired(path) {
  const dir = await directory(path);
  const linked = '/proc/self/fd/' + dir.fd;
  try {
    const files = await readdir(linked);
    const allowed = new Set(['windows-request.json','owner.json','ready','result.html','output']);
    for (const file of files) {
      if (!allowed.has(file) || !(await lstat(join(linked,file))).isFile()) fail();
    }
    for (const file of files) await unlink(join(linked,file));
  } finally { await dir.close(); }
  await rmdir(path);
}

export async function recoverWindowsSearch(data, root, shell, prove = nativeProof) {
  const browser = join(data,'web-browser'), markers = join(browser,'auxiliary-containment');
  try { await lstat(markers); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const handles = [];
  const anchor = async path => { const h = await directory(path); handles.push(h); return '/proc/self/fd/' + h.fd; };
  try {
    const markerDir = await anchor(markers), names = await readdir(markerDir);
    if (!names.length) return;
    if (names.length !== 1 || !/^[a-f0-9]{32}\.debt$/.test(names[0])) fail();
    const marker = join(markerDir,names[0]), stat = await lstat(marker);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 200 || stat.uid !== (await lstat(data)).uid) fail();
    const bytes = await readCheckedFile(marker, stat,'utf8');
    const storage = join(root,'web-browser',hash(browser)), store = await anchor(storage);
    const identity = await prove(root,shell,storage);
    const expected = hash(identity + '\0' + browser);
    const debt = /^MIRA_CONTAINMENT_DEBT_V1\nroot=([0-9a-f]{64})\nnonce=[0-9a-f]{64}\n$/.exec(bytes);
    if (debt?.[1] !== expected) fail();
    const entries = await readdir(store);
    const retiredName = 'retired-' + names[0];
    const requests = entries.filter(name => name.startsWith('request-'));
    if (requests.length > 1) fail();
    if (requests.length) {
      const [name] = requests;
      if (!/^request-[a-zA-Z0-9]{6}$/.test(name)) fail();
      const dir = join(storage,name), requestDir = await anchor(dir);
      const input = join(requestDir,'windows-request.json'), info = await lstat(input);
      if (!info.isFile() || info.nlink !== 1 || info.size > 65536) fail();
      const request = JSON.parse(await readCheckedFile(input, info,'utf8'));
      for (const [key,path] of Object.entries({hostRoot:dirname(root),dataRoot:root,profile:join(storage,'profile'),ready:join(dir,'ready')})) {
        if (request[key]?.toLowerCase() !== win(path).toLowerCase()) fail();
      }
      if (![join(dir,'output'),join(dir,'result.html')].some(path => win(path).toLowerCase() === request.output?.toLowerCase())) fail();
      // Ordinary search settlement removes the private request and preserves the profile.
      // Keep the debt marker until removal completes, so a retry must prove settlement again.
      const retired = join(store,retiredName);
      try { await lstat(retired); fail(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      // DrvFS completes a directory rename once its open directory handle closes.
      await handles.pop().close();
      await rename(join(store,name),retired);
    }
    if (requests.length || entries.includes(retiredName)) await finishRetired(join(storage,retiredName));
    const again = await lstat(marker);
    if (again.ino !== stat.ino || again.dev !== stat.dev || await readCheckedFile(marker, again,'utf8') !== bytes) fail();
    await unlink(marker);
    await handles[0].sync();
  } catch (cause) { throw Error('MIRA_SEARCH_BROWSER_CLEANUP_DEBT',{cause}); }
  finally { for (const h of handles.reverse()) await h.close(); }
}
