const privilegedPaths = ["/props", "/v1/models", "/models/sse", "/tools"];
const forwardedHeaders = ["content-type", "content-encoding", "content-length", "cache-control", "etag", "last-modified", "vary", "cross-origin-embedder-policy", "cross-origin-opener-policy", "cross-origin-resource-policy", "content-security-policy", "x-content-type-options"];

export const proxyUpstream = async (req, res, url, { router, proxies, send }) => {
  const privileged = privilegedPaths.includes(url.pathname) && req.method === "GET";
  const headers = {};
  if (!privileged) {
    if (req.headers["if-none-match"]) headers["if-none-match"] = req.headers["if-none-match"];
    if (req.headers["if-modified-since"]) headers["if-modified-since"] = req.headers["if-modified-since"];
    headers["accept-encoding"] = "gzip";
  }
  const controller = new AbortController(); proxies.add(controller);
  let upstream; let terminal = false; let headersSent = false; let drainTimer;
  const cleanup = () => proxies.delete(controller);
  const onData = (chunk) => { if (terminal) return; upstream.resetIdle(); if (!res.write(chunk)) { upstream.body.pause(); upstream.suspendIdle(); drainTimer = setTimeout(onDrainTimeout, 15_000); } };
  const onDrain = () => { if (terminal) return; clearTimeout(drainTimer); upstream.resetIdle(); upstream.body.resume(); };
  const onEnd = () => { if (terminal) return; if (upstream.body.complete) res.end(); else res.destroy(); finish(); };
  const onError = () => { if (terminal) return; res.destroy(); finish(); };
  const onAborted = () => { if (terminal) return; res.destroy(); finish(); };
  const finish = () => {
    if (terminal) return;
    terminal = true; clearTimeout(drainTimer); res.off("drain", onDrain); res.off("close", onDownstreamClose);
    if (upstream) { upstream.body.off("data", onData); upstream.body.off("end", onEnd); upstream.body.off("error", onError); upstream.body.off("aborted", onAborted); upstream.settle(); }
    cleanup();
  };
  const onDrainTimeout = () => { if (terminal) return; upstream.body.destroy(); res.destroy(); finish(); };
  const onDownstreamClose = () => { if (terminal) return; controller.abort(); if (upstream) upstream.body.destroy(); finish(); };
  res.on("close", onDownstreamClose);
  try {
    upstream = await router.proxyRequest(url.pathname + url.search, { method: req.method, headers, bearer: privileged, signal: controller.signal, onIdleTimeout: (postHeader) => {
      if (terminal) return;
      if (postHeader || headersSent) { res.destroy(); finish(); }
      else if (!res.destroyed && !res.writableEnded) { send(res, 504, "MIRA_UPSTREAM_TIMEOUT"); finish(); }
    } });
    const out = Object.fromEntries(forwardedHeaders.filter((key) => upstream.headers[key] !== undefined).map((key) => [key, upstream.headers[key]]));
    if (terminal) { upstream.body.destroy(); upstream.settle(); return; }
    res.writeHead(upstream.statusCode, out); headersSent = true;
    if (req.method === "HEAD" || upstream.statusCode === 304) { res.end(); finish(); return; }
    upstream.body.on("data", onData); upstream.body.on("end", onEnd); upstream.body.on("error", onError); upstream.body.on("aborted", onAborted); res.on("drain", onDrain);
  } catch (error) {
    if (!terminal && !res.destroyed && !res.writableEnded) {
      if (headersSent) res.destroy();
      else send(res, error?.message === "MIRA_UPSTREAM_TIMEOUT" ? 504 : 502, error?.message === "MIRA_UPSTREAM_TIMEOUT" ? "MIRA_UPSTREAM_TIMEOUT" : "MIRA_UPSTREAM_UNAVAILABLE");
    }
    finish();
  }
};
