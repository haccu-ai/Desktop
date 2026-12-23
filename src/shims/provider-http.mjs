const prefix = "/_runtime/models/providers";
const errors = Object.freeze({
  PROVIDER_INPUT_INVALID: [400, "Invalid provider input"], PROVIDER_UNKNOWN: [404, "Unknown provider"],
  PROVIDER_OPERATION_BUSY: [409, "A provider operation or response is already in progress"],
  PROVIDER_RUNTIME_RETIRED: [503, "Provider service is unavailable"], PROVIDER_NOT_ACTIVE: [503, "Provider service is unavailable"],
  PROVIDER_OPERATION_FAILED: [502, "Could not connect to the provider. Check the credential and try again."],
  PROVIDER_OPERATION_CANCELLED: [409, "Provider operation cancelled"],
  PROVIDER_CREDENTIAL_SYNC_FAILED: [503, "Credential state changed but could not be synchronized. Refresh before continuing."],
  PROVIDER_ORIGIN_INVALID: [403, "The request origin is not permitted"],
  PROVIDER_METHOD_NOT_ALLOWED: [405, "This provider operation is unavailable"],
  PROVIDER_LOGIN_CONFLICT: [409, "The sign-in interaction is no longer available"],
  PROVIDER_PROFILE_STATE_UNAVAILABLE: [503, "Provider profiles are unavailable"],
  PROVIDER_PROFILE_DURABILITY_UNCERTAIN: [503, "Provider profile state could not be confirmed. Restart before continuing"],
  PROVIDER_PROFILE_CLEANUP_REQUIRED: [503, "Provider profile cleanup is required before continuing"],
  PROVIDER_MODEL_NO_LONGER_LISTED: [409, "This model is no longer listed. Find models again and choose another."],
  PROVIDER_PROFILE_LIMIT: [400, "Provider profile limits exceeded"],
  PROVIDER_MODEL_INPUT_INVALID: [400, "Invalid model details"],
  PROVIDER_PROFILE_REVISION_EXHAUSTED: [409, "Provider profile revision limit reached"],
  PROVIDER_PROFILE_UNAVAILABLE: [409, "The provider profile is unavailable"],
  PROVIDER_AUTH_PROMPT_UNSUPPORTED: [503, "The provider requires an unsupported sign-in interaction"],
  PROVIDER_CREDENTIAL_STATE_UNREADABLE: [503, "Credential state could not be read"],
});
const invalid = (status = 400) => Object.assign(new Error("PROVIDER_INPUT_INVALID"), { code: "PROVIDER_INPUT_INVALID", bodyStatus: status });
const reply = (res, status, body) => {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(JSON.stringify(body));
};
function fail(res, failure) {
  const code = Object.hasOwn(errors, failure?.code || "") ? failure.code : "PROVIDER_OPERATION_FAILED";
  const [status, message] = errors[code];
  reply(res, code === "PROVIDER_INPUT_INVALID" && failure.bodyStatus === 413 ? 413 : status, { error: { code, message } });
}
async function body(req, limit, keys) {
  if (limit && !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) throw invalid();
  const chunks = []; let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length; if (bytes > limit) throw invalid(limit ? 413 : 400);
    chunks.push(chunk);
  }
  if (!limit) return undefined;
  let value;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); } catch { throw invalid(); }
  if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).sort().join(",") !== [...keys].sort().join(",")) throw invalid();
  return value;
}
const methodError = () => ({ code: "PROVIDER_METHOD_NOT_ALLOWED" });
const unavailable = () => ({ code: "PROVIDER_RUNTIME_RETIRED" });
function segment(value) {
  let decoded; try { decoded = decodeURIComponent(value); } catch { throw invalid(); }
  if (!/^[a-zA-Z0-9_-]+$/.test(decoded)) throw invalid();
  return decoded;
}

