// R06-B (X03): the exact app-shell HTTP owner.  It owns ONLY
// /_runtime/window-state and /_runtime/exit; every other route returns
// false before any listener, body or owner work.  The acknowledgement is
// sent before the physical stop; the stop is scheduled exactly once, only
// after the response finish/close has occurred.
const reply = (res, status, value) => {
  if (res.destroyed || res.writableEnded) return;
  const body = value === undefined ? "" : JSON.stringify(value);
  res.writeHead(status, {
    "content-type": value === undefined ? "text/plain" : "application/json",
    "content-length": String(Buffer.byteLength(body)),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
};
const error = (res, status, code, message) =>
  reply(res, status, { error: { code, message } });
const safe = {
  400: { code: "MIRA_APP_SHELL_INPUT_INVALID", message: "The window state request is invalid." },
  403: { code: "MIRA_ORIGIN_INVALID", message: "The request origin is not permitted." },
  405: { code: "MIRA_APP_SHELL_METHOD", message: "This app-shell operation is unavailable." },
  413: { code: "MIRA_APP_SHELL_TOO_LARGE", message: "The window state request is too large." },
  503: { code: "MIRA_APP_SHELL_UNAVAILABLE", message: "The app-shell state is unavailable." },
};

export async function handleAppShellHttp(req, res, { shell, port, incarnationId } = {}) {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  // Route ownership is decided synchronously before any listener or body
  // work; the obsolete /_runtime/app-shell route is not owned.
  if (url.pathname !== "/_runtime/window-state" && url.pathname !== "/_runtime/exit") return false;
  const origin = `http://127.0.0.1:${port}`;
  // The actual-port Host is required; Origin is optional but, when present,
  // must equal the same origin.
  if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin !== undefined && req.headers.origin !== origin)) {
    error(res, 403, safe[403].code, safe[403].message);
    return true;
  }
  if (url.search || url.hash) {
    error(res, 400, safe[400].code, safe[400].message);
    return true;
  }
  if (url.pathname === "/_runtime/window-state") {
    // PUT (api save) and POST (sendBeacon pagehide); no GET geometry route.
    if (req.method !== "PUT" && req.method !== "POST") {
      error(res, 405, safe[405].code, safe[405].message);
      return true;
    }
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      error(res, 400, safe[400].code, safe[400].message);
      return true;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 16384) {
        error(res, 413, safe[413].code, safe[413].message);
        return true;
      }
      chunks.push(chunk);
    }
    let value;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      value = undefined;
    }
    try {
      await shell.saveGeometry(value);
    } catch (cause) {
      error(res, cause?.code === "MIRA_APP_SHELL_GEOMETRY_INVALID" ? 400 : 503, cause?.code === "MIRA_APP_SHELL_GEOMETRY_INVALID" ? safe[400].code : safe[503].code, cause?.code === "MIRA_APP_SHELL_GEOMETRY_INVALID" ? safe[400].message : safe[503].message);
      return true;
    }
    reply(res, 200, { saved: true });
    return true;
  }
  // /_runtime/exit — POST only, no query/body, exact x-ui-action: exit.
  if (req.method !== "POST") {
    error(res, 405, safe[405].code, safe[405].message);
    return true;
  }
  if (req.headers["x-ui-action"] !== "exit") {
    error(res, 403, safe[403].code, safe[403].message);
    return true;
  }
  let bodyBytes = 0;
  for await (const chunk of req) {
    bodyBytes += chunk.length;
    if (bodyBytes > 1) {
      error(res, 400, safe[400].code, safe[400].message);
      return true;
    }
  }
  if (bodyBytes > 0) {
    error(res, 400, safe[400].code, safe[400].message);
    return true;
  }
  // The Windows lifetime owner may address a remembered port after a newer
  // incarnation has acquired it. Optional existing identity correlation keeps
  // that stale request from stopping the new owner; browser File/Exit is unchanged.
  if (req.headers["x-mira-incarnation"] !== undefined && req.headers["x-mira-incarnation"] !== incarnationId) {
    error(res, 409, "MIRA_APP_SHELL_STALE", "The application instance has changed.");
    return true;
  }
  const capability = shell.requestExit();
  // Send the selected acknowledgement first; trigger the shell's
  // after-response stop exactly once on finish/close.
  res.once("finish", capability.stopOnce);
  res.once("close", capability.stopOnce);
  reply(res, 202);
  return true;
}
