import { lstat, mkdir, rm, mkdtemp, rename, writeFile, access, constants } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

// Mirrors GUIDE_ADDRESSES.extension in runtime/chat-import-guide.mjs; the shim must not import the runtime.
export const claudeStore = 'https://chromewebstore.google.com/detail/claude/fcoeoabgfenejglbffodgkkbkcdhcgfn';
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const absolute = (value) => typeof value === 'string' && value.length > 0 && !value.includes('\0') && isAbsolute(value);

export function createClaudeBrowser({ repoRoot, home, launch, downloadsFolder } = {}) {
  if (!absolute(repoRoot) || !absolute(home) || typeof launch !== 'function' || typeof downloadsFolder !== 'function') fail('MIRA_CLAUDE_BROWSER_INVALID');
  const profile = join(home, '.config', 'haccu-claude-browser');
  const executable = join(repoRoot, 'browser', 'chromium');

  async function available() {
    try {
      if (!(await lstat(executable)).isFile()) return false;
      await access(executable, constants.X_OK);
      return true;
    } catch { return false; }
  }

  async function profileIsNew() {
    try {
      const entry = await lstat(profile);
      if (entry.isSymbolicLink() || !entry.isDirectory()) fail('MIRA_CLAUDE_BROWSER_PROFILE');
      return false;
    } catch (error) {
      if (error?.code === 'ENOENT') return true;
      throw error;
    }
  }

  async function seed(signal) {
    const folder = await downloadsFolder({ signal });
    signal?.throwIfAborted();
    if (!folder || !absolute(folder.path)) fail('MIRA_CLAUDE_BROWSER_DOWNLOADS');
    await mkdir(join(home, '.config'), { recursive: true });
    const staging = await mkdtemp(profile + '-');
    try {
      await mkdir(join(staging, 'Default'), { mode: 0o700 });
      await writeFile(join(staging, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: folder.path } }), { flag: 'wx', mode: 0o600 });
      signal?.throwIfAborted();
      try { await rename(staging, profile); }
      catch (error) {
        if (!['ENOTEMPTY','EEXIST'].includes(error.code) || await profileIsNew()) throw error;
      }
    } finally { await rm(staging, { recursive: true, force: true }); }
  }

  async function open({ url, signal, resume = false } = {}) {
    if (url !== claudeStore) fail('MIRA_CLAUDE_BROWSER_URL');
    signal?.throwIfAborted();
    if (!(await available())) fail('MIRA_CLAUDE_BROWSER_UNAVAILABLE');
    if (await profileIsNew()) await seed(signal);
    signal?.throwIfAborted();
    return launch(executable, [`--user-data-dir=${profile}`, '--no-default-browser-check', '--no-first-run', resume ? 'about:blank' : url], signal);
  }

  return Object.freeze({ available, profile, open });
}
