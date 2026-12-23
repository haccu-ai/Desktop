// Verify the native helper before a desktop handoff from WSL.
import { readCheckedFile } from "../lib/checked-read.mjs";
import { readFile, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export async function resolveWindowsUiSupervisor({ repoRoot, hostRoot }) {
  if (!/microsoft/i.test(await readFile('/proc/sys/kernel/osrelease', 'utf8'))) throw Error('MIRA_SEARCH_BROWSER_PLATFORM_INVALID');
  const config = JSON.parse(await readFile(join(repoRoot, 'config/distribution/windows-browser.json'), 'utf8'));
  if (config.filename !== 'mira-browser-supervisor.exe' || !/^[0-9a-f]{64}$/.test(config.sha256)) throw Error('MIRA_SEARCH_BROWSER_HOST_INVALID');
  const supervisor = join(hostRoot, config.filename);
  const info = await lstat(supervisor);
  if (!info.isFile() || digest(await readCheckedFile(supervisor, info)) !== config.sha256) throw Error('MIRA_SEARCH_BROWSER_HOST_INVALID');
  return supervisor;
}
