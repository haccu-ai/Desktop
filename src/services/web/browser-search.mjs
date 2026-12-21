import { readCheckedFile } from "../../lib/checked-read.mjs";
import { mkdir, mkdtemp, lstat, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { resolveDesktopBrowser } from '../../shims/desktop-window.mjs';
import { createSearchBrowserProcess, searchBrowserStorageRoot } from '../../shims/search-browser-process.mjs';
import { createWindowsSearchBrowserProcess } from '../../shims/windows-search-browser.mjs';
import { createGoogleResults, verifiedResultsExpression } from './google-results.mjs';

// One browser profile and one live browser operation per Web service. Ordinary
// search is always hidden; visible verification is a separate UI-only action.
export function createBrowserSearch({ dataRoot, repoRoot, cheerio, renderer, windowsHost, windowsDataRoot } = {}) {
  const storageRoot = searchBrowserStorageRoot(dataRoot, windowsHost, windowsDataRoot);
  const project = createGoogleResults(cheerio), retirement = new AbortController();
  let active = null, enginePromise, cleanupDebt, verification;
  const createEngine = () => renderer ? Promise.resolve(renderer) : windowsHost ? createWindowsSearchBrowserProcess({ dataRoot, repoRoot, hostRoot: windowsHost, windowsDataRoot, signal: retirement.signal }) : createSearchBrowserProcess({ dataRoot,
    supervisor: join(repoRoot, 'build/phase2-supervisor/bin/mira-process-supervisor'),
    worker: join(repoRoot, 'src/services/web/browser-capture.mjs') });
  const scope = createHash('sha256').update(dataRoot).digest('hex');
  const hasRequests = async () => { try { return (await readdir(storageRoot)).filter(name => /^request-/.test(name)); } catch (error) { if (error.code === 'ENOENT') return []; throw error; } };
  const cleanupOldRequests = async () => {
    for (const name of await hasRequests()) {
      const path = join(storageRoot, name), info = await lstat(path);
      if (!/^request-[A-Za-z0-9]{6}$/.test(name) || !info.isDirectory() || info.isSymbolicLink()) throw Error('MIRA_SEARCH_BROWSER_CLEANUP_DEBT');
      const owned = JSON.parse(await readFile(join(path, 'owner.json'), 'utf8'));
      if (owned.v !== 1 || owned.owner !== 'mira-web-browser' || owned.scope !== scope || owned.directory !== name) throw Error('MIRA_SEARCH_BROWSER_CLEANUP_DEBT');
      await rm(path, { recursive: true });
    }
  };
  const engine = () => enginePromise ??= (async () => { const value = await createEngine(); await cleanupOldRequests(); return value; })();
  const profile = join(storageRoot, 'profile');
  const begin = (visible, query, signal) => {
    retirement.signal.throwIfAborted(); signal?.throwIfAborted();
    if (cleanupDebt) throw cleanupDebt;
    if (active) throw Error('MIRA_SEARCH_BROWSER_BUSY: Close the search browser or wait for the current search.');
    const controller = new AbortController();
    const effect = AbortSignal.any([controller.signal, retirement.signal, signal,
      ...(!visible ? [AbortSignal.timeout(20000)] : [])].filter(Boolean));
    const operation = { controller, promise: null, visible, ready: null };
    active = operation; // Admission precedes every asynchronous operation.
    operation.promise = (async () => {
      let directory;
      try {
        const owner = await engine(); effect.throwIfAborted();
        await mkdir(profile, { recursive: true, mode: 0o700 });
        const stat = await lstat(profile);
        if (!stat.isDirectory() || stat.isSymbolicLink() || (!windowsHost && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw Error('MIRA_SEARCH_BROWSER_PROFILE_UNSAFE');
        directory = await mkdtemp(join(storageRoot, 'request-'));
        await writeFile(join(directory, 'owner.json'), JSON.stringify({ v: 1, owner: 'mira-web-browser', scope, directory: basename(directory) }), { flag: 'wx', mode: 0o600 });
        const ready = join(directory, 'ready'), output = join(directory, 'result.html');
        operation.ready = ready;
        const url = new URL('https://www.google.com/search');
        if (query) { url.searchParams.set('q', query); url.searchParams.set('num', '10'); url.searchParams.set('udm', '14'); }
        await owner.run({ executable: windowsHost ? undefined : await resolveDesktopBrowser(), profile, output, ready, url: url.href, visible, captureExpression: verifiedResultsExpression(query) }, effect, settlement => { operation.settlement = settlement; });
        const info = await lstat(output);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 5 * 1048576) throw Error('MIRA_WEB_SEARCH_RESPONSE_TOO_LARGE');
        const bytes = await readCheckedFile(output, info); effect.throwIfAborted();
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (error) {
        if (error.message === 'MIRA_SEARCH_BROWSER_CLEANUP_DEBT') cleanupDebt = error;
        throw error;
      } finally {
        try { if (!cleanupDebt && directory) await rm(directory, { recursive: true }); if (!cleanupDebt) await operation.settlement?.release(); }
        catch (error) { cleanupDebt ??= error; throw error; }
        finally { if (active === operation) active = null; }
      }
    })();
    operation.promise.catch(() => {});
    return operation;
  };
  return Object.freeze({
    async search({ query, maxResults = 5 }, { signal } = {}) {
      if (typeof query !== 'string' || !query.trim() || query.length > 500 || !Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > 10) throw Error('MIRA_WEB_SEARCH_INVALID');
      retirement.signal.throwIfAborted(); signal?.throwIfAborted();
      if (verification) return { isError: true, content: [{ type: 'text', text: 'MIRA_SEARCH_BROWSER_BUSY: Another search is waiting for Google verification.' }] };
      const html = await begin(false, query.trim(), signal).promise;
      retirement.signal.throwIfAborted(); signal?.throwIfAborted();
      const result = project({ html, query: query.trim(), maxResults });
      if (result.structuredContent?.miraSearchVerificationRequired === true) {
        const id = randomUUID();
        result.content[0].text = result.content[0].text.replace('MIRA_WEB_SEARCH_BLOCKED:', `MIRA_WEB_SEARCH_BLOCKED [${id}]:`);
        verification = { id, query: query.trim(), maxResults, result };
      } else if (result.isError !== true) verification = null;
      return result;
    },
    async show(id) {
      if (!verification || verification.id !== id) throw Error('MIRA_SEARCH_VERIFICATION_STALE');
      const challenge = verification;
      if (challenge.completed) return { opening: true };
      const operation = begin(true, challenge.query, null); challenge.operation = operation;
      void operation.promise.then(html => {
        const result = project({ html, query: challenge.query, maxResults: challenge.maxResults });
        challenge.completed = result;
      }).catch(() => { challenge.completed = { isError: true, content: [{ type: 'text', text: 'MIRA_SEARCH_VERIFICATION_CANCELLED: Google verification was closed or cancelled. No search results were received.' }] }; });
      // On Windows readiness includes creating and raising the native window.
      const deadline = Date.now() + (windowsHost ? 15000 : 5000);
      for (;;) {
        if (active !== operation) { await operation.promise; return { opening: true }; }
        if (operation.ready) {
          try { if (await readFile(operation.ready, 'utf8') === 'spawned\n') return { opening: true }; }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
        if (Date.now() >= deadline) { operation.controller.abort(); await operation.promise.catch(() => {}); throw Error('MIRA_SEARCH_BROWSER_OPEN_FAILED'); }
        await new Promise(done => setTimeout(done, 25));
      }
    },
    result(id) {
      if (!verification || verification.id !== id) throw Error('MIRA_SEARCH_VERIFICATION_STALE');
      if (!verification.completed) return { content: [{ type: 'text', text: JSON.stringify({ verificationPending: id }) }] };
      const result = verification.completed; verification = null; return result;
    },
    async cancel(id) {
      if (!verification || verification.id !== id) throw Error('MIRA_SEARCH_VERIFICATION_STALE');
      const challenge = verification;
      if (challenge.operation) { challenge.operation.controller.abort(); await challenge.operation.promise.catch(() => {}); }
      challenge.completed = { isError: true, content: [{ type: 'text', text: 'MIRA_SEARCH_VERIFICATION_CANCELLED: The user cancelled Google verification. No search results were received.' }] };
      return { cancelled: true };
    },
    async close() {
      retirement.abort();
      const running = active;
      await running?.promise.catch(() => {});
      if (!cleanupDebt && (await hasRequests()).length) await engine();
      if (cleanupDebt) throw cleanupDebt;
    },
  });
}
