// R06-C (X04): the immutable legal compiler/overview/document owner.  The
// fixed eight-document map is read once, validated and decoded before any
// listener is published; request handling performs no filesystem access and
// no descriptor/ID/title is inferred from a request or a filename.
import { readCheckedFile } from "../lib/checked-read.mjs";
import { productRevision } from "../../scripts/product-metadata.mjs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
const DOCUMENTS = Object.freeze([
  { id: "beta", title: "Beta notice", file: "BETA-NOTICE.md" },
  { id: "terms", title: "Terms and conditions", file: "BETA-TERMS.md" },
  { id: "copyright", title: "Copyright", file: "COPYRIGHT.md" },
  { id: "first-party-rights", title: "First-party rights", file: "FIRST-PARTY-RIGHTS.md" },
  { id: "disclaimer", title: "Liability and AI output", file: "DISCLAIMER.md" },
  { id: "privacy", title: "Privacy and browser storage", file: "PRIVACY-AND-STORAGE.md" },
  { id: "model", title: "Model provenance", file: "MODEL-PROVENANCE.md" },
  { id: "third-party", title: "Third-party licences and notices", file: "THIRD-PARTY-SUMMARY.md" },
]);
const CONFIG_KEYS = "betaAudience,betaNotice,copyrightHolder,copyrightYear,firstPartyLicense,governingLaw,publisherAddress,releaseChannel,supportContact,termsEffectiveDate,version,website";
const fail = (code) => Object.assign(new Error(code), { code });
const decode = (buffer) => new TextDecoder("utf8", { fatal: true }).decode(buffer);
const singleLine = (value) => typeof value === "string" && value.trim() !== "" && !value.includes("\n") && !value.includes("\r");
async function readAsset(path, limit) {
  let info;
  try {
    info = await stat(path);
  } catch {
    throw fail("MIRA_LEGAL_ASSET_UNAVAILABLE");
  }
  if (!info.isFile() || info.size > limit) throw fail("MIRA_LEGAL_ASSET_UNAVAILABLE");
  let buffer;
  try {
    buffer = await readCheckedFile(path, info);
  } catch {
    throw fail("MIRA_LEGAL_ASSET_UNAVAILABLE");
  }
  if (buffer.length !== info.size || buffer.length > limit) throw fail("MIRA_LEGAL_ASSET_UNAVAILABLE");
  try {
    return { buffer, text: decode(buffer) };
  } catch {
    throw fail("MIRA_LEGAL_ASSET_UNAVAILABLE");
  }
}
// The six exact retained source placeholder mappings: a token is replaced
// only when its configured value is a nonempty string, otherwise the
// explicit token stays visible.
const configuredLegalText = (text, legal) =>
  Object.entries({
    "__COMMERCIAL_LEGAL_NAME_REQUIRED__": legal.copyrightHolder,
    "__PUBLISHER_ADDRESS_REQUIRED__": legal.publisherAddress,
    "__SUPPORT_CONTACT_REQUIRED__": legal.supportContact,
    "__GOVERNING_LAW_REQUIRED__": legal.governingLaw,
    "__TERMS_EFFECTIVE_DATE_REQUIRED__": legal.termsEffectiveDate,
    "__PRODUCT_WEBSITE_REQUIRED__": legal.website,
  }).reduce((value, [placeholder, replacement]) => value.replaceAll(placeholder, String(replacement || placeholder)), text);
const validateProduct = (product) => {
  if (!product || typeof product !== "object" || !singleLine(product.name) || !singleLine(product.version) || !singleLine(product.releaseLabel))
    throw fail("MIRA_LEGAL_PRODUCT_INVALID");
};
const validateConfig = (legal) => {
  if (!legal || typeof legal !== "object" || Array.isArray(legal) || Object.keys(legal).sort().join(",") !== CONFIG_KEYS)
    throw fail("MIRA_LEGAL_CONFIG_INVALID");
  if (!["private-beta", "public-beta"].includes(legal.releaseChannel)) throw fail("MIRA_LEGAL_CONFIG_INVALID");
  for (const key of ["version", "copyrightYear", "copyrightHolder", "betaAudience", "betaNotice", "firstPartyLicense"])
    if (!singleLine(legal[key])) throw fail("MIRA_LEGAL_CONFIG_INVALID");
  for (const key of ["publisherAddress", "supportContact", "governingLaw", "termsEffectiveDate", "website"])
    if (legal[key] !== null) throw fail("MIRA_LEGAL_CONFIG_INVALID");
};
export async function createLegalAssets({ packageRoot, product } = {}) {
  validateProduct(product);
  const config = await readAsset(join(packageRoot, "config", "legal.json"), 16384);
  let legal;
  try {
    legal = JSON.parse(config.text);
  } catch {
    throw fail("MIRA_LEGAL_CONFIG_INVALID");
  }
  validateConfig(legal);
  const documents = {};
  for (const entry of DOCUMENTS) {
    const asset = await readAsset(join(packageRoot, "legal", entry.file), 1048576);
    documents[entry.file] = Buffer.from(configuredLegalText(asset.text, legal), "utf8");
  }
  const notices = (await readAsset(join(packageRoot, "legal", "THIRD-PARTY-NOTICES.txt"), 33554432)).buffer;
  // The retained private-beta metadata predicate: it certifies metadata
  // shape only, never packaging or commercial readiness.
  const releaseReady = /beta/i.test(`${product.releaseLabel} ${legal.version}`) && legal.betaAudience.trim() !== "" && legal.betaNotice.trim() !== "";
  const { revisionVersion } = productRevision(product, legal);
  const overview = Object.freeze({
    productName: [product.name, product.displayVersion ?? product.releaseLabel].filter(Boolean).join(" "),
    version: product.displayVersion ?? [revisionVersion, product.releaseLabel].filter(Boolean).join(" "),
    copyright: `Copyright © ${legal.copyrightYear} ${legal.copyrightHolder}`,
    releaseChannel: legal.releaseChannel,
    releaseReady,
    commercialReleaseReady: false,
    releaseNotice: legal.betaNotice,
    noCookies: true,
    localBrowserStorage: Object.freeze(["localStorage", "IndexedDB"]),
    documents: Object.freeze(DOCUMENTS.map(({ id, title }) => Object.freeze({ id, title }))),
  });
  const responseFor = (id) => {
    const entry = DOCUMENTS.find((item) => item.id === id);
    if (entry) return Object.freeze({ contentType: "text/markdown; charset=utf-8", body: Buffer.from(documents[entry.file]), downloadName: null });
    // third-party-notices is a download-only attachment, never a rendered
    // descriptor; its original generated bytes are retained verbatim.
    if (id === "third-party-notices")
      return Object.freeze({ contentType: "text/plain; charset=utf-8", body: Buffer.from(notices), downloadName: "third-party-notices.txt" });
    return null;
  };
  // F10: the overview is a callable owner method returning the exact
  // unchanged frozen DTO, never a shared raw object.
  return Object.freeze({ overview: () => overview, responseFor });
}
