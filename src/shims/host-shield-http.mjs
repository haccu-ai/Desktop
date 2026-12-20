// Host Shield HTTP transport (R06-D/C2/E).  Route ownership is decided
// synchronously before any listener allocation; the exact per-action body
// caps, the closed picker/include_path/id mutation union, the deliberate
// include header and the frozen safe error projections are enforced here.
// Policy, registry and effect decisions stay in the Host Shield owner.
const MESSAGES = Object.freeze({
  HOST_INPUT_INVALID: "Invalid host access request.",
  HOST_LOCATION_UNKNOWN: "The selected location is no longer available.",
  HOST_OPERATION_BUSY: "A host access change is already in progress.",
  MIRA_ACCESS_STALE: "Host access changed. Refresh the conversation before continuing.",
  HOST_SCOPE_DENIED: "This location is outside the permitted host scope.",
  HOST_ORIGIN_INVALID: "The request origin is not permitted.",
  HOST_METHOD_NOT_ALLOWED: "This host access operation is unavailable.",
  HOST_STATE_UNAVAILABLE: "The host access state is unavailable.",
});
const STATUS = Object.freeze({
  HOST_INPUT_INVALID: 400,
  HOST_LOCATION_UNKNOWN: 404,
  HOST_OPERATION_BUSY: 409,
  MIRA_ACCESS_STALE: 409,
  HOST_SCOPE_DENIED: 403,
  HOST_ORIGIN_INVALID: 403,
  HOST_METHOD_NOT_ALLOWED: 405,
  HOST_STATE_UNAVAILABLE: 503,
});
const fail = (code, status) =>
  Object.assign(new Error(code), { code, status: status ?? STATUS[code] });
const reply = (res, status, value) => {
  if (res.destroyed || res.writableEnded) return;
  const bytes = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(bytes.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(bytes);
};
const error = (res, status, code) =>
  reply(res, status, { error: { code, message: MESSAGES[code] ?? MESSAGES.HOST_STATE_UNAVAILABLE } });
const closed = (value, names) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === [...names].sort().join(",");
// R06-C2: the shared sized JSON reader.  Returns the frozen {value,bytes}
// pair so the decoder can apply the per-action byte law after parsing;
// readJson stays a thin value-only wrapper for the existing callers.
async function readJsonSized(req, hardLimit) {
  if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""))
    throw fail("HOST_INPUT_INVALID", 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > hardLimit) throw fail("HOST_INPUT_INVALID", 413);
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw fail("HOST_INPUT_INVALID", 400);
  }
  return Object.freeze({ value, bytes: size });
}
const readJson = async (req, limit) => (await readJsonSized(req, limit)).value;
// R06-E: the deliberate include path law at the decoder boundary: a closed
// string of 1..4096 UTF-16 code units, nonempty after trim, without NUL.
const pathInput = (value) =>
  typeof value === "string" &&
  value.length >= 1 &&
  value.length <= 4096 &&
  !value.includes("\0") &&
  value.trim() !== "";

export function createHostUiActions({ assertIncarnation = () => {} } = {}) {
  const actions = new WeakMap();
  return Object.freeze({
    run(kind, subject, signal, invoke) {
      if (
        !["access_set", "access_set_all", "access_capture", "locations_read", "locations_mutate"].includes(kind) ||
        typeof invoke !== "function" ||
        signal?.aborted
      )
        throw fail("HOST_ORIGIN_INVALID");
      assertIncarnation();
      const action = Object.freeze({});
      actions.set(action, { kind, subject, signal, consumed: false });
      return Promise.resolve()
        .then(() => invoke(action))
        .finally(() => actions.delete(action));
    },
    consume(action, kind, subject) {
      assertIncarnation();
      const record = actions.get(action);
      if (
        !record ||
        record.kind !== kind ||
        record.subject !== subject ||
        record.consumed ||
        record.signal?.aborted
      )
        throw fail("HOST_ORIGIN_INVALID");
      record.consumed = true;
      return record.signal;
    },
  });
}

