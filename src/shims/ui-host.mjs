import {handlePackages} from "./pi-packages-http.mjs";
import {handleCodeSeam,handleEditor,handleReview} from "./codeseam-http.mjs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeTargetIdentity } from "../plugins/conversation-product/targets.mjs";
import { prepareUiHostAssets, bootstrapController, transformRoot, transformSw } from "./ui-host-assets.mjs";
import { handleProviderHttp } from "./provider-http.mjs";
import { handleHostShieldHttp } from "./host-shield-http.mjs";
import { createProjectsHttp } from "./projects-http.mjs";
import { createChatImportHttp } from "./chat-import-http.mjs";
import { handleRoleHttp } from "./role-http.mjs";
import { handleConnections,serverPage } from "./mcp-connections-http.mjs";
import { createToolHttp } from "./tool-http.mjs";
import { createConversationHttp } from "./conversation-http.mjs";
import { handleAppShellHttp } from "./app-shell-http.mjs";
import { handleLegalHttp } from "./legal-http.mjs";
import { handleSearchBrowserHttp } from "./search-browser-http.mjs";
import { createLegalAssets } from "./legal-assets.mjs";
import { createLocalModelHttp } from "./local-model-http.mjs";
import { handleReportUsageHttp } from "./report-usage-http.mjs";
import { proxyUpstream } from "./upstream-proxy.mjs";

