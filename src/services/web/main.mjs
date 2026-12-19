#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as dns from "node:dns";
import * as http from "node:http";
import * as https from "node:https";
import { createDocumentDependencies } from "../../plugins/projects-rag/documents/dependencies.mjs";
import { createPublicRequest } from "./public-request.mjs";
import { createWebReadable } from "./readable.mjs";
import { createSystemBrowserSearch } from "./system-browser-search.mjs";

import { createSearchSession } from './search-session.mjs';

const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
// The production transport seam: Node's callback-style dns.lookup is adapted
// to the requester's promise contract, and the request constructor is chosen
// from the URL protocol — the selected Web transport accepts both HTTP and
// HTTPS, and http.request on an https URL rejects with ERR_INVALID_PROTOCOL.
export const productionLookup = (hostname, options) => new Promise((resolve, reject) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return reject(error);
    resolve(Array.isArray(addresses) ? addresses : [{ address: addresses, family: 4 }]);
  });
});
export const productionRequest = (target, options, ...rest) => (target instanceof URL && target.protocol === "https:" ? https.request : http.request)(target, options, ...rest);

// Registration binds the two declared bare Web tools to the already-owned
// requester/readable capabilities with the actual input shapes; the MCP
// invocation signal is forwarded into the one whole-request owner, never
// dropped at the wire.
export function registerWebTools({ server, z, requester, readable, search } = {}) {
  if (!server || typeof server.registerTool !== "function" || !z || typeof z.strictObject !== "function" || typeof z.string !== "function" || typeof z.number !== "function" ||
      !requester || typeof requester.get !== "function" || !readable || typeof readable.read !== "function" || typeof search !== "function") fail("MIRA_WEB_SERVICE_DEPENDENCY_INVALID");
  server.registerTool("search_web", { title: "Search the web", description: "Search Google through the connected browser and return rendered source links. Report verification challenges truthfully.",
    inputSchema: z.strictObject({ query: z.string().min(1).max(500).describe("Search query"), maxResults: z.number().int().min(1).max(10).optional().describe("Maximum results to return") }) }, async ({ query, maxResults }, extra) => {
    return search({ query, maxResults: maxResults ?? 5 }, { signal: extra?.signal });
  });
  server.registerTool("fetch_web_page", { title: "Read a web page", description: "Read a public web page in bounded text pages. Responses report a next offset when more text is available; pass that offset to read onward. maxCharacters is an upper limit, not a request to put a whole document in context. Private network URLs are blocked.",
    inputSchema: z.strictObject({ url: z.string().min(1).max(8192).describe("Public HTTP or HTTPS URL"), maxCharacters: z.number().int().min(1000).max(50000).optional().describe("Maximum characters to return; each page is at most 6000 characters"), offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().describe("Readable-text offset returned by the previous page; default 0") }) }, async ({ url, maxCharacters, offset }, extra) => {
    const response = await requester.get(url, { signal: extra?.signal });
    return { content: [{ type: "text", text: readable.read({ url: response.url.href, contentType: response.headers["content-type"] || "", bytes: response.bytes, maxCharacters, offset }) }] };
  });
  return Object.freeze({ toolNames: Object.freeze(["search_web", "fetch_web_page"]) });
}

