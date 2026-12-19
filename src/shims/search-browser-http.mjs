// The only visible-browser action: a deliberate current verification-dialog click.
export async function handleSearchBrowserHttp(req, res, { port, page, open } = {}) {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  if (url.pathname !== '/_runtime/search-browser') return false;
  const send = (status, body) => { if (!res.destroyed && !res.writableEnded) { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); } };
  if (req.headers.host !== `127.0.0.1:${port}` || req.headers.origin !== `http://127.0.0.1:${port}`) { send(403, { error: { message: 'The request origin is not permitted.' } }); return true; }
  if (req.method !== 'POST' || url.search || !['open-search-browser', 'cancel-search-verification', 'google-signin', 'google-setup-state', 'google-skip-setup'].includes(req.headers['x-ui-action'])) { send(400, { error: { message: 'Invalid search-browser action.' } }); return true; }
  if (req.headers['x-mira-incarnation'] !== page?.incarnationId || req.headers['x-mira-ui-revision'] !== page?.uiRevision) { send(409, { error: { message: 'Reload HACCU Desktop before opening its search browser.' } }); return true; }
  const verificationId = req.headers['x-mira-search-verification'];
  const signin = req.headers['x-ui-action'] === 'google-signin';
  const setupAction = ({'google-setup-state':'setup-state','google-skip-setup':'skip-setup'})[req.headers['x-ui-action']];
  if (!signin && !setupAction && (typeof verificationId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(verificationId))) { send(400, { error: { message: 'Retry the search to request a current verification check.' } }); return true; }
  for await (const chunk of req) if (chunk.length) { send(400, { error: { message: 'Invalid search-browser action.' } }); return true; }
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    const cancelled = req.headers['x-ui-action'] === 'cancel-search-verification';
    const response = await open(controller.signal, verificationId, setupAction || (signin ? 'signin' : cancelled ? 'cancel' : 'show'));
    const reader = response.body?.getReader();
    if (!reader) throw Error('MIRA_SEARCH_BROWSER_OPEN_FAILED');
    const chunks = []; let size = 0;
    try {
      for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > 8192) throw Error('MIRA_SEARCH_BROWSER_OPEN_FAILED'); chunks.push(value); }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (setupAction && response.ok && !result.error) {
      const state=JSON.parse(result.plain_text_response);
      if (typeof state.configured === 'boolean') { send(200,state); return true; }
    }
    if (!response.ok || result?.error || JSON.parse(result.plain_text_response)?.[cancelled ? 'cancelled' : 'opening'] !== true) throw Error('MIRA_SEARCH_BROWSER_OPEN_FAILED');
    send(200, cancelled ? { cancelled: true } : { opening: true });
  } catch { send(503, { error: { message: setupAction ? 'Could not check Google search setup. Open File → Sign in to Google for search and try again.' : signin ? 'Finish or stop any active web search, then open Google sign-in again.' : 'Google verification could not be opened. Close any existing Google check and retry your search to request a current verification dialog.' } }); }
  finally { res.off('close', abort); }
  return true;
}
