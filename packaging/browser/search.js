if (typeof importScripts === 'function') importScripts('inspect-google.js');
const api = globalThis.browser ?? chrome;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function runSearch({query,maxResults}, post, onCreated) {
  const url = new URL('https://www.google.com/search');
  url.searchParams.set('q', query);
  const ownsPage = value => {
    if (!value) return false;
    const page = new URL(value);
    return page.origin === 'https://consent.google.com' ||
      (page.origin === url.origin && (page.pathname.startsWith('/sorry/') ||
       (page.pathname === '/search' && page.searchParams.get('q') === query)));
  };
  const tab = await api.tabs.create({active:false, url:url.href});
  let shown = false, closeSearch = true, unrecognizedSince;
  try {
    await onCreated();
    for (;;) {
      await pause(450);
      await post('/alive'); // Cancellation, closed app, or expired request.
      const current = await api.tabs.get(tab.id);
      if (current.status !== 'complete') continue;
      // If the user chooses to sign in, wait for Google's return navigation.
      // The integration has no access to account or Gmail pages.
      if (shown && !current.url) continue;
      if (!ownsPage(current.url)) {
        // The user took over this tab. Leave it open.
        closeSearch = false;
        throw Error('Search tab navigated away');
      }
      const [{result}] = await api.scripting.executeScript({target:{tabId:tab.id},func:inspectResults,args:[query,maxResults]});
      if (result.results) { await post('/result',result); break; }
      if (result.challenge) unrecognizedSince = undefined;
      else {
        unrecognizedSince ??= Date.now();
        if (Date.now() - unrecognizedSince > 5000) { await post('/result',{unrecognized:true}); break; }
      }
      if (result.challenge && !shown && (await post('/challenge')).show) {
        await api.tabs.update(tab.id,{active:true});
        await api.windows.update(tab.windowId,{focused:true});
        shown = true;
      }
    }
  } catch {
    await post('/result',{closed:true}).catch(() => {});
  } finally {
    if (closeSearch) {
      const current = await api.tabs.get(tab.id).catch(() => null);
      if (ownsPage(current?.url)) {
        // Closing the last tab exits some browsers and loses this connection.
        if ((await api.tabs.query({windowId:tab.windowId})).length === 1) await api.tabs.create({windowId:tab.windowId});
        await api.tabs.remove(tab.id).catch(() => {});
      }
    }
  }
}
const connected = new Set();
async function connect(sender) {
  const landing = new URL(sender.url);
  if (!sender.tab || sender.frameId !== 0 || landing.protocol !== 'http:' || landing.hostname !== '127.0.0.1' ||
      !landing.port || landing.pathname !== '/mira-system-search' || !/^#[a-f0-9]{64}$/.test(landing.hash)) return;
  if (connected.has(sender.url)) return;
  connected.add(sender.url);
  const post = async (path, body, id) => {
    const response = await fetch(landing.origin + path, {method:'POST', credentials:'omit', redirect:'error',
      headers:{Authorization:'Bearer ' + landing.hash.slice(1), ...(id ? {'X-Mira-Search':id} : {})}, body:body && JSON.stringify(body)});
    if (!response.ok) throw Error('Search ended');
    return response.json();
  };
  try {
    let first = true;
    for (;;) {
      const job = await post('/next');
      if (!job.id) continue;
      if (typeof job.query !== 'string' || !job.query.trim() || job.query.length > 500 || !Number.isInteger(job.maxResults) || job.maxResults < 1 || job.maxResults > 10) break;
      await runSearch(job, (path,body) => post(path,body,job.id), async () => {
        if (!first) return;
        first = false;
        const tab = await api.tabs.get(sender.tab.id).catch(() => null);
        if (tab?.url === sender.url) await api.tabs.remove(tab.id).catch(() => {});
      }).catch(() => post('/result',{closed:true},job.id).catch(() => {}));
    }
  } finally {connected.delete(sender.url);}
}
api.runtime.onMessage.addListener((message,sender) => {
  if (message.action === 'search' && sender.id === api.runtime.id) void connect(sender).catch(() => {});
});
