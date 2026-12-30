import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';

const text = value => ({content:[{type:'text', text:JSON.stringify(value)}]});
const error = message => ({isError:true, content:[{type:'text', text:message}]});
async function readResult(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 120000) throw Error();
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (data.unrecognized === true) return error('Google returned a page without recognizable search results. No sources were received.');
  if (data.closed === true) return error('The browser search was closed.');
  if (!Array.isArray(data.results) || data.results.length > limit || (!data.results.length && data.empty !== true)) throw Error();
  return data.results.map(item => {
    const url = new URL(item.url);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.href.length > 8192 ||
        typeof item.title !== 'string' || !item.title.trim() || item.title.length > 500) throw Error();
    return {title:item.title, url:url.href};
  });
}

export function createSystemBrowserSearch(session) {
  if (typeof session?.start !== 'function') throw Error('Missing search session');
  const token = randomBytes(32).toString('hex');
  let login, loginError;
  let active, host, starting, wake;
  function finish(job, result) {
    if (job.result) return;
    job.result = result;
    job.notify?.(result);
    clearTimeout(job.timer);
    // Leave a completed result available to its caller. Reclaim abandoned
    // jobs if the transport disappeared before it could collect the result.
    job.timer = setTimeout(() => { if (active === job) active = null; }, 30000);
    job.timer.unref();
  }
  function requireJob(id) {
    if (!active || active.id !== id) throw Error('MIRA_SEARCH_VERIFICATION_STALE');
    return active;
  }
  const server = createServer(async (req, res) => {
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, {'Content-Type':type, 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'", 'X-Content-Type-Options':'nosniff'});
      res.end(body);
    };
    if (req.headers.host !== host) return send(403);
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + token) return send(403);
    if (req.url === '/next') {
      if (login) return send(200,'{"retire":true}');
      if (wake) return send(409);
      if (!active || active.claimed || active.result) {
        await new Promise(resolve => {
          const done = () => {clearTimeout(timer); wake = null; res.off('close',done); resolve();};
          const timer = setTimeout(done, 10000);
          wake = done;
          res.once('close',done);
        });
      }
      if (res.destroyed) return;
      if (login) return send(200,'{"retire":true}');
      if (!active || active.claimed || active.result) return send(200,'{}');
      active.claimed = true;
      clearTimeout(active.timer);
      const activeJob = active;
      active.timer = setTimeout(() => finish(activeJob,error('The browser search timed out.')), 300000);
      return send(200,JSON.stringify({id:active.id,action:active.action,query:active.query,maxResults:active.maxResults}));
    }
    const job = active;
    if (!job || req.headers['x-mira-search'] !== job.id || job.result || !job.claimed) return send(410);
    try {
      if (req.url === '/alive') {
        if (job.challenge) job.timer.refresh();
        return send(200,'{}');
      }
      if (req.url === '/challenge') {
        job.challenge = true;
        return send(200,JSON.stringify({show:!!job.show}));
      }
      if (req.url === '/result') {
        const results = await readResult(req, job.maxResults);
        finish(job, Array.isArray(results) ? text({provider:'Google',query:job.query,results}) : results);
        return send(200,'{}');
      }
      send(404);
    } catch { send(400); }
  });
  async function begin(fields) {
      if (login) return error('Finish Google sign-in to continue searching.');
      if (active) return error('A browser search is already in progress.');
      if (!starting) starting = new Promise((resolve,reject) => {
        server.once('error',reject);
        server.listen(0,'127.0.0.1', () => {host = '127.0.0.1:' + server.address().port; resolve();});
      });
      const job = active = {id:randomUUID(), ...fields};
      await starting;
      if (job.result) return job.result;
      job.timer = setTimeout(() => finish(job,error('HACCU Desktop could not start its search browser.')),20000);
      session.start('http://' + host + '/#' + token, () => {
        if (active && !active.result) finish(active,error('The HACCU Desktop search browser closed before returning results.'));
      });
      wake?.();
      return job;
  }
  return {
    async search({query,maxResults=5}) {
      const job=await begin({query,maxResults});
      return job.id ? error('MIRA_SYSTEM_SEARCH ['+job.id+']') : job;
    },
    async setupState() {
      if (loginError) { loginError=undefined; throw Error('Google sign-in could not finish. Please try again.'); }
      // Never combine a pre-login marker read with a post-login idle state.
      if (login) return {configured:false,waiting:true};
      return {configured:await session.configured(),waiting:!!login};
    },
    async skipSetup() { return session.skipSetup(); },
    async signin() {
      if (!session?.login) throw Error('Google sign-in is unavailable.');
      if (active) throw Error('Finish the current search before signing in.');
      if (!login) {
        loginError = undefined;
        login = session.login().catch(error=>{loginError=error}).finally(()=>{login=undefined});
        wake?.();
      }
      return {opening:true};
    },
    result(id) {
      const job = requireJob(id);
      if (job.result) {clearTimeout(job.timer); active = null; return job.result;}
      return text({pending:id, challenge:!!job.challenge});
    },
    async show(id) { requireJob(id).show = true; return {opening:true}; },
    async cancel(id) { finish(requireJob(id),error('Browser search cancelled.')); return {cancelled:true}; },
    async close() {
      if (active) {finish(active,error('Browser search closed.')); clearTimeout(active.timer); active = null;}
      wake?.();
      // Retire the login owner synchronously. A queued sign-in must not
      // overtake shutdown while HTTP connections are being drained.
      const drained = starting?.then(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      }));
      const results = await Promise.allSettled([session?.close(), login, drained]);
      for (const result of results) if (result.status === "rejected") throw result.reason;
    }
  };
}