export async function main() {
  const env = process.env;
  const payloadRoot = env.MIRA_DOCUMENT_PAYLOAD_ROOT, artifactId = env.MIRA_DOCUMENT_ARTIFACT_ID, manifestPath = env.MIRA_DOCUMENT_MANIFEST_PATH;
  // The DP16 fixed Web facts are the verified payload facts only: Web never
  // receives Documents root/secret/epoch and never invents them.
  if (!payloadRoot || !artifactId || !manifestPath || env.MIRA_DOCUMENT_ROOT || env.MIRA_DOCUMENT_SCOPE_SECRET || env.MIRA_DOCUMENT_LAUNCH_EPOCH) fail("MIRA_WEB_ENV_INVALID");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.artifactId !== artifactId || typeof manifest.component !== "string" || !manifest.component) fail("MIRA_WEB_ENV_INVALID");
  const verifiedDocuments = Object.freeze({ component: manifest.component, root: payloadRoot, artifactId, manifest: Object.freeze(manifest) });
  const deps = createDocumentDependencies(verifiedDocuments);
  // One guarded bootstrap: every constructed owner/descriptor is joined on any
  // bootstrap failure, and the original and cleanup errors are both preserved.
  // One cached join promise is shared by shutdown, EOF, transport closure and
  // bootstrap failure.
  const owners = [];
  let joinPromise = null;
  const joinOwners = () => {
    joinPromise ??= Promise.allSettled(owners.map((owner) => (owner.close ? owner.close() : owner.dispose())));
    return joinPromise;
  };
  try {
    const requester = createPublicRequest({ lookup: productionLookup, request: productionRequest, ipaddr: deps.requirePublic("ipaddr.js") });
    const readable = createWebReadable({ cheerio: deps.requirePublic("cheerio") });
    const { McpServer } = await deps.importPublic("@modelcontextprotocol/sdk/server/mcp.js");
    const { StdioServerTransport } = await deps.importPublic("@modelcontextprotocol/sdk/server/stdio.js");
    const z = deps.requirePublic("zod/v4");
    if (!env.MIRA_WEB_BROWSER_ROOT?.startsWith("/")) fail("MIRA_WEB_ENV_INVALID");
    const session = createSearchSession({
      dataRoot:env.MIRA_WEB_BROWSER_ROOT, hostRoot:env.MIRA_WINDOWS_BROWSER_HOST,
      windowsDataRoot:env.MIRA_WINDOWS_BROWSER_DATA_ROOT, repoRoot:fileURLToPath(new URL('../../../',import.meta.url))
    });
    const browserSearch = createSystemBrowserSearch(session);
    owners.push(browserSearch);
    const server = new McpServer({ name: "mira-web", version: "1.0.0" });
    const transport = new StdioServerTransport();
    owners.push({ close: () => transport.close() });
    let closing = false;
    const shutdown = () => {
      // One cached shutdown join; EOF, transport closure and signals all
      // initiate the same join and cannot restart it.
      if (closing) return;
      closing = true;
      void joinOwners().then((results) => {
        if (results.some((result) => result.status === "rejected")) process.exitCode = 1;
        return transport.close();
      }).catch(() => { process.exitCode = 1; });
    };
    process.once("SIGTERM", () => shutdown());
    process.once("SIGINT", () => shutdown());
    // The pinned stdio transport does not listen for stdin EOF itself; the
    // entrypoint initiates the same cached shutdown join when it happens.
    process.stdin.on("end", () => shutdown());
    registerWebTools({ server, z, requester, readable, search: browserSearch.search });
    // Application-only capability, excluded from every model projection.
    // Guarded UI show/cancel and the admitted search's result check share it.
    server.registerTool("browser_control", { description: "HACCU Desktop application only: manage a pending Google verification.", inputSchema: z.strictObject({ action: z.enum(["show", "result", "cancel", "close", "signin", "setup-state", "skip-setup"]), verificationId: z.string().uuid().optional() }) }, async ({ action, verificationId }) => action === "result" ? browserSearch.result(verificationId) : ({ content: [{ type: "text", text: JSON.stringify(action === "setup-state" ? await browserSearch.setupState() : action === "skip-setup" ? await browserSearch.skipSetup() : action === "signin" ? await browserSearch.signin() : action === "show" ? await browserSearch.show(verificationId) : action === "cancel" ? await browserSearch.cancel(verificationId) : (await browserSearch.close(), { closed: true })) }] }));
    server.onclose = () => shutdown();
    await server.connect(transport);
    // Bounded diagnostics on stderr only; never a payload path or content.
    console.error("Mira web MCP server ready");
  } catch (bootstrapError) {
    const results = await joinOwners();
    const failures = results.filter((result) => result.status === "rejected").map((result) => result.reason);
    if (failures.length) {
      const aggregate = new Error("MIRA_WEB_BOOTSTRAP_FAILED");
      aggregate.code = "MIRA_WEB_BOOTSTRAP_FAILED";
      aggregate.cause = [bootstrapError, ...failures];
      throw aggregate;
    }
    throw bootstrapError;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main().catch((error) => { console.error(error?.code ?? "MIRA_WEB_EXITED"); process.exitCode = 1; });
