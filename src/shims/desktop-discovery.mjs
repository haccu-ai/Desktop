// Local discovery is evidence only. The existing AppProcess lease is the sole
// incarnation authority; no second launcher registry/lock is introduced.
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
export async function discoverDesktop(dataRoot, launcherPath) {
  let value;
  try { value = JSON.parse(await readFile(join(dataRoot, 'runtime.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!Number.isSafeInteger(value.pid) || value.pid <= 0 || !/^http:\/\/127\.0\.0\.1:\d+$/.test(value.publicUrl) || typeof value.incarnationId !== 'string') return null;
  let args;
  try { args = (await readFile(`/proc/${value.pid}/cmdline`)).toString().split('\0'); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ESRCH') return null; throw error; }
  if (!args.some(arg => arg && resolve(arg) === launcherPath)) return null;
  const response = await fetch(`${value.publicUrl}/_runtime/health`, { signal: AbortSignal.timeout(2000) });
  if (response.status !== 200) return null;
  const health = await response.json();
  return health.incarnationId === value.incarnationId && health.status === 'ok' && typeof health.uiAssetRevision === 'string' ? value : null;
}
