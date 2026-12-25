import { runtime as runtimeTarget } from "../../lib/runtime-target.mjs";
import { join } from "node:path";

const COMPONENT = runtimeTarget.components.documents;
const KEEP = new Set(["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "SSL_CERT_FILE", "SSL_CERT_DIR"]);
const EXPLICIT_REMOVALS = ["LLAMA_API_KEY", "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED", "LD_PRELOAD", "LD_AUDIT", "LD_LIBRARY_PATH", "GGML_BACKEND_PATH"];
const DOCUMENT_KEYS = ["MIRA_DOCUMENT_SCOPE_SECRET", "MIRA_DOCUMENT_LAUNCH_EPOCH", "MIRA_DOCUMENT_ROOT"];
// DP16 environment isolation: TMPDIR crosses into the private MCP children
// only when it is the existing trusted platform temporary root; an
// arbitrary inherited TMPDIR is removed and the OS default applies.  The
// platform default root is identified without consulting the environment
// itself (os.tmpdir() would echo an arbitrary TMPDIR back).
const trustedTmpRoot = () => (process.platform === "win32" ? undefined : "/tmp");
const tmpdirRemoval = () => {
  const tmp = process.env.TMPDIR;
  const trusted = trustedTmpRoot();
  return trusted !== undefined && typeof tmp === "string" && tmp !== trusted ? ["TMPDIR"] : [];
};
const unsets = (keys, extra = []) => {
  const seen = new Set();
  const args = [];
  for (const key of [...keys].filter((value) => !KEEP.has(value)).sort().concat(extra)) {
    if (seen.has(key)) continue;
    seen.add(key);
    args.push("-u", key);
  }
  return args;
};

export const buildMcpConfiguration = ({ root, dataRoot, canonicalNode, applicationRoot, parentEnvironmentKeys, launch, verifiedDocuments }) => {
  const base = unsets(parentEnvironmentKeys, [...EXPLICIT_REMOVALS, ...tmpdirRemoval()]);
  const entry = (entryPath, env, removals) => Object.freeze({ command: "/usr/bin/env",
    args: Object.freeze([...removals, "--", canonicalNode, entryPath]), cwd: root, env: Object.freeze(env), timeout_ms: 300000 });
  const manifestPath = join(applicationRoot, "vendor", "manifests", COMPONENT, `${verifiedDocuments.artifactId}.json`);
  const sharedEnv = { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8",
    MIRA_DOCUMENT_PAYLOAD_ROOT: verifiedDocuments.root, MIRA_DOCUMENT_ARTIFACT_ID: verifiedDocuments.artifactId, MIRA_DOCUMENT_MANIFEST_PATH: manifestPath };
  // Only the native display/browser capability crosses into Web. Source-
  // bound values must not be removed again by env -u when the parent had a
  // same-named variable. No Documents authority or arbitrary parent secret.
  const webEnv = { ...sharedEnv, MIRA_WEB_BROWSER_ROOT: join(dataRoot, "web-browser") };
  for (const key of ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "MIRA_BROWSER_EXECUTABLE"]) if (process.env[key]) webEnv[key] = process.env[key];
  if (process.env.MIRA_WINDOWS_BROWSER_HOST) webEnv.MIRA_BROWSER_EXECUTABLE = join(applicationRoot, "browser", "chromium");
  const webUnset = unsets(parentEnvironmentKeys.filter(key => !Object.hasOwn(webEnv, key)), [...EXPLICIT_REMOVALS, ...DOCUMENT_KEYS, ...tmpdirRemoval()]);
  return { mcpServers: {
    web: entry(join(applicationRoot, "src", "services", "web", "main.mjs"), webEnv, webUnset),
    documents: entry(join(applicationRoot, "src", "services", "documents", "main.mjs"),
      { ...sharedEnv, MIRA_DOCUMENT_SCOPE_SECRET: launch.secret.toString("hex"), MIRA_DOCUMENT_LAUNCH_EPOCH: launch.launcherEpoch, MIRA_DOCUMENT_ROOT: root }, base),
  } };
};
