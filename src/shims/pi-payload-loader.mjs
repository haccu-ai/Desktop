import { runtime as runtimeTarget } from "../lib/runtime-target.mjs";
import { registerHooks } from "node:module";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// F0-13 — the accepted public caller specifiers: the root/SDK pair, the
// retained .lazy subpath, bundled MCP, package host and selected API subpaths
// imported by src/main.mjs and src/runtime/phase4-composition.mjs.  No
// wildcard package prefix and no private dist import may enter this set.
const publicSpecifiers = new Set([
  "@earendil-works/pi-tui",
  "@earendil-works/pi-mcp",
  "@earendil-works/pi-mcp/oauth",
  "@earendil-works/pi-agent-core",
  "marked",
  "openai",
  "@anthropic-ai/sdk",
  "@earendil-works/pi-ai",
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-ai/api/openai-completions.lazy",
  "@earendil-works/pi-ai/api/simple-options",
  "@earendil-works/pi-ai/api/constrained-sampling",
  "@earendil-works/pi-ai/api/openai-completions",
  "@earendil-works/pi-ai/providers/openrouter",
]);
let installed;

// Child processes do not inherit Node resolution hooks. Pass only the
// selected path from this process, never one from an extension or request.
export function canonicalPiRoot() {
  if (!installed) throw Error("VENDOR_PI_RESOLUTION_UNVERIFIED");
  return installed.payloadRoot;
}

export function canonicalPiArtifactId() {
  if (!installed) throw Error("VENDOR_PI_RESOLUTION_UNVERIFIED");
  return installed.artifactId;
}

// Documents is a separately verified payload.  Keeping this narrow projection
// here prevents callers from treating it as another Pi installation or from
// resolving it through the ambient working directory.
export function resolveVerifiedDocumentsPayload(verifiedDocuments) {
  if (!verifiedDocuments || !Object.isFrozen(verifiedDocuments) || verifiedDocuments.component !== runtimeTarget.components.documents ||
    typeof verifiedDocuments.root !== "string" || !isAbsolute(verifiedDocuments.root) ||
    typeof verifiedDocuments.artifactId !== "string" || !/^[0-9a-f]{64}$/.test(verifiedDocuments.artifactId)) throw new Error("VENDOR_DOCUMENTS_RESOLUTION_UNVERIFIED");
  return Object.freeze({ root: verifiedDocuments.root, artifactId: verifiedDocuments.artifactId });
}

export function installCanonicalPiResolution({ repoRoot, verifiedPi, includeTests = false }) {
  const root = resolve(repoRoot);
  if (!verifiedPi || !Object.isFrozen(verifiedPi) || !Object.isFrozen(verifiedPi.manifest) || verifiedPi.component !== runtimeTarget.components.pi || verifiedPi.artifactId !== verifiedPi.manifest.artifactId || !/^[0-9a-f]{64}$/.test(verifiedPi.artifactId) || !isAbsolute(verifiedPi.root)) throw new Error("VENDOR_PI_RESOLUTION_UNVERIFIED");
  if (installed) {
    if (installed.artifactId !== verifiedPi.artifactId || installed.payloadRoot !== verifiedPi.root || installed.repoRoot !== root) throw new Error("VENDOR_PI_RESOLUTION_CONFLICT");
    return installed;
  }
  const sourcePrefix = pathToFileURL(resolve(root, "src") + "/").href;
  const testPrefix = includeTests ? pathToFileURL(resolve(root, "test") + "/").href : null;
  // F0-14/FA11 — the exact offline witness script URL is an approved public
  // caller alongside the source/test prefixes; this is one unconditional exact
  // parent, not a scripts/ prefix, wildcard or second loader.
  const approvedWitnessURL = pathToFileURL(resolve(root, "scripts", "phase4-context-continuity-witness.mjs")).href;
  const payloadPrefix = pathToFileURL(resolve(verifiedPi.root) + "/").href;
  const parentURL = pathToFileURL(resolve(verifiedPi.root, "package.json")).href;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const parent = context.parentURL;
      if (publicSpecifiers.has(specifier) && typeof parent === "string" && (parent.startsWith(sourcePrefix) || parent === approvedWitnessURL || (testPrefix && parent.startsWith(testPrefix)))) {
        const resolved = nextResolve(specifier, { ...context, parentURL });
        // Payload boundary: an eligible public specifier must resolve inside
        // the verified payload; a missing verified dependency must never walk
        // up into ambient packages.
        if (typeof resolved.url === "string" && resolved.url.startsWith("file:") && !resolved.url.startsWith(payloadPrefix)) throw new Error("VENDOR_PI_RESOLUTION_OUTSIDE_PAYLOAD");
        return resolved;
      }
      return nextResolve(specifier, context);
    },
  });
  installed = Object.freeze({ artifactId: verifiedPi.artifactId, payloadRoot: verifiedPi.root, repoRoot: root, includeTests });
  return installed;
}
