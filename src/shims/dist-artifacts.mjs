import { createHash } from "node:crypto";
import { createReadStream, lstatSync } from "node:fs";
import { lstat, readdir, mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createGunzip } from "node:zlib";
import { pipeline } from "node:stream/promises";

import { verifyServicePayload } from "./dist-service-manifest.mjs";
import { COMPONENTS, jsonHash, safePath, selectedInputs } from "./dist-artifact-manifest.mjs";

const fail = (code) => { throw new Error(code); };
const integrity = () => fail("VENDOR_ARTIFACT_INTEGRITY_INVALID");
const checkAbort = (signal) => { if (signal?.aborted) fail("VENDOR_ARTIFACT_ABORTED"); };
const lexical = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function vendorCacheRoot(cacheRoot, repoRoot) {
  if (cacheRoot) return resolve(cacheRoot);
  const packaged = join(repoRoot, "vendor-cache");
  try { if (!lstatSync(packaged).isDirectory() || lstatSync(packaged).isSymbolicLink()) integrity(); return packaged; }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  return resolve(join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "mira/vendor/v1"));
}
function requirePlatform(platform = process.platform) { if (platform !== "linux") fail("MIRA_PLATFORM_UNSUPPORTED"); }
function pathsFor(repoRoot, manifests, cacheRoot) {
  const root = vendorCacheRoot(cacheRoot, repoRoot), llama = join(root, COMPONENTS.llama, manifests.llama.artifactId, "payload");
  return Object.freeze({ llama: join(llama, "bin/llama-server"), fit: join(llama, "bin/llama-fit-params"), facts: join(llama, "bin/mira-cycle-a-facts"), supervisor: resolve(repoRoot, "build/phase2-supervisor/bin/mira-process-supervisor"), pi: join(root, COMPONENTS.pi, manifests.pi.artifactId, "payload"), llamaArtifactId: manifests.llama.artifactId, piArtifactId: manifests.pi.artifactId, ...(manifests.documents ? { documents: join(root, COMPONENTS.documents, manifests.documents.artifactId, "payload"), documentsArtifactId: manifests.documents.artifactId } : {}), ...(manifests.downloader ? { downloader: join(root, COMPONENTS.downloader, manifests.downloader.artifactId, "payload/bin/llama"), downloaderArtifactId: manifests.downloader.artifactId, modelCacheRoot: root === join(repoRoot, "vendor-cache") ? resolve(join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "mira/models/v1")) : join(dirname(dirname(root)), "models/v1") } : {}) });
}

// Projection only: callers await the resolver before using native/package paths.
export function phase2ArtifactPaths(repoRoot, platform = process.platform, cacheRoot) {
  requirePlatform(platform);
  return pathsFor(resolve(repoRoot), selectedInputs(resolve(repoRoot)), cacheRoot);
}

async function hashFile(path, signal) {
  const hash = createHash("sha256"); let bytes = 0;
  for await (const chunk of createReadStream(path, { signal })) { checkAbort(signal); bytes += chunk.length; hash.update(chunk); }
  return { bytes, sha256: hash.digest("hex") };
}
async function verifyPayloadContents(root, manifest, signal) {
  checkAbort(signal);
  if (!(await lstat(root)).isDirectory()) integrity();
  const files = [], directories = new Set();
  for (const file of manifest.files) { let parent = dirname(file.path); while (parent !== ".") { directories.add(parent); parent = dirname(parent); } }
  async function walk(relative = "") {
    for (const name of (await readdir(join(root, relative))).sort(lexical)) {
      checkAbort(signal); const path = relative ? `${relative}/${name}` : name;
      if (!safePath(path)) integrity();
      const info = await lstat(join(root, path));
      if (info.isDirectory()) { if (!directories.has(path)) integrity(); await walk(path); }
      else if (info.isFile()) files.push({ path, mode: info.mode & 0o7777, ...(await hashFile(join(root, path), signal)) });
      else integrity();
    }
  }
  await walk(); files.sort((a, b) => lexical(a.path, b.path));
  if (JSON.stringify(files) !== JSON.stringify(manifest.files) || jsonHash({ v: 1, files }) !== manifest.identity.inventoryDigest) integrity();
}
// No acquisition or ambient home-directory lookup in the package process.
export async function verifyPackageHostPi(repoRoot, root) {
  const manifest = selectedInputs(repoRoot).pi;
  if (!root || resolve(root) !== root) integrity();
  await verifyPayload(root, manifest);
  return Object.freeze({component:manifest.component,artifactId:manifest.artifactId,root,manifest});
}