export async function handleHostShieldHttp(req, res, { hostShield, actions, port } = {}) {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  // R06-A: route ownership is decided synchronously before any listener
  // allocation, body consumption or owner call; unowned routes fall through
  // untouched with zero listener operations.
  if (!/^\/\_runtime\/chats\/[^/]+\/access$/.test(url.pathname) && url.pathname !== "/_runtime/access" && url.pathname !== "/_runtime/host-locations" && url.pathname !== "/_runtime/host-locations/decision") return false;
  const origin = `http://127.0.0.1:${port}`;
  // R06-D: the exact actual-port Host is required; Origin is optional but,
  // when present, must equal the same origin.  Query/fragment are rejected
  // where the frozen route allows none.
  if (
    req.headers.host !== `127.0.0.1:${port}` ||
    (req.headers.origin !== undefined && req.headers.origin !== origin) ||
    url.search ||
    url.hash
  ) {
    error(res, url.search || url.hash ? 400 : 403, url.search || url.hash ? "HOST_INPUT_INVALID" : "HOST_ORIGIN_INVALID");
    return true;
  }
  const controller = new AbortController();
  req.once("aborted", () => controller.abort());
  try {
    if (url.pathname === "/_runtime/access") {
      if (req.method !== "PUT") {
        error(res, 405, "HOST_METHOD_NOT_ALLOWED");
        return true;
      }
      const value = await readJson(req, 4096);
      if (!closed(value, ["mode"]) || !["chat", "ask", "full"].includes(value.mode))
        throw fail("HOST_INPUT_INVALID", 400);
      const subject = Object.freeze({ mode: value.mode });
      const result = await actions.run("access_set_all", subject, controller.signal, (action) =>
        hostShield.setAllAccess(action, subject),
      );
      reply(res, 200, { access: result });
      return true;
    }
    const access = /^\/_runtime\/chats\/([^/]+)\/access$/.exec(url.pathname);
    if (access) {
      if (req.method !== "PUT") {
        error(res, 405, "HOST_METHOD_NOT_ALLOWED");
        return true;
      }
      // R06-D: exactly one nonempty conversation-ID segment of at most 512
      // UTF-8 bytes, decoded before owner/action creation.
      let conversationId;
      try {
        conversationId = decodeURIComponent(access[1]);
      } catch {
        throw fail("HOST_INPUT_INVALID", 400);
      }
      if (!conversationId || Buffer.byteLength(conversationId, "utf8") > 512)
        throw fail("HOST_INPUT_INVALID", 400);
      const value = await readJson(req, 4096);
      if (!closed(value, ["mode"]) || !["chat", "ask", "full"].includes(value.mode))
        throw fail("HOST_INPUT_INVALID", 400);
      const subject = Object.freeze({
        conversationId,
        mode: value.mode,
      });
      const result = await actions.run("access_set", subject, controller.signal, (action) =>
        hostShield.setAccess(action, subject),
      );
      reply(res, 200, { access: result });
      return true;
    }
    if (url.pathname === "/_runtime/host-locations") {
      if (req.method === "GET") {
        // R06-D: a GET accepts no nonempty body.
        let bodyBytes = 0;
        for await (const chunk of req) {
          bodyBytes += chunk.length;
          if (bodyBytes > 4096) throw fail("HOST_INPUT_INVALID", 413);
        }
        if (bodyBytes > 0) throw fail("HOST_INPUT_INVALID", 400);
        const subject = Object.freeze({});
        const value = await actions.run("locations_read", subject, controller.signal, (action) =>
          hostShield.locations(action, subject),
        );
        reply(res, 200, { locations: value.registry.locations, error: value.error ?? null });
        return true;
      }
      if (req.method !== "POST") {
        error(res, 405, "HOST_METHOD_NOT_ALLOWED");
        return true;
      }
      // R06-C2: one sized read; ordinary mutations bound at 4096 raw bytes,
      // only include_path may consume up to the 32768 outer bound.
      const { value, bytes } = await readJsonSized(req, 32768);
      if (value?.action !== "include_path" && bytes > 4096) throw fail("HOST_INPUT_INVALID", 413);
      if (value?.action === "pick") {
        // The frozen UI picker body is exactly {action:"pick"}: no id/path,
        // no extra key, nothing else.
        if (!closed(value, ["action"])) throw fail("HOST_INPUT_INVALID", 400);
      } else if (value?.action === "include_path") {
        if (!closed(value, ["action", "path"]) || !pathInput(value.path))
          throw fail("HOST_INPUT_INVALID", 400);
        // R06-E: the deliberate include intent header is checked before any
        // action creation, filesystem or registry work.
        if (req.headers["x-ui-action"] !== "include-location") throw fail("HOST_ORIGIN_INVALID");
      } else if (["include", "exclude", "remove"].includes(value?.action)) {
        if (!closed(value, ["action", "id"]) || typeof value.id !== "string" || !value.id)
          throw fail("HOST_INPUT_INVALID", 400);
      } else {
        throw fail("HOST_INPUT_INVALID", 400);
      }
      const subject = Object.freeze(value);
      const result = await actions.run("locations_mutate", subject, controller.signal, (action) =>
        hostShield.mutateLocations(action, subject),
      );
      reply(res, 200, {
        cancelled: result.cancelled === true,
        locations: result.registry.locations,
        error: result.error ?? null,
      });
      return true;
    }
    if (url.pathname === "/_runtime/host-locations/decision") {
      if (req.method !== "POST") {
        error(res, 405, "HOST_METHOD_NOT_ALLOWED");
        return true;
      }
      // R06-G/E: the decision needs no action token because it grants
      // nothing; the path law is the same deliberate include decoder.
      const { value } = await readJsonSized(req, 32768);
      const key = closed(value, ["path"]) ? "path" : closed(value, ["filePath"]) ? "filePath" : null;
      if (!key || !pathInput(value[key])) throw fail("HOST_INPUT_INVALID", 400);
      reply(
        res,
        200,
        await hostShield.locationDecision({ [key]: value[key], signal: controller.signal }),
      );
      return true;
    }
    return false;
  } catch (cause) {
    // R06-D: the frozen safe projections.  Retired/registry/unresolved
    // cleanup/unexpected failures map to the safe 503 while the internal
    // diagnostic stays owner-side; no stack or helper stderr escapes.
    const code = cause?.code;
    if (code === "HOST_INPUT_INVALID" || code === "HOST_LOCATION_INPUT_INVALID") {
      error(res, cause.status === 413 ? 413 : 400, "HOST_INPUT_INVALID");
    } else if (code === "HOST_LOCATION_UNKNOWN") {
      error(res, 404, "HOST_LOCATION_UNKNOWN");
    } else if (code === "HOST_OPERATION_BUSY" || code === "HOST_LOCATION_STALE") {
      error(res, 409, "HOST_OPERATION_BUSY");
    } else if (code === "MIRA_ACCESS_STALE") {
      error(res, 409, "MIRA_ACCESS_STALE");
    } else if (code === "HOST_SCOPE_DENIED") {
      error(res, 403, "HOST_SCOPE_DENIED");
    } else if (code === "HOST_ORIGIN_INVALID") {
      error(res, 403, "HOST_ORIGIN_INVALID");
    } else {
      error(res, 503, "HOST_STATE_UNAVAILABLE");
    }
    return true;
  }
}
