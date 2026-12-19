import { createSearchSetup } from "../../plugins/projects-rag/search-setup.mjs";
// Keep the installed search profile and its browser alive between jobs.
// The supervisor owns the child and its private request directory until exit.
import { mkdir, mkdtemp, rm, lstat, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { resolveDesktopBrowser } from '../../shims/desktop-window.mjs';
import { createSearchBrowserProcess, searchBrowserStorageRoot } from '../../shims/search-browser-process.mjs';
import { createWindowsSearchBrowserProcess } from '../../shims/windows-search-browser.mjs';

export function createSearchSession(options) {
  const root = searchBrowserStorageRoot(options.dataRoot, options.hostRoot, options.windowsDataRoot);
  const controller = new AbortController();
  let running;
  const setup = createSearchSetup(root);
  async function serve(url, login = false) {
    const owner = options.hostRoot ? await createWindowsSearchBrowserProcess({...options, signal:controller.signal})
      : await createSearchBrowserProcess({dataRoot:options.dataRoot, supervisor:join(options.repoRoot,'build/phase2-supervisor/bin/mira-process-supervisor'),worker:join(options.repoRoot,'src/services/web/linux-search-session.mjs')});
    const profile = join(root,'profile');
    await mkdir(profile,{recursive:true,mode:0o700});
    const info = await lstat(profile);
    if (!info.isDirectory() || (!options.hostRoot && (info.uid !== process.getuid() || (info.mode & 0o077)))) throw Error('Invalid search profile');
    const captureExpression = await readFile(new URL('./inspect-google.js',import.meta.url),'utf8');
    const executable = options.hostRoot ? undefined : await resolveDesktopBrowser();
    const directory = await mkdtemp(join(root,'request-'));
    let settlement, started=false;
    try {
      let request = {profile,executable,output:join(directory,'output'),ready:join(directory,'ready'),url,visible:true,session:!login,login,accountOrigin:"https://myaccount.google.com",captureExpression};
      if (!options.hostRoot) {
        const file = join(directory,'session.json');
        await writeFile(file,JSON.stringify(request),{flag:'wx',mode:0o600});
        request = {file};
      }
      started=true;
      await owner.run(request,controller.signal,value => { settlement=value; });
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
      running = setup.login(() => serve('https://accounts.google.com/',true));
      try { await running; } finally { running = undefined; }
    },
    start(url,onError) {
      running ??= serve(url).catch(onError).finally(() => { running = undefined; });
    },
    async close() {
      // Closing the broker ends the worker's long poll and flushes the profile.
      const timeout = new AbortController();
      try {
        if (running) await Promise.race([running,delay(4000,undefined,{signal:timeout.signal})]);
      } finally { timeout.abort(); controller.abort(); await running; }
    }
  };
}
