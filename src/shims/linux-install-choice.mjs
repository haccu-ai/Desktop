import { spawnSync } from 'node:child_process';
import { readFile, realpath, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import copy from '../../config/installation-choices.json' with {type:'json'};
import { atomicReplaceFile } from '../lib/atomic-file.mjs';

const optionalRead = async file => {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return ''; }
};
function prompt(args) {
  const result = spawnSync('zenity', args, {encoding:'utf8'});
  if (result.error || ![0,1].includes(result.status)) throw Error('HACCU Desktop could not open the installation choices.');
  return result.status === 0 ? result.stdout.trim() : null;
}
export function reportSharedDataRoot({dataRoot, headless}) {
  if (headless || process.platform === 'win32') return;
  const text = 'HACCU can’t start because its data folder allows access by other users. Check the folder and its contents, then make it private before restarting HACCU.\n\n' + dataRoot;
  spawnSync('zenity', ['--error', '--no-markup', '--title=HACCU Desktop', '--width=540', '--text='+text], {encoding:'utf8'});
}
export async function prepareLinuxInstallation({dataRoot, repoRoot, headless}) {
  const record = await optionalRead('/var/lib/mira-setup/installation');
  if (!record || process.env.MIRA_WINDOWS_BROWSER_HOST) return true;
  const match = /^([0-9a-f-]{36}) (repair|update) (ask|fresh|keep) (unknown|[0-9]+)\n$/.exec(record);
  if (!match) throw Error('Invalid HACCU Desktop installation receipt.');
  const [,id, mode, choice, uid] = match;
  const receipt = join(dataRoot, '.installation-choice');
  if ((await optionalRead(receipt)).trim() === id) return true;
  // Noninteractive launches never erase user data silently unless the same
  // user already confirmed the fresh installation in the package frontend.
  const sameUser = uid === String(process.getuid());
  const existing = (await readdir(dataRoot)).some(name => name !== '.installation-choice');
  let fresh = existing && sameUser && choice === 'fresh';
  if (existing && choice !== 'keep' && !(sameUser && choice === 'fresh')) {
    if (headless) return true;
    const keep = copy[mode];
    const overwrite = copy.fresh;
    const selected = prompt(['--list','--radiolist','--title='+copy.title,'--width=540','--height=240','--column=','--column=Installation','TRUE',keep,'FALSE',overwrite]);
    if (selected === null) return false;
    fresh = selected === overwrite;
    if (fresh && prompt(['--question','--default-cancel','--title=New HACCU Desktop installation','--text='+copy.warning,'--ok-label=Start new installation','--cancel-label=Go back']) === null) return false;
  }
  if (fresh) {
    const managed = resolve(process.env.XDG_DATA_HOME || join(homedir(),'.local/share'),'local-llm-desktop');
    const origin = JSON.parse(await optionalRead(join(dataRoot,'browser-origin.json')) || 'null');
    if (dataRoot !== managed || await realpath(dataRoot) !== managed || !Number.isInteger(origin?.port) || origin.port < 1 || origin.port > 65535) throw Error('HACCU Desktop could not verify ownership of this profile. No data was removed.');
    const { AppProcess } = await import('./app-process.mjs');
    const app = new AppProcess({dataRoot,repoRoot,llamaPort:0,supervisor:join(repoRoot,'build/phase2-supervisor/bin/mira-process-supervisor')});
    await app.acquire();
    try {
      // A simultaneous launcher may already have applied this installation.
      if ((await optionalRead(receipt)).trim() === id) return true;
      const mounts = await readFile('/proc/self/mountinfo','utf8');
      if (mounts.split('\n').some(line => line.split(' ')[4]?.replace(/\\([0-7]{3})/g,(_,v)=>String.fromCharCode(parseInt(v,8))).startsWith(dataRoot+'/'))) throw Error('Unmount drives inside the HACCU Desktop data folder before starting a new installation.');
      const entries = await readdir(dataRoot);
      if (entries.includes('runtime.json')) throw Error('Close HACCU Desktop before starting a new installation.');
      // Preserve the live admission file and the ownership proof until cleanup completes.
      for (const name of entries.filter(n=>!['incarnation.sock','browser-origin.json'].includes(n))) await rm(join(dataRoot,name),{recursive:true,force:true});
      await rm(join(dataRoot,'browser-origin.json'));
      await atomicReplaceFile(receipt,id+'\n');
    } finally { await app.releaseIncarnation({clean:true}); }
  } else await atomicReplaceFile(receipt,id+'\n');
  return true;
}
