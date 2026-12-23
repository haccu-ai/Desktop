export class RouterClient {
  constructor({ port, bearer, signal }, prepareLibrary) { this.prepareLibrary = prepareLibrary; this.origin = `http://127.0.0.1:${port}`; this.bearer = bearer; this.signal = signal; }
  async request(path, options = {}) {
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(15_000), options.signal].filter(Boolean));
    const response = await fetch(`${this.origin}${path}`, { ...options, signal, headers: { ...(options.headers || {}), authorization: `Bearer ${this.bearer}` } });
    if (!response.ok) {
      try { await response.body?.cancel(); } catch {}
      throw new Error(`llama router ${path}: HTTP ${response.status}`);
    }
    return response;
  }
  async toolRequest(body, { signal } = {}) {
    if (!(signal instanceof AbortSignal) || !body || typeof body !== "object" || Array.isArray(body)
      || Object.keys(body).length !== 2 || !Object.hasOwn(body,"tool") || !Object.hasOwn(body,"params") || typeof body.tool !== "string" || !body.tool.length
      || !body.params || typeof body.params !== "object" || Array.isArray(body.params)) {
      throw new TypeError("MIRA_TOOL_REQUEST_INVALID");
    }
    const combined = AbortSignal.any([this.signal, signal].filter(Boolean));
    combined.throwIfAborted();
    return fetch(`${this.origin}/tools`, { method: "POST", redirect: "error", signal: combined,
      headers: { "content-type": "application/json", authorization: `Bearer ${this.bearer}` },
      body: JSON.stringify(body) });
  }
  async publicRequest(path, options = {}) {
    const signal = options.timeout === false ? AbortSignal.any([this.signal, options.signal].filter(Boolean)) : AbortSignal.any([this.signal, AbortSignal.timeout(15_000), options.signal].filter(Boolean));
    return fetch(`${this.origin}${path}`, { ...options, signal, headers: { ...(options.headers || {}) } });
  }
  proxyRequest(path, { method = "GET", headers = {}, bearer = false, signal, onIdleTimeout } = {}) {
    return new Promise((resolveProxy, rejectProxy) => {
      const sse = path.split("?")[0] === "/models/sse"; let settled = false; let response; let timer;
      const release = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); this.signal.removeEventListener("abort", abort); };
      const request = httpRequest(this.origin + path, { method, headers: { ...headers, ...(bearer ? { authorization: `Bearer ${this.bearer}` } : {}) } }, (incoming) => {
        response = incoming; if (!sse) resetIdle();
        resolveProxy({ statusCode: incoming.statusCode, headers: incoming.headers, body: incoming, resetIdle, suspendIdle, settle: () => { settled = true; release(); } });
      });
      const timeout = () => { if (settled || sse) return; const error = new Error("MIRA_UPSTREAM_TIMEOUT"); request.destroy(error); response?.destroy(error); onIdleTimeout?.(Boolean(response)); if (!response) { settled = true; release(); rejectProxy(error); } };
      const resetIdle = () => { if (sse || settled) return; clearTimeout(timer); timer = setTimeout(timeout, 15_000); };
      const suspendIdle = () => { clearTimeout(timer); timer = undefined; };
      const abort = () => { if(settled)return; settled = true; const error=new Error("MIRA_PROXY_ABORTED"); request.destroy(error); response?.destroy(error); release(); if(!response)rejectProxy(error); };
      signal?.addEventListener("abort", abort, { once: true }); this.signal.addEventListener("abort", abort, { once: true });
      request.once("error", (error) => { if (!settled && !response) { settled = true; release(); rejectProxy(error); } });
      if (!sse) resetIdle(); request.end();
    });
  }
  async json(path, options) { return (await this.request(path, options)).json(); }
  async props() { const value = await this.json("/props"); if (!value || typeof value !== "object" || Array.isArray(value) || value.role !== "router") throw new Error("MALFORMED_ROUTER_PROPS"); return value; }
  async models(options) { const value = await this.json("/models", options); if (!value || typeof value !== "object" || !Array.isArray(value.data)) throw new Error("MALFORMED_ROUTER_MODELS"); return value.data; }
  async reloadModels(options) { await this.prepareLibrary?.(); const value = await this.json("/models?reload=1", options); if (!value || typeof value !== "object" || !Array.isArray(value.data)) throw new Error("MALFORMED_ROUTER_MODELS"); return value.data; }
  async load(model, options = {}) { return this.json("/models/load", { ...options, method: "POST", headers: { ...options.headers, "content-type": "application/json" }, body: JSON.stringify(model) }); }
  async unload(model, options = {}) { return this.json("/models/unload?wait=1", { ...options, method: "POST", headers: { ...options.headers, "content-type": "application/json" }, body: JSON.stringify(model) }); }
}
import { request as httpRequest } from "node:http";