export { bootstrapController };
const send = (res, status, body, headers = {}) => { res.writeHead(status, { "cache-control": "no-cache", "x-content-type-options": "nosniff", ...headers }); res.end(body); };
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const delegateError = (code, status, message) => Object.assign(new Error(message), { code, status, message }); // X02.4/K1/K2 frozen role-decoder delegates; no shared parser.
// R06 (C7-F01): exported so the exact delegate error-mapping law is testable
// without a full composition root.
export const createRoleDelegates = (conversation) => {
  const budgetMessages = new Map([["CONTEXT_CONFIGURATION_INVALID", ["Invalid context settings.", 400]], ["CONTEXT_CONFIGURATION_BUSY", ["Context settings are being saved.", 409]], ["CONTEXT_CONFIGURATION_UNAVAILABLE", ["Context settings are unavailable.", 503]], ["CONTEXT_CONFIGURATION_DURABILITY_UNCERTAIN", ["Context settings could not be confirmed. Restart before continuing.", 503]]]);
  // R22 U2 — reasoning owner/target surface: semantics stay in
  // conversation-product; the shim only maps closed codes to statuses.
  const roleMessages = new Map([
    ["MIRA_REASONING_INVALID", ["Invalid reasoning preference.", 400]],
    ["MIRA_REASONING_INPUT_INVALID", ["Invalid reasoning model.", 400]],
    ["MIRA_REASONING_UNAVAILABLE", ["Reasoning preferences are unavailable.", 409]],
    ["MIRA_REASONING_RETIRED", ["Reasoning preferences are retired.", 503]],
    ["MIRA_REASONING_WRITE_NOCHANGE", ["Reasoning preference write could not be confirmed.", 503]],
    ["MIRA_REASONING_WRITE_UNCERTAIN", ["Reasoning preference write could not be confirmed.", 503]],
    ["MIRA_TARGET_IDENTITY_INVALID", ["Invalid reasoning model.", 400]],
    ["MIRA_TARGET_UNAVAILABLE", ["Reasoning model unavailable.", 409]],
    ["MIRA_TARGET_PROJECTION_INVALID", ["Reasoning model unavailable.", 503]],
    ["MIRA_TARGET_IDENTITY_DUPLICATE", ["Reasoning model unavailable.", 503]],
  ]);
  const reply = (res, status, body) => { if (res.destroyed || res.writableEnded) return; res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" }); res.end(JSON.stringify(body)); };
  // C7-F01: the exact response object is passed into the mapper; the mapped
  // error keeps its source code and selected 400/409/503 status instead of
  // becoming an unbound-variable dispatch failure.
  const roleMapped = (res, error) => {
    if (error?.code === "MIRA_REASONING_INPUT_INVALID") return reply(res, 400, { error: { code: error.code, message: "Invalid reasoning model." } });
    const mapped = roleMessages.get(error?.code) ?? budgetMessages.get(error?.code);
    reply(res, mapped ? (error?.status === 413 ? 413 : mapped[1]) : 503, { error: { code: mapped ? error.code : "CONTEXT_CONFIGURATION_UNAVAILABLE", message: mapped ? mapped[0] : "Context settings are unavailable." } });
  };
  const fail = (res, error) => {
    if (error?.code === "MIRA_ORIGIN_INVALID") return reply(res, 403, { error: { code: error.code, message: "The request origin is not permitted." } });
    if (error?.code === "MIRA_ROLE_METHOD") return reply(res, 405, { error: { code: error.code, message: "This role operation is unavailable." } });
    roleMapped(res, error);
  };
  // R30 F03: the permissive optional-Origin guard tests explicit presence
  // (!== undefined), so a present-but-empty Origin is a wrong Origin and is
  // rejected before any owner call; absent or exact remains accepted.
  const guarded = (req, { port }) => { if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin !== undefined && req.headers.origin !== `http://127.0.0.1:${port}`)) throw delegateError("MIRA_ORIGIN_INVALID", 403, "origin"); };
  const drain = async (req, signal, limit) => { const chunks = []; let bytes = 0; for await (const chunk of req) { signal.throwIfAborted(); bytes += chunk.length; if (bytes > limit) throw delegateError("CONTEXT_CONFIGURATION_INVALID", 413, "too large"); chunks.push(chunk); } if (!chunks.length) return null; try { const value = JSON.parse(Buffer.concat(chunks).toString("utf8")); if (!value || typeof value !== "object" || Array.isArray(value)) throw 0; return value; } catch { throw delegateError("CONTEXT_CONFIGURATION_INVALID", 400, "invalid"); } };
  const identityFrom = (params, invalidCode) => {
    if (params.size === 1 && params.has("model")) { const identity = params.get("model"); if (!identity || !decodeTargetIdentity(identity)) throw delegateError(invalidCode, 400, "identity"); return identity; }
    throw delegateError(invalidCode, 400, "query");
  };
  const contextPolicy = async (req, res, { port, signal }) => {
    let url; try { url = new URL(req.url, "http://localhost"); } catch { return false; }
    if (url.pathname !== "/_runtime/context-budget") return false;
    try {
      guarded(req, { port });
      // R03-L (K3): PUT is the global budget intent — zero query parameters,
      // checked before body parsing or any owner call; GET keeps the optional
      // single model query for target-specific display.
      if (req.method === "PUT" && url.searchParams.size !== 0) throw delegateError("CONTEXT_CONFIGURATION_INVALID", 400, "query");
      const identity = url.searchParams.size === 0 ? null : identityFrom(url.searchParams, "CONTEXT_CONFIGURATION_INVALID");
      if (req.method === "GET") { if ((await drain(req, signal, 65536)) !== null) throw delegateError("CONTEXT_CONFIGURATION_INVALID", 400, "body"); reply(res, 200, await conversation.contextBudget.read(identity, signal)); }
      else if (req.method === "PUT") { if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) throw delegateError("CONTEXT_CONFIGURATION_INVALID", 400, "content-type"); const value = await drain(req, signal, 65536); if (value === null) throw delegateError("CONTEXT_CONFIGURATION_INVALID", 400, "body"); reply(res, 200, await conversation.contextBudget.update(null, value, signal)); }
      else throw delegateError("MIRA_ROLE_METHOD", 405, "method");
    } catch (error) { if (!signal.aborted && !res.destroyed) fail(res, error); }
    return true;
  };
  const reasoning = async (req, res, { port, signal }) => {
    let url; try { url = new URL(req.url, "http://localhost"); } catch { return false; }
    const migratePath = url.pathname === "/_runtime/reasoning-capabilities/migrate";
    if (url.pathname !== "/_runtime/reasoning-capabilities" && !migratePath) return false;
    try {
      guarded(req, { port });
      if (migratePath) {
        if (req.method !== "POST") throw delegateError("MIRA_ROLE_METHOD", 405, "method");
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) throw delegateError("MIRA_REASONING_INVALID", 400, "content-type");
        const value = await drain(req, signal, 65536);
        if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join(",") !== "entries") throw delegateError("MIRA_REASONING_INVALID", 400, "body");
        if (!Array.isArray(value.entries) || !value.entries.length || value.entries.length > 4096) throw delegateError("MIRA_REASONING_INVALID", 400, "entries");
        for (const entry of value.entries) {
          if (!entry || typeof entry !== "object" || Array.isArray(entry) || Object.keys(entry).sort().join(",") !== "level,modelId,provider") throw delegateError("MIRA_REASONING_INVALID", 400, "entry");
          for (const part of [entry.provider, entry.modelId, entry.level]) if (typeof part !== "string" || !part || part.length > 256) throw delegateError("MIRA_REASONING_INVALID", 400, "entry");
        }
        reply(res, 200, await conversation.reasoningCapabilities.migrate(value.entries));
        return true;
      }
      const identity = identityFrom(url.searchParams, "MIRA_REASONING_INPUT_INVALID");
      if (Buffer.byteLength(identity, "utf8") > 8192) throw delegateError("MIRA_REASONING_INPUT_INVALID", 400, "identity");
      if (req.method === "GET") {
        if ((await drain(req, signal, 65536)) !== null) throw delegateError("MIRA_REASONING_INPUT_INVALID", 400, "body");
        reply(res, 200, await conversation.reasoningCapabilities.capabilities(identity, signal));
      } else if (req.method === "PUT") {
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) throw delegateError("MIRA_REASONING_INVALID", 400, "content-type");
        const value = await drain(req, signal, 65536);
        if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join(",") !== "level" || typeof value.level !== "string" || !value.level) throw delegateError("MIRA_REASONING_INVALID", 400, "body");
        reply(res, 200, await conversation.reasoningCapabilities.setChoice(identity, value.level, signal));
      } else throw delegateError("MIRA_ROLE_METHOD", 405, "method");
    } catch (error) { if (!signal.aborted && !res.destroyed) fail(res, error); }
    return true;
  };
  return Object.freeze({ contextPolicy, reasoning });
};
export class UiHost {
  constructor({ repoRoot, port, router, contribution, status, local, composition, actions, shell, mcpSdk, retirementSignal, verifiedLlama }) { Object.assign(this, { repoRoot, port, router, contribution, status, local, composition, actions, shell, mcpSdk, retirementSignal, verifiedLlama }); } // R01-E — no incarnation-global hosted selected-target store in the shim.
  transformRoot(html) { return transformRoot(html, this.product ?? null); } transformSw(script) { return transformSw(script, this.revision); }
  async prepare() {
    const conversation = this.composition?.services?.conversationProduct;
    const toolInventory = conversation ? await conversation.http.readToolInventory(this.retirementSignal) : undefined;
    const assets = await prepareUiHostAssets({ repoRoot: this.repoRoot, router: this.router, toolInventory, verifiedLlama: this.verifiedLlama });
    const recipe = JSON.parse(await readFile(join(this.repoRoot, "config/ui-stock-source-bridge.json"), "utf8"));
    Object.assign(this, { revision: assets.revision, bootstrap: assets.bootstrap, cycleBridge: assets.cycleBridge, sw: assets.sw.toString("utf8"), root: assets.root.toString("utf8"), rootHeaders: assets.rootHeaders, stock: assets.stock, oldStockPath: recipe.stockPath, preparedAssets: assets });
  }
  async listen() {
    if (!this.preparedAssets) await this.prepare();
    const incarnationId = this.status()?.incarnationId; if (!uuid(incarnationId)) throw new Error("UI_INCARNATION_INVALID");
    this.incarnationId = incarnationId; const identity = `<script>globalThis.__miraPlanningPage=Object.freeze(${JSON.stringify({ v: 1, incarnationId, uiRevision: this.revision })});</script>`; // X02.4 per-incarnation identity; cycle bridge is a separate script before bootstrap.js.
    this.root = this.root.replace(/<\/head>/i, `${identity}<script src="/_runtime/ui-host/cycle-a.js"></script><script src="/_runtime/ui/bootstrap.js"></script></head>`);
    const conversation = this.composition.services.conversationProduct;
    // Existing actual-port Host/Origin check; the bound port is read per request.
    // R30 F03: permissive presence (!== undefined) — a present-but-empty
    // Origin is wrong and 403s before the delegate; the strict planner
    // routes below remain origin-required.
    const guard = (req) => { if (req.headers.host !== `127.0.0.1:${this.port}` || (req.headers.origin !== undefined && req.headers.origin !== `http://127.0.0.1:${this.port}`)) { const error = new Error("MIRA_ORIGIN_INVALID"); error.code = "MIRA_ORIGIN_INVALID"; error.status = 403; throw error; } };
    const delegates = createRoleDelegates(conversation);
    const uiActions = Object.freeze({ run: this.actions }); // X07 retained run issuer (closed {run} view).
    // X04: one legal owner is compiled from the fixed inventory, before any
    // listener is published; request handling then performs no file reads.
    // A missing prepared asset keeps the server available with the legal
    // owner safely unavailable (503), never a fabricated overview.
    try {
      this.legal = await createLegalAssets({ packageRoot: this.repoRoot, product: JSON.parse(await readFile(join(this.repoRoot, "config/product.json"), "utf8")) });
    } catch {
      this.legal = null;
    }
    this.tool = createToolHttp({ connections:this.composition.services.toolConnections, conversation: conversation.http, mcpSdk: this.mcpSdk, assertIncarnation: this.composition.assertIncarnation, retirementSignal: this.retirementSignal, guard });
    this.conversation = createConversationHttp({ conversation: conversation.http, continuity: this.composition.continuity, hostShield: this.composition.services.hostShield, actions: uiActions, assertIncarnation: this.composition.assertIncarnation, retirementSignal: this.retirementSignal, guard });
    this.localModels = createLocalModelHttp({ host: this, guard, send });
    this.proxies = new Set(); this.server = createServer(async (req, res) => {
      if (this.closing) { req.destroy(); return; }
      const url = new URL(req.url, "http://localhost"); const read = req.method === "GET" || req.method === "HEAD";
      try {
        if (url.pathname === "/_runtime/health" && read) {
          const base = this.status();
          const status = this.composition.continuity.hasLiveReply?.() ? { ...base, replyActive:true } : base;
          return send(res, status.blocked ? 503 : 200, JSON.stringify(status));
        }
        if (url.pathname === "/_runtime/ui/bootstrap.js" && read) return send(res, 200, this.bootstrap, { "content-type": "application/javascript" });
        if (url.pathname === "/_runtime/ui-host/cycle-a.js" && read) return send(res, 200, this.cycleBridge, { "content-type": "application/javascript" });
        // X02.6 — patched stock URL from prepared immutable bytes; old vendor path is 410.
        if (url.pathname === this.stock.path && read) { res.writeHead(200, { "content-type": "application/javascript", "cache-control": "public, max-age=31536000, immutable", "etag": `"sha256-${this.stock.sha256}"`, "x-content-type-options": "nosniff", "content-length": String(this.stock.body.length) }); return res.end(req.method === "HEAD" ? "" : this.stock.body); }
        if (url.pathname === this.oldStockPath) return send(res, 410, "gone");
        if (await handleReportUsageHttp(req, res, url, { port: this.port, guard, send, generateReport: (body, signal) => this.composition.services.generateReport(body, signal), replyUsage: (chat, row) => conversation.replyUsage(chat, row) })) return;
        if (await this.localModels.handle(req, res, url)) return;
        if (url.pathname.startsWith("/_runtime/ui/") && read) { const name = url.pathname.slice("/_runtime/ui/".length); if (!Object.hasOwn(this.preparedAssets.modules, name)) return send(res, 404, "not found"); return send(res, 200, this.preparedAssets.modules[name], { "content-type": "application/javascript" }); }
        if (await handleSearchBrowserHttp(req, res, { port: this.port, page: { incarnationId: this.incarnationId, uiRevision: this.revision }, open: this.composition.openSearchBrowser })) return;
        if (await handleLegalHttp(req, res, { assets: this.legal, port: this.port })) return;
        if (await handleProviderHttp(req, res, { providers: this.composition.services.providerProfiles, port: this.port })) return;
        if (await handleHostShieldHttp(req, res, { hostShield: this.composition.services.hostShield, actions: uiActions, port: this.port })) return;
        if (await this.projects.handle(req, res)) return;
        if (url.pathname === "/_runtime/pi-packages") return await handlePackages(req,res,{
          catalog:this.composition.services.piPackages, port:this.port, send, url, assertCurrent:this.composition.assertIncarnation
        });
        if (url.pathname === "/_runtime/mcp-connections") return await handleConnections(req,res,{
          catalog:this.composition.services.mcpConnections, port:this.port, send, url, assertCurrent:this.composition.assertIncarnation
        });
        if (["/_runtime/codeseam","/_runtime/codeseam/editor","/_runtime/codeseam/review"].includes(url.pathname)) {
          const handle=url.pathname.endsWith("/editor")?handleEditor:url.pathname.endsWith("/review")?handleReview:handleCodeSeam;
          return await handle(req,res,{
            catalog:this.composition.services.codeSeam, workspaceUi:this.composition.services.workspaceUi, uiActions, hostShield:this.composition.services.hostShield, port:this.port, send, url, assertCurrent:this.composition.assertIncarnation
          });
        }
        if (this.chatImport && await this.chatImport.handle(req, res)) return;
        if (await handleRoleHttp(req, res, { roles: this.composition.services.mirabile, contextPolicy: delegates.contextPolicy, reasoning: delegates.reasoning, port: this.port, page: { incarnationId: this.incarnationId, uiRevision: this.revision } })) return;
        if (await this.tool.handle(req, res, url)) return;
        if (await this.conversation.handle(req, res, url)) return;
        // R06-B: UiHost delegates exclusively to the exact app-shell owner;
        // no ad-hoc window-state or exit fallback branch remains.
        if (await handleAppShellHttp(req, res, { shell: this.shell, port: this.port, incarnationId: this.incarnationId })) return;
        if (url.pathname.startsWith("/_runtime/")) return send(res, 404, "not found");
        if (!read) return send(res, 405, "method not allowed");
        const local=(body,type,tag,extra={})=>{const headers={"content-type":type,"cache-control":"no-cache",etag:tag,...extra};const match=(req.headers["if-none-match"]||"").split(",").some((v)=>v.trim()==="*"||v.trim().replace(/^W\//,"")===tag);if(match){res.writeHead(304,headers);return res.end();}res.writeHead(200,headers);res.end(req.method==="HEAD"?"":body);};
        if (url.pathname === "/" || url.pathname === "/index.html") {
          const page=await serverPage(this.root,this.composition.services.toolConnections);
          const suffix=page.revision?"-"+page.revision:"";
          return local(page.root,"text/html; charset=utf-8",`"mira-${this.revision}-${this.incarnationId}${suffix}"`,{...this.rootHeaders,"cache-control":"no-store"});
        }
        if (url.pathname === "/sw.js") return local(this.sw,"application/javascript",`"mira-sw-${this.revision}"`);
        const icon = this.preparedAssets.windowIcons.get(url.pathname);
        if (icon) return local(icon[0],icon[1],`"mira-icon-${this.revision}-${url.pathname.slice(1)}"`);
        const presentationAsset = this.preparedAssets.presentation?.get(url.pathname);
        if (presentationAsset) return local(presentationAsset.body, presentationAsset.contentType, `"sha256-${presentationAsset.sha256}"`);
        // A frozen presentation never mixes in assets from a newer vendor UI.
        if (this.preparedAssets.presentation && url.pathname.startsWith("/_app/")) return send(res, 404, "not found");
        await proxyUpstream(req, res, url, { router: this.router, proxies: this.proxies, send }); // R01-E — ordinary upstream proxy; no hosted-selection reload announcements.
      } catch (error) {
        process.stderr.write(`MIRA_UI_DISPATCH_FAILED ${error?.code || "UNEXPECTED"} ${error?.message || ""}\n`);
        if (res.headersSent) { if (!res.writableEnded) res.destroy(); return; }
        send(res, 500, JSON.stringify({ error: { code: "MIRA_UI_DISPATCH_FAILED", message: "The local service is unavailable." } }), { "content-type": "application/json" });
      }
    });
    await new Promise((ok, bad) => this.server.listen(this.port, "127.0.0.1", ok).once("error", bad));
    this.port = this.server.address().port;
    // R05-E: the adapter is constructed only once the actual bound port is
    // known, so its same-origin guard references the real authority.
    this.projects = createProjectsHttp({ readLocalTargets: () => this.local?.selection?.modelTargets().modelTargets.items ?? [], projects: this.composition.services.projectsRag, files: { open: this.composition.services.projectsRag.exports.openSource, email: this.composition.services.projectsRag.exports.emailSource }, port: this.port });
    this.chatImport = this.composition.services.chatImport ? createChatImportHttp({ chatImport: this.composition.services.chatImport, port: this.port }) : null;
  }
  async close() { if(this.closePromise)return this.closePromise; this.closing=true; this.closePromise=(async()=>{if(this.tool)this.tool.beginRetire();if(!this.server||!this.server.listening){if(this.tool)await this.tool.quiesce();return;}const closed=new Promise((resolveClose,reject)=>this.server.close((error)=>error?reject(error):resolveClose()));for(const controller of this.proxies)controller.abort();const deadline=Date.now()+15_000;while(this.proxies.size){if(Date.now()>deadline)throw new Error("MIRA_UIHOST_PROXY_NOT_QUIESCENT");await new Promise((done)=>setTimeout(done,10));}this.server.closeAllConnections();await closed;if(this.proxies.size)throw new Error("MIRA_UIHOST_PROXY_NOT_QUIESCENT");if(this.tool)await this.tool.quiesce();})();return this.closePromise; } // R04-N: the tool HTTP cleanup join is part of the host close
}