async function verifyPayload(root, manifest, signal) {
  if (manifest.component === COMPONENTS.documents) return verifyServicePayload(root, manifest, signal);
  try { await verifyPayloadContents(root, manifest, signal); }
  catch (error) {
    checkAbort(signal);
    if (/^VENDOR_ARTIFACT_/.test(error?.message || "")) throw error;
    throw new Error("VENDOR_ARTIFACT_INTEGRITY_INVALID", { cause: error });
  }
}

function requestScope(signal, timeout) {
  checkAbort(signal); const controller = new AbortController();
  const abort = () => controller.abort(); signal?.addEventListener("abort", abort, { once: true });
  let timer = setTimeout(abort, timeout);
  return { signal: controller.signal, bodyDeadline() { if (controller.signal.aborted) fail("VENDOR_ARTIFACT_REMOTE_UNAVAILABLE"); clearTimeout(timer); timer = setTimeout(abort, 600000); }, close() { clearTimeout(timer); signal?.removeEventListener("abort", abort); controller.abort(); } };
}
function remoteStatus(status) {
  if (status === 401 || status === 403) fail("VENDOR_ARTIFACT_AUTH_DENIED");
  if (status === 404) fail("VENDOR_ARTIFACT_NOT_FOUND");
  if (status !== 200) fail("VENDOR_ARTIFACT_REMOTE_UNAVAILABLE");
}
async function consumeBody(response, consume) {
  if (!response.body) fail("VENDOR_ARTIFACT_REMOTE_UNAVAILABLE");
  const reader = response.body.getReader();
  try { while (true) { const { done, value } = await reader.read(); if (done) return; await consume(value); } }
  finally { try { await reader.cancel(); } catch {} reader.releaseLock(); }
}
async function downloadArchive(manifest, archivePath, signal) {
  const token = process.env.MIRA_VENDOR_ARTIFACT_GITHUB_TOKEN;
  const headers = { ...(token?.trim() ? { Authorization: `Bearer ${token.trim()}` } : {}), Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  try {
    let release, metadataResponse; const metadata = requestScope(signal, 15000);
    try {
      const response = metadataResponse = await fetch(`https://api.github.com/repos/haccu-ai/MIRA/releases/tags/${manifest.archive.releaseTag}`, { headers, redirect: "manual", signal: metadata.signal });
      remoteStatus(response.status); const chunks = []; let bytes = 0;
      await consumeBody(response, (chunk) => { bytes += chunk.length; if (bytes > 4 * 1024 * 1024) fail("VENDOR_ARTIFACT_REMOTE_UNAVAILABLE"); chunks.push(chunk); });
      checkAbort(signal); if (metadata.signal.aborted) fail("VENDOR_ARTIFACT_REMOTE_UNAVAILABLE");
      release = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    } finally { metadata.close(); try { await metadataResponse?.body?.cancel(); } catch {} }
    const assets = Array.isArray(release.assets) ? release.assets.filter((asset) => asset.name === manifest.archive.assetName) : [];
    if (assets.length !== 1) fail("VENDOR_ARTIFACT_NOT_FOUND");
    if (!Number.isSafeInteger(assets[0].id) || assets[0].id <= 0 || assets[0].size !== manifest.archive.bytes) integrity();
    let url = `https://api.github.com/repos/haccu-ai/MIRA/releases/assets/${assets[0].id}`, authenticated = true;
    for (let hop = 0; hop < 6; hop++) {
      const target = new URL(url);
      if (target.protocol !== "https:" || target.username || target.password) fail("VENDOR_ARTIFACT_REMOTE_UNAVAILABLE");
      const scope = requestScope(signal, 15000); let assetResponse;
      try {
        const requestHeaders = authenticated ? { ...headers, Accept: "application/octet-stream" } : { Accept: "application/octet-stream" };
        const response = assetResponse = await fetch(target, { headers: requestHeaders, redirect: "manual", signal: scope.signal });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get("location"); if (!location) fail("VENDOR_ARTIFACT_REMOTE_UNAVAILABLE");
          url = new URL(location, target).href; authenticated = false; await response.body?.cancel(); continue;
        }
        remoteStatus(response.status); checkAbort(signal); scope.bodyDeadline();
        const handle = await open(archivePath, "wx", 0o600); const hash = createHash("sha256"); let bytes = 0;
        try {
          await consumeBody(response, async (chunk) => {
            checkAbort(signal); bytes += chunk.length; if (bytes > manifest.archive.bytes) integrity(); hash.update(chunk);
            let offset = 0; while (offset < chunk.length) { const result = await handle.write(chunk, offset); if (!result.bytesWritten) integrity(); offset += result.bytesWritten; }
          });
        } finally { await handle.close(); }
        checkAbort(signal); if (scope.signal.aborted) fail("VENDOR_ARTIFACT_REMOTE_UNAVAILABLE");
        if (bytes !== manifest.archive.bytes || hash.digest("hex") !== manifest.archive.sha256) integrity(); return;
      } finally { scope.close(); try { await assetResponse?.body?.cancel(); } catch {} }
    }
    fail("VENDOR_ARTIFACT_REMOTE_UNAVAILABLE");
  } catch (error) { checkAbort(signal); if (/^VENDOR_ARTIFACT_/.test(error?.message)) throw error; fail("VENDOR_ARTIFACT_REMOTE_UNAVAILABLE"); }
}

