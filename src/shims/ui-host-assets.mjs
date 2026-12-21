// X02 — one UiHost asset preparation (S-UI-HOST mechanism). Reads the exact
// allowlisted inventory once, performs the v4 stock-source transformation and
// the shared revision computation, and returns frozen prepared assets. No
// listener, filesystem watcher, plugin registry or second revision authority.
import { readCheckedFile } from "../lib/checked-read.mjs";
import { productRevision } from "../../scripts/product-metadata.mjs";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { UI_MODULE_NAMES, compositeUiRevision } from "../ui-assets.mjs";
import { createStockSourceAsset } from "./stock-source-asset.mjs";
import { readFrozenUiPresentation } from "./frozen-ui-presentation.mjs";

import { curtainCss } from "../ui/mira-css.generated.js";
import { iconLink, windowIconAssets, refreshIconPrecache } from "./window-icons.mjs";
// Existing curtain/controller bytes — the shared revision owns these exact
// bytes; ui-host.mjs re-exports them for existing callers.
export const bootstrapController = `<style id="local-ui-bootstrap-curtain-style">${curtainCss}</style><script id="local-ui-bootstrap-curtain-bridge">(()=>{"use strict";const steps=["bootstrap-script","main-module","dom-ready","projects","personas","knowledge","runtime-health","runtime-props","model-targets","controls-reconciled"];let next=0,terminal="",timer;const curtain=()=>document.getElementById("local-ui-bootstrap-curtain");const fallback=()=>{if(terminal)return;terminal="failed";document.documentElement.dataset.localUiReady="failed";const node=curtain();if(node)node.textContent="HACCU Desktop could not finish starting."};const progress=(step)=>{if(terminal)return;if(step!==steps[next])return fallback();next+=1};const ready=()=>{if(terminal||next!==steps.length)return fallback();terminal="ready";clearTimeout(timer);curtain()?.remove();document.documentElement.dataset.localUiReady="true"};globalThis.__localUiBootstrap=Object.freeze({progress,ready,failed:fallback});timer=setTimeout(fallback,5000)})()</script>`;
const invalid = (code) => { const error = new Error(code); error.code = code; throw error; };
const vendorBytes = async (response) => { if (!response || response.status !== 200) invalid("MIRA_UI_VENDOR_ASSET_UNAVAILABLE"); return Buffer.from(await response.arrayBuffer()); };
// X02.5 — first 16 hex of SHA256 over the ordered values, each UTF-8 + NUL.
const revisionOf = (values) => { const hash = createHash("sha256"); for (const value of values) hash.update(value, "utf8").update("\0"); return hash.digest("hex").slice(0, 16); };
// X02.4 — the existing MIRA root insertions (curtain/controller, preload,
// title) over the stock-rewritten root; unique head/body anchors enforced.
// The per-incarnation identity script and the two script tags stay with the
// listener; no second copy of any nonvisual adapter is ever inserted.
export function transformRoot(html, product) {
  const count = (pattern) => [...html.matchAll(pattern)].length;
  if (count(/<head\b[^>]*>/ig) !== 1) invalid("UI_HEAD_ANCHOR_INVALID");
  if (count(/<body\b[^>]*>/ig) !== 1) invalid("UI_BODY_ANCHOR_INVALID");
  const titleCount = count(/<title\b[^>]*>[\s\S]*?<\/title>/ig);
  if (titleCount > 1) invalid("UI_TITLE_ANCHOR_INVALID");
  const title = product?.displayVersion ? `${product.name} ${product.displayVersion}` : [product?.name, product?.version, product?.releaseLabel].filter(Boolean).join(" ");
  const withTitle = titleCount === 1 ? html.replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, `<title>${title}</title>`) : html.replace(/<\/head>/i, `<title>${title}</title></head>`);
  const brandedHead = withTitle.replace(/<link\b[^>]*\brel="icon"[^>]*>/gi, "");
  return brandedHead.replace(/<head\b[^>]*>/i, (match) => `${match}${iconLink}<link rel="preload" href="/_runtime/ui/bootstrap.js" as="script">${bootstrapController}`).replace(/<body\b[^>]*>/i, (match) => `${match}<section id="local-ui-bootstrap-curtain" class="mira-curtain" role="status" aria-live="polite" aria-busy="true">Starting HACCU Desktop…</section>`);
}
// X02.5 — the existing unique root-precache substitution, applied with the
// shared revision on the already stock-rewritten service worker.
export function transformSw(script, revision) {
  const matches = [...script.matchAll(/url:"\.\/",revision:"[^"]+"/g)];
  if (matches.length !== 1) invalid("UI_SW_ANCHOR_INVALID");
  const liveRequests = `self.addEventListener("fetch",event=>{const url=new URL(event.request.url);if(url.origin===self.location.origin&&(event.request.mode==="navigate"||url.pathname==="/"||url.pathname==="/index.html"||/^\\/(?:_runtime|v1|health|props|models|tools|slots|cors-proxy)(?:\\/|$)/.test(url.pathname))){event.respondWith(fetch(event.request));event.stopImmediatePropagation();}});\n`;
  return liveRequests + refreshIconPrecache(script, revision).replace(/url:"\.\/",revision:"[^"]+"/, `url:"./",revision:"${revision}"`);
}
// v5 stock overlay: the served body is a member of the verified llama
// runtime payload. It must be manifest-listed, hash-exact, mode 0644, and
// physically present under the verified root with no symlinked ancestor
// (traversal or symlink substitution is rejected before any listen).
async function readVerifiedUiBundleMember(verifiedLlama, recipe) {
  if (!verifiedLlama || verifiedLlama.component !== "llama-runtime-linux-x86_64-cuda" || verifiedLlama.artifactId !== recipe.vendorArtifact || !verifiedLlama.manifest)
    invalid("MIRA_UI_STOCK_OVERLAY_INVALID");
  const member = verifiedLlama.manifest.files.find((file) => file.path === recipe.miraBundlePath);
  if (!member || member.mode !== 0o644 || member.sha256 !== recipe.servedSha256)
    invalid("MIRA_UI_STOCK_OVERLAY_INVALID");
  const path = join(verifiedLlama.root, recipe.miraBundlePath);
  if (!path.startsWith(verifiedLlama.root + "/")) invalid("MIRA_UI_STOCK_OVERLAY_INVALID");
  let cursor = path;
  while (cursor.startsWith(verifiedLlama.root + "/")) {
    const info = await lstat(cursor);
    if (info.isSymbolicLink()) invalid("MIRA_UI_STOCK_OVERLAY_INVALID");
    cursor = dirname(cursor);
  }
  const info = await lstat(path);
  if (!info.isFile() || (info.mode & 0o7777) !== 0o644) invalid("MIRA_UI_STOCK_OVERLAY_INVALID");
  return await readCheckedFile(path, info);
}
export async function prepareUiHostAssets({ repoRoot, router, toolInventory, verifiedLlama }) {
  const nonvisual = ["cycle-a-browser-bridge.js", "media-capability-bridge.js", "browser-source-bridge.js", "browser-cancellation-bridge.js", "browser-turn-path.js", "tool-wire-parser.js", "tool-wire-adapter.js", "browser-persisted-receipt.js", "stock-tool-settings.js"];
  const [productBytes, legalBytes, textBytes, recipeBytes, moduleEntries, files, cycleBridge, mediaBridge, sourceBridge, cancellationBridge, turnPath, wireParser, wireAdapter, persistedReceipt, stockToolSettings] = await Promise.all([
    readFile(join(repoRoot, "config/product.json")),
    readFile(join(repoRoot, "config/legal.json")),
    readFile(join(repoRoot, "config/ui-text.json")),
    readFile(join(repoRoot, "config/ui-stock-source-bridge.json")),
    Promise.all(UI_MODULE_NAMES.map(async name => [name, await readFile(join(repoRoot, "src/ui", name), "utf8")])),
    readdir(join(repoRoot, "src/ui")),
    ...nonvisual.map((name) => readFile(join(repoRoot, "src/shims", name), "utf8")),
  ]);
  const modules = Object.freeze(Object.fromEntries(moduleEntries));
  const codeRevision = compositeUiRevision(modules);
  const product = JSON.parse(productBytes.toString("utf8"));
  product.version = productRevision(product, JSON.parse(legalBytes)).revisionVersion;
  const text = JSON.parse(textBytes.toString("utf8"));
  const recipe = JSON.parse(recipeBytes.toString("utf8"));
  if ([...files].sort().join("\0") !== [...UI_MODULE_NAMES].sort().join("\0")) invalid("UI_MODULE_INVENTORY_INVALID");
  // X02.2 — the unmodified vendor root, /sw.js and recipe.stockPath once each.
  const presentation = await readFrozenUiPresentation(repoRoot, recipe);
  const publicAsset = (path) => presentation
    ? Promise.resolve(new Response(presentation.get(path)?.body, { status: presentation.has(path) ? 200 : 404,
      headers: { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" } }))
    : router.publicRequest(path);
  const [rootResponse, swResponse, stockResponse] = await Promise.all([publicAsset("/"), publicAsset("/sw.js"), publicAsset(recipe.stockPath)]);
  const originalRoot = await vendorBytes(rootResponse);
  const originalSw = await vendorBytes(swResponse);
  const stockBytes = await vendorBytes(stockResponse);
  // The v4/twelve-substitution and v5/verified-overlay hash checks are
  // mandatory; any mismatch rejects before a listener can open. The rewrites
  // require original vendor bytes, so they run before the existing MIRA
  // insertion/revision substitution.
  const stockAsset = recipe.schema === "mira-stock-source-bridge-v5"
    ? createStockSourceAsset(stockBytes, recipe, { overlayBytes: await readVerifiedUiBundleMember(verifiedLlama, recipe), artifactId: verifiedLlama?.artifactId })
    : createStockSourceAsset(stockBytes, recipe);
  const stockRoot = stockAsset.rewriteRoot(originalRoot.toString("utf8"));
  const stockSw = stockAsset.rewriteServiceWorker(originalSw.toString("utf8"));
  // X02.3 — the composed bootstrap response: exact order, LF-separated, JSON
  // data only (never code evaluation or interpolation of raw tool text).
  const inventory = toolInventory ?? Object.freeze({ nativeState: "unavailable", native: Object.freeze([]), managed: Object.freeze([]) });
  const nativeReady = inventory.nativeState === "ready";
  const nativeNames = nativeReady && Array.isArray(inventory.native) ? inventory.native.map((row) => row?.tool).filter((name) => typeof name === "string" && name) : [];
  const managedTools = Array.isArray(inventory.managed) ? inventory.managed : [];
  const wireNames = [...new Set([...managedTools.map((tool) => tool?.name), ...nativeNames].filter((name) => typeof name === "string" && name))];
  const bootstrap = Buffer.from([
    `globalThis.__localUiProduct=Object.freeze(${JSON.stringify(product)});`,
    `globalThis.__localUiText=Object.freeze(${JSON.stringify(text)});`,
    `globalThis.__localUiBundledMcpInventory=Object.freeze(${JSON.stringify({ available: nativeReady, names: nativeNames })});`,
    `globalThis.__localUiManagedTools=Object.freeze(${JSON.stringify(managedTools)});`,
    mediaBridge, sourceBridge, cancellationBridge, turnPath, wireParser,
    `globalThis.__miraToolWireNames=Object.freeze(${JSON.stringify(wireNames)});`,
    wireAdapter, persistedReceipt, stockToolSettings, modules["bootstrap.js"],
    "delete globalThis.__miraToolWireInstall;",
  ].join("\n"));
  // X02.5 — the shared revision over the exact ordered inputs, computed
  // before transformSw; no timestamps or model/credential cache inputs.
  const revision = revisionOf([
    "mira-ui-phase4-v1",
    codeRevision,
    productBytes.toString("utf8"),
    textBytes.toString("utf8"),
    iconLink,
    bootstrapController,
    bootstrap.toString("utf8"),
    cycleBridge,
    recipeBytes.toString("utf8"),
    originalRoot.toString("utf8"),
    originalSw.toString("utf8"),
    stockAsset.sha256,
  ]);
  const root = Buffer.from(transformRoot(stockRoot, product));
  const sw = Buffer.from(transformSw(stockSw, revision));
  const rootHeaders = Object.fromEntries(["cross-origin-embedder-policy", "cross-origin-opener-policy"].map((name) => [name, rootResponse.headers.get(name)]).filter(([, value]) => value));
  return Object.freeze({ revision, modules, bootstrap: bootstrap.toString("utf8"), cycleBridge, root, rootHeaders, sw, presentation, windowIcons:windowIconAssets(presentation, product), stock: Object.freeze({ path: stockAsset.path, body: stockAsset.body, sha256: stockAsset.sha256 }) });
}
