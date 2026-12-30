import { readCheckedFile } from '../../lib/checked-read.mjs';
import { createSearchSetup } from "../../plugins/projects-rag/search-setup.mjs";
// Keep the installed search profile and its browser alive between jobs.
// The supervisor owns the child and its private request directory until exit.
import { mkdir, mkdtemp, rm, lstat, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { resolveSearchBrowser } from '../../shims/search-session-transport.mjs';
import { createSearchBrowserProcess } from '../../shims/search-browser-process.mjs';

export function createSearchSession(options) {
  const root = options.dataRoot;
  const controller = new AbortController();
  let running, closing = false;
  const setup = createSearchSetup(root);
  async function serve(url, login = false) {
    const owner = await createSearchBrowserProcess({dataRoot:options.dataRoot, supervisor:join(options.repoRoot,'build/phase2-supervisor/bin/mira-process-supervisor'),worker:join(options.repoRoot,'src/services/web/linux-search-session.mjs')});
    const profile = join(root,'profile');
    await mkdir(profile,{recursive:true,mode:0o700});
    const info = await lstat(profile);
    if (!info.isDirectory() || (info.uid !== process.getuid() || (info.mode & 0o077))) throw Error('Invalid search profile');
    const captureExpression = await readFile(new URL('./inspect-google.js',import.meta.url),'utf8');
    const executable = await resolveSearchBrowser();
    const directory = await mkdtemp(join(root,'request-'));
    let settlement, started=false;
    try {
      const request = {profile,executable,output:join(directory,'output'),ready:join(directory,'ready'),url,visible:true,session:!login,login,accountOrigin:"https://myaccount.google.com",captureExpression};
      const file = join(directory,'session.json');
      await writeFile(file,JSON.stringify(request),{flag:'wx',mode:0o600});
      controller.signal.throwIfAborted();
      started=true;
      await owner.run({file},controller.signal,value => { settlement=value; });
      if (login) {
        const receipt = join(directory,'ready');
        const info = await lstat(receipt).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        return info?.size === 'account-return'.length && await readCheckedFile(receipt,info,'utf8') === 'account-return';
      }
    } finally {
      if (settlement) await settlement.release();
      if (settlement || !started) await rm(directory,{recursive:true});
    }
  }
  return {
    configured: setup.configured,
    skipSetup: setup.skipSetup,
    async login() {
      await running;
      if (closing) throw new DOMException("Search session closing", "AbortError");
      running = setup.login(() => serve('https://accounts.google.com/',true));
      try { await running; } finally { running = undefined; }
    },
    start(url,onError) {
      running ??= serve(url).catch(onError).finally(() => { running = undefined; });
    },
    async close() {
      closing = true;
      // Closing the broker ends the worker's long poll and flushes the profile.
      // Only the shutdown join may ignore its own cancellation. The login
      // caller still sees rejection, and settlement or release errors escape.
      const joined = running?.catch(error => {
        if (!controller.signal.aborted || error !== controller.signal.reason) throw error;
      });
      const timeout = new AbortController();
      try {
        if (joined) await Promise.race([joined,delay(4000,undefined,{signal:timeout.signal})]);
      } finally { timeout.abort(); controller.abort(); await joined; }
    }
  };
}