export async function handleProviderHttp(req, res, { providers, oauth = providers?.oauth, port }) {
  let url;
  try { url = new URL(req.url, "http://localhost"); } catch { return false; }
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/")) return false;
  const origin = `http://127.0.0.1:${port}`;
  if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin && req.headers.origin !== origin)) {
    fail(res, { code: "PROVIDER_ORIGIN_INVALID" }); return true;
  }
  const controller = new AbortController(), socket = req.socket;
  const abort = () => controller.abort();
  req.once("aborted", abort); res.once("close", abort); socket.once("close", abort);
  try {
    if (req.aborted || res.destroyed) abort();
    if (url.search || url.hash) throw invalid();
    if (!providers) throw unavailable();
    const parts = url.pathname.slice(prefix.length).split("/").slice(1).map(segment);
    const verb = req.method, options = { signal: controller.signal };
    if (parts.length === 1 && parts[0] === "sampling") {
      if (verb === "GET") {
        await body(req, 0);
        reply(res, 200, providers.sampling.list());
      } else if (verb === "PUT") {
        if (req.headers.origin !== origin) throw { code: "PROVIDER_ORIGIN_INVALID" };
        const value = await body(req, 8192, ["provider","model","values"]);
        reply(res, 200, await providers.sampling.save(value,options));
      } else throw methodError();
      return true;
    }
    if (!parts.length) {
      if (verb !== "GET") throw methodError();
      await body(req, 0); reply(res, 200, await providers.snapshot()); return true;
    }
    if (["openai-codex", "openai-chatgpt"].includes(parts[0]) && parts[1] === "login") {
      if (!oauth) throw unavailable();
      if (parts.length === 2 && verb === "POST") {
        await body(req, 64, []); controller.signal.throwIfAborted();
        reply(res, 202, oauth.start(parts[0])); return true;
      }
      if (parts.length === 2 && verb === "GET") { await body(req, 0); reply(res, 200, oauth.latest(parts[0])); return true; }
      if (parts.length === 3 && verb === "GET") { await body(req, 0); reply(res, 200, oauth.get(parts[2], parts[0])); return true; }
      if (parts.length === 3 && verb === "DELETE") { await body(req, 0); reply(res, 200, await oauth.cancel(parts[2], parts[0])); return true; }
      if (parts.length === 4 && parts[3] === "respond" && verb === "POST") {
        const input = await body(req, parts[0] === "openai-chatgpt" ? 16384 : 256, ["value"]); controller.signal.throwIfAborted();
        reply(res, 200, oauth.respond(parts[2], input.value, parts[0])); return true;
      }
      if (parts.length === 4 && parts[3] === "open" && verb === "POST") {
        await body(req, 0); controller.signal.throwIfAborted(); reply(res, 200, await oauth.open(parts[2], parts[0])); return true;
      }
      throw methodError();
    }
    if (parts[0] === "compatible") {
      if (parts.length === 1 && verb === "POST") {
        const value = await body(req, 8192, ["name", "baseUrl", "authMode"]);
        reply(res, 200, await providers.create(value, options)); return true;
      }
      if (parts.length === 3 && parts[1].startsWith("mira-compatible-") && parts[2] === "connection" && verb === "PUT") {
        const value = await body(req, 128, ["connected"]);
        reply(res, 200, await providers.setConnected(parts[1], value.connected, options)); return true;
      }
      if (parts.length === 2 && parts[1].startsWith("mira-compatible-")) {
        if (verb === "PUT") {
          const value = await body(req, 8192, ["name", "baseUrl", "authMode"]);
          reply(res, 200, await providers.edit(parts[1], value, options)); return true;
        }
        if (verb === "DELETE") { await body(req, 0); reply(res, 200, await providers.remove(parts[1], options)); return true; }
      }
      throw methodError();
    }
    if (parts.length === 2) {
      const [id, action] = parts;
      if (id === "openai" && action === "key-page" && verb === "POST") {
        await body(req, 0);
        if (!oauth) throw unavailable();
        await oauth.openKeyPage(controller.signal);
        reply(res, 200, {opened:true}); return true;
      }
      if (action === "environment" && verb === "POST") {
        await body(req, 0); reply(res, 200, await providers.reconnectEnvironment(id, options)); return true;
      }
      if (action === "credential" && verb === "PUT") {
        if (id === "openai-codex") throw methodError();
        const value = await body(req, 16384, ["apiKey"]);
        reply(res, 200, await providers.connect(id, value.apiKey, options)); return true;
      }
      if (action === "credential" && verb === "DELETE") { await body(req, 0); reply(res, 200, await providers.disconnect(id, options)); return true; }
      if (action === "refresh" && verb === "POST") { await body(req, 0); reply(res, 200, await providers.refresh(id, options)); return true; }
      if (["sampling-defaults","choices"].includes(action) && verb === "POST" && id.startsWith("mira-compatible-")) {
        if (req.headers.origin !== origin) throw { code: "PROVIDER_ORIGIN_INVALID" };
        const value = await body(req, 8192, ["model"]);
        reply(res, 200, action === "choices"
          ? await providers.listChoices(id,{...options,model:value.model})
          : await providers.samplingDefaults(id,value.model,options)); return true;
      }
      if (action === "choices" && verb === "GET" && id.startsWith("mira-compatible-")) {
        await body(req, 0); reply(res, 200, await providers.listChoices(id, options)); return true;
      }
      if (action === "choose-model" && verb === "PUT" && id.startsWith("mira-compatible-")) {
        const value = await body(req, 8192, ["model", "context"]);
        reply(res, 200, await providers.chooseModel(id, value, options)); return true;
      }
      if (action === "models" && verb === "PUT") {
        if (!id.startsWith("mira-compatible-")) throw methodError();
        const value = await body(req, 4 * 1024 * 1024, ["models"]);
        reply(res, 200, await providers.replaceModels(id, value, options)); return true;
      }
    }
    throw methodError();
  } catch (failure) {
    // Preserve the socket long enough to deliver a bounded-body error, then close it.
    if (failure?.bodyStatus && !res.headersSent) res.setHeader("connection", "close");
    fail(res, failure); return true;
  }
  finally { req.off("aborted", abort); res.off("close", abort); socket.off("close", abort); }
}
