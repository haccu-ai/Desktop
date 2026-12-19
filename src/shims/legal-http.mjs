// R06-C (X04): the exact legal routes.  GET /_runtime/legal (overview) and
// GET /_runtime/legal/:id (fixed document by ID) only; a body/query/origin
// failure calls no document resolver, and there is no raw filename route.
const reply = (res, status, value, headers = {}) => {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers });
  res.end(value);
};
const json = (res, status, value, headers) => reply(res, status, JSON.stringify(value), { "content-type": "application/json", ...headers });
const notFound = (res) => json(res, 404, { error: { code: "MIRA_LEGAL_DOCUMENT_NOT_FOUND", message: "Legal document not found" } });
const unavailable = (res) => json(res, 503, { error: { code: "MIRA_LEGAL_UNAVAILABLE", message: "Legal content is unavailable" } });
export async function handleLegalHttp(req, res, { assets, port } = {}) {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  // Ownership: the exact overview path and everything beginning
  // /_runtime/legal/ ; every other path returns false before any work.
  const document = /^\/_runtime\/legal\/([^/]*)$/.exec(url.pathname);
  if (url.pathname !== "/_runtime/legal" && !document) return false;
  // The actual-port Host is required; Origin is optional but, when present,
  // must equal the same origin.  Query/fragment and non-GET are rejected
  // before any body handling or resolver call.
  if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin !== undefined && req.headers.origin !== `http://127.0.0.1:${port}`))
    return json(res, 403, { error: { code: "MIRA_ORIGIN_INVALID", message: "The request origin is not permitted." } });
  if (url.search || url.hash) return json(res, 400, { error: { code: "MIRA_LEGAL_INPUT_INVALID", message: "The legal request is invalid." } });
  if (req.method !== "GET") return json(res, 405, { error: { code: "MIRA_LEGAL_METHOD", message: "Legal documents are read only." } }, { allow: "GET" });
  if (url.pathname === "/_runtime/legal") {
    // A GET must not carry a body; the resolver runs only after that check.
    let bodyBytes = 0;
    const settle = () => {
      if (bodyBytes > 0) return json(res, 400, { error: { code: "MIRA_LEGAL_INPUT_INVALID", message: "The legal request is invalid." } });
      // A missing prepared inventory is a safe owner-unavailable, never a
      // fabricated overview. F10: the owner method is called, not the raw
      // object read.
      if (typeof assets?.overview !== "function") return unavailable(res);
      json(res, 200, assets.overview());
    };
    for await (const chunk of req) {
      bodyBytes += chunk.length;
      if (bodyBytes > 1) {
        settle();
        return true;
      }
    }
    settle();
    return true;
  }
  // Exactly one nonempty, unencoded segment: the fixed ID.  No
  // percent-decoding of arbitrary request segments into a filename.
  const id = document[1];
  if (!id || id.length > 128 || /[^A-Za-z0-9-]/.test(id)) return notFound(res);
  let bodyBytes = 0;
  const body = async () => {
    for await (const chunk of req) {
      bodyBytes += chunk.length;
      if (bodyBytes > 1) break;
    }
    return bodyBytes === 0;
  };
  if (!(await body())) return json(res, 400, { error: { code: "MIRA_LEGAL_INPUT_INVALID", message: "The legal request is invalid." } });
  if (!assets?.responseFor) return unavailable(res);
  let response;
  try {
    response = assets.responseFor(id);
  } catch {
    return unavailable(res);
  }
  if (!response) return notFound(res);
  reply(
    res,
    200,
    response.body,
    {
      "content-type": response.contentType,
      "content-length": String(response.body.length),
      ...(response.downloadName ? { "content-disposition": `attachment; filename=${response.downloadName}` } : {}),
    },
  );
  return true;
}