// GNU tar owns archive interpretation; public Node streams own bounded I/O.
async function tar(archive, args, maxOutput, signal) {
  checkAbort(signal); const env = { ...process.env, LC_ALL: "C", TZ: "UTC" }; delete env.TAR_OPTIONS;
  // Consume through EOF so the decompressor can validate its trailer before the reader exits.
  const child = spawn("tar", [...args, "--ignore-zeros", "--file=-"], { env, shell: false, stdio: ["pipe", "pipe", "pipe"] });
  const chunks = []; let bytes = 0, failure;
  const abort = () => child.kill("SIGKILL"); const closed = new Promise((done) => child.once("close", done));
  child.once("error", (error) => { failure = error; });
  child.stdout.on("data", (chunk) => { bytes += chunk.length; if (bytes > maxOutput) { failure = new Error("VENDOR_ARTIFACT_INTEGRITY_INVALID"); abort(); } else chunks.push(chunk); });
  child.stderr.resume(); signal?.addEventListener("abort", abort, { once: true });
  const pumping = pipeline(createReadStream(archive), createGunzip(), child.stdin, { signal }).catch((error) => { failure = error; abort(); });
  try { const code = await closed; await pumping; checkAbort(signal); if (failure || code !== 0) integrity(); return Buffer.concat(chunks).toString("utf8"); }
  finally { signal?.removeEventListener("abort", abort); }
}
async function extractArchive(archive, payload, manifest, signal) {
  const service = manifest.component === COMPONENTS.documents;
  const inventory = service ? manifest.entries : manifest.files;
  const listing = await tar(archive, ["--list", "--verbose", "--absolute-names", "--numeric-owner", "--full-time", "--quoting-style=escape"], inventory.reduce((n, file) => n + file.path.length + (file.target?.length || 0) + 512, 4096) * 2, signal);
  const expected = new Map(inventory.map((file) => [file.path, file])), parents = new Set([""]);
  for (const path of expected.keys()) { let parent = dirname(path); while (parent !== ".") { parents.add(parent); parent = dirname(parent); } }
  const seen = new Set(), seenDirectories = new Set();
  for (const line of listing.split("\n").filter(Boolean)) {
    const match = /^([dl-][rwx-]{9}) \d+\/\d+\s+(\d+) \S+ \S+ (.+)$/.exec(line); if (!match) integrity();
    const directory = match[1][0] === "d", symbolic = match[1][0] === "l";
    if (symbolic && !service) integrity();
    let path = match[3], target;
    if (symbolic) {
      const parts = path.split(" -> ");
      if (parts.length !== 2) integrity();
      [path, target] = parts;
    } if (path.startsWith("/")) integrity(); if (path.startsWith("./")) path = path.slice(2);
    if (directory && path.endsWith("/")) path = path.slice(0, -1);
    if (directory) { if (!parents.has(path) || seenDirectories.has(path) || Number(match[2]) !== 0) integrity(); seenDirectories.add(path); }
    else {
      if (!safePath(path) || seen.has(path)) integrity(); const file = expected.get(path);
      const mode = [...match[1].slice(1)].reduce((value, bit, index) => value | (bit === "-" ? 0 : 1 << (8 - index)), 0);
      if (!file) integrity();
      if (symbolic) {
        if (file.type !== "symlink" || file.target !== target || Number(match[2]) !== 0) integrity();
      } else if ((service && file.type !== "file") || file.mode !== mode || file.bytes !== Number(match[2])) integrity();
      seen.add(path);
    }
  }
  if (seen.size !== expected.size) integrity(); await mkdir(payload, { mode: 0o700 });
  await tar(archive, ["--extract", "--directory", payload, "--no-same-owner", "--same-permissions", "--no-overwrite-dir", "--no-acls", "--no-xattrs", "--no-selinux"], 4096, signal);
  await verifyPayload(payload, manifest, signal);
}

