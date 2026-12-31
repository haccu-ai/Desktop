import { createHash } from "node:crypto";
const hash = value => createHash("sha256").update(value).digest("hex");
const invalid = () => { throw new Error("MIRA_STOCK_SOURCE_ASSET_INVALID"); };
function once(text,before,after) {
  const at=text.indexOf(before);
  if (!before || at<0 || text.indexOf(before,at+before.length)>=0) invalid();
  return text.slice(0,at)+after+text.slice(at+before.length);
}
// Config is the verified, packaged recipe, never HTTP input or a discovered patch.
export function createStockSourceAsset(bytes,recipe,options={}) {
  if (recipe.schema==="mira-stock-source-bridge-v5") {
    // v5: the served body is the precomputed compiler overlay shipped as a
    // member of the verified llama runtime archive (options.overlayBytes,
    // physically verified by the caller); recipe v5 carries no in-shim
    // replacements. Stock bytes are checked against stockSha256, overlay
    // bytes against servedSha256; the stock/root/service-worker rewrite
    // anchors are unchanged from v4: each appears exactly once.
    const overlay=options.overlayBytes;
    if (!Buffer.isBuffer(bytes) || !Buffer.isBuffer(overlay) || hash(bytes)!==recipe.stockSha256 || hash(overlay)!==recipe.servedSha256 ||
      !/^\/_app\/immutable\/bundle\.[A-Za-z0-9_-]+\.js$/.test(recipe.stockPath) ||
      !/^[a-f0-9]{64}$/.test(recipe.stockSha256) || !/^[a-f0-9]{64}$/.test(recipe.rootSha256) || !/^[a-f0-9]{64}$/.test(recipe.serviceWorkerSha256) ||
      typeof recipe.miraBundlePath!=="string" || recipe.miraBundlePath.startsWith("/") || recipe.miraBundlePath.split("/").some(part=>part===".."||part==="") ||
      typeof recipe.vendorArtifact!=="string" || !/^[a-f0-9]{64}$/.test(recipe.vendorArtifact) ||
      (options.artifactId!==undefined && options.artifactId!==recipe.vendorArtifact)) invalid();
    const path=recipe.stockPath.slice(0,-3)+".mira-"+recipe.servedSha256+".js";
    return Object.freeze({path,body:overlay,sha256:recipe.servedSha256,
      rewriteRoot(text) {
        if(hash(text)!==recipe.rootSha256) invalid();
        const preload=once(text,'href=".'+recipe.stockPath+'"','href=".'+path+'"');
        return once(preload,'import(".'+recipe.stockPath+'")','import(".'+path+'")');
      },
      rewriteServiceWorker(text) {
        if(hash(text)!==recipe.serviceWorkerSha256) invalid();
        return once(text,'url:"'+recipe.stockPath.slice(1)+'",revision:null','url:"'+path.slice(1)+'",revision:null');
      },
    });
  }
  const expected = bridgeReplacementCount(recipe.schema);
  if (!Buffer.isBuffer(bytes) || !expected || hash(bytes)!==recipe.stockSha256 ||
    !/^\/_app\/immutable\/bundle\.[A-Za-z0-9_-]+\.js$/.test(recipe.stockPath) ||
    !Array.isArray(recipe.replacements) || recipe.replacements.length!==expected) invalid();
  let source=bytes.toString("utf8");
  for (const {before,after} of recipe.replacements) source=once(source,before,after);
  const body=Buffer.from(source);
  if(hash(body)!==recipe.servedSha256) invalid();
  const path=recipe.stockPath.slice(0,-3)+".mira-"+recipe.servedSha256+".js";
  return Object.freeze({path,body,sha256:recipe.servedSha256,
    rewriteRoot(text) {
      if(hash(text)!==recipe.rootSha256) invalid();
      const preload=once(text,'href=".'+recipe.stockPath+'"','href=".'+path+'"');
      return once(preload,'import(".'+recipe.stockPath+'")','import(".'+path+'")');
    },
    rewriteServiceWorker(text) {
      if(hash(text)!==recipe.serviceWorkerSha256) invalid();
      return once(text,'url:"'+recipe.stockPath.slice(1)+'",revision:null','url:"'+path.slice(1)+'",revision:null');
    },
  });
}

// One compatibility table for the presentation loader and the recipe verifier.
// v5 has an independent precompiled overlay and is not a substitution recipe.
const counts = new Map([
  ["mira-stock-source-bridge-v4", 12], ["mira-stock-source-bridge-v6", 17], ["mira-stock-source-bridge-v7", 18],
  ["mira-stock-source-bridge-v8", 19], ["mira-stock-source-bridge-v9", 20], ["mira-stock-source-bridge-v10", 22],
  ["mira-stock-source-bridge-v11", 24], ["mira-stock-source-bridge-v12", 25], ["mira-stock-source-bridge-v13", 29],
  ["mira-stock-source-bridge-v14", 30], ["mira-stock-source-bridge-v15", 36], ["mira-stock-source-bridge-v16", 39],
  ["mira-stock-source-bridge-v17", 41], ["mira-stock-source-bridge-v18", 43], ["mira-stock-source-bridge-v19", 45],
  ["mira-stock-source-bridge-v20", 46], ["mira-stock-source-bridge-v21", 47], ["mira-stock-source-bridge-v22", 48],
  ["mira-stock-source-bridge-v23", 49], ["mira-stock-source-bridge-v24", 53], ["mira-stock-source-bridge-v25", 62],
  ["mira-stock-source-bridge-v26", 71], ["mira-stock-source-bridge-v27", 72],
  // v28: memoize stock last-child traversal only within each sibling map build.
  // Preserve root-to-leaf order for tied timestamps in the stock stable sort.
  ["mira-stock-source-bridge-v28", 74],
  // v29: initialise the vendor's browser-tool defaults with its own inventory.
  ["mira-stock-source-bridge-v29", 75]
]);
export function bridgeReplacementCount(schema) {
  return counts.get(schema);
}