async function ensureComponent(root, manifest, signal) {
  const parent = join(root, manifest.component), selected = join(parent, manifest.artifactId), payload = join(selected, "payload");
  for (const directory of [root, parent]) {
    try { if (!(await lstat(directory)).isDirectory()) integrity(); }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
  }
  let present = false;
  try { const info = await lstat(selected); if (!info.isDirectory()) integrity(); present = true; } catch (error) { if (error?.code !== "ENOENT") throw error; }
  const verifySelected = async () => {
    if (!(await lstat(selected)).isDirectory() || JSON.stringify(await readdir(selected)) !== '["payload"]') integrity();
    await verifyPayload(payload, manifest, signal);
  };
  if (present) { await verifySelected(); return; }
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory() || !(await lstat(parent)).isDirectory()) integrity();
  const scratch = await mkdtemp(join(parent, ".mira-artifact-"));
  let primaryError;
  try {
    const archive = join(scratch, "archive.tar.gz"), assembled = join(scratch, "selected");
    await downloadArchive(manifest, archive, signal); await mkdir(assembled, { mode: 0o700 });
    await extractArchive(archive, join(assembled, "payload"), manifest, signal); checkAbort(signal);
    try { await rename(assembled, selected); }
    catch (error) { if (!["EEXIST", "ENOTEMPTY"].includes(error?.code)) throw error; await verifySelected(); }
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try { await rm(scratch, { recursive: true, force: true }); }
    catch (cleanupError) {
      if (primaryError) throw new AggregateError([primaryError, cleanupError], primaryError.message, { cause: primaryError });
      throw cleanupError;
    }
  }
}

export async function resolveVendorArtifacts({ repoRoot, cacheRoot, signal } = {}) {
  requirePlatform(); checkAbort(signal); const rootPath = resolve(repoRoot), manifests = selectedInputs(rootPath);
  const root = vendorCacheRoot(cacheRoot, rootPath), result = {};
  for (const key of Object.keys(manifests)) {
    const manifest = manifests[key]; await ensureComponent(root, manifest, signal); checkAbort(signal);
    result[key] = Object.freeze({ component: manifest.component, artifactId: manifest.artifactId, root: join(root, manifest.component, manifest.artifactId, "payload"), manifest });
  }
  result.paths = pathsFor(rootPath, manifests, root);
  // Startup's control-root fence precedes model provisioning. A first installed
  // launch has no user cache yet; establish only its distribution-owned parent.
  // Installed-tree verification remains read-only in the separate entry below.
  if (result.paths.modelCacheRoot) {
    const parent = dirname(dirname(result.paths.modelCacheRoot));
    await mkdir(parent, { recursive: true, mode: 0o700 });
    if (!(await lstat(parent)).isDirectory() || (await lstat(parent)).isSymbolicLink()) integrity();
  }
  return Object.freeze(result);
}

export async function verifyInstalledVendorArtifacts({ repoRoot, cacheRoot, signal } = {}) {
  requirePlatform(); checkAbort(signal);
  const rootPath = resolve(repoRoot), manifests = selectedInputs(rootPath);
  const root = vendorCacheRoot(cacheRoot, rootPath), result = {};
  for (const key of Object.keys(manifests)) {
    checkAbort(signal);
    const manifest = manifests[key], parent = join(root, manifest.component);
    const selected = join(parent, manifest.artifactId), payload = join(selected, "payload");
    try {
      for (const path of [root, parent, selected]) {
        if (!(await lstat(path)).isDirectory()) integrity();
      }
      if (JSON.stringify(await readdir(selected)) !== '["payload"]') integrity();
      await verifyPayload(payload, manifest, signal);
    } catch (error) {
      checkAbort(signal);
      if (/^VENDOR_ARTIFACT_/.test(error?.message || "")) throw error;
      throw new Error("VENDOR_ARTIFACT_INTEGRITY_INVALID", { cause: error });
    }
    result[key] = Object.freeze({ component: manifest.component, artifactId: manifest.artifactId, root: payload, manifest });
  }
  checkAbort(signal);
  result.paths = pathsFor(rootPath, manifests, root);
  return Object.freeze(result);
}
