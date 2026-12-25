import { runtime as runtimeTarget } from "../lib/runtime-target.mjs";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readlink } from "node:fs/promises";
import { join, posix, isAbsolute, relative, sep } from "node:path";
import { createRequire } from "node:module";

const COMPONENT = runtimeTarget.components.documents;
const HEX = /^[0-9a-f]{64}$/;
const isDigest = (value) => typeof value === "string" && HEX.test(value);
const lexical = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = () => {
  throw new Error("VENDOR_ARTIFACT_SELECTOR_INVALID");
};
const integrity = () => {
  throw new Error("VENDOR_ARTIFACT_INTEGRITY_INVALID");
};
const checkAbort = (signal) => {
  if (signal?.aborted) throw new Error("VENDOR_ARTIFACT_ABORTED");
};
const keysAre = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  JSON.stringify(Object.keys(value)) === JSON.stringify(keys);
const safePath = (value) =>
  typeof value === "string" &&
  /^[A-Za-z0-9_@.+/-]+$/.test(value) &&
  !value.startsWith("/") &&
  value.split("/").every((part) => part && part !== "." && part !== "..");
const freeze = (value) => {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};

export function validateServiceManifest(value, id) {
  if (
    !isDigest(id) ||
    !keysAre(value, [
      "schema",
      "component",
      "artifactId",
      "recipeIdentity",
      "recipeKey",
      "identity",
      "archive",
      "entries",
    ]) ||
    value.schema !== "mira-service-artifact-v1" ||
    value.component !== COMPONENT ||
    value.artifactId !== id
  )
    fail();
  const recipe = value.recipeIdentity;
  if (
    !keysAre(recipe, [
      "v",
      "component",
      "platform",
      "arch",
      "nodeVersion",
      "npmVersion",
      "packageJsonSha256",
      "packageLockSha256",
      "producerManifestSha256",
      "materializedInventorySha256",
    ]) ||
    recipe.v !== 1 ||
    recipe.component !== COMPONENT ||
    recipe.platform !== "linux" ||
    recipe.arch !== runtimeTarget.abi ||
    recipe.nodeVersion !== "v22.24.0" ||
    recipe.npmVersion !== "10.9.9"
  )
    fail();
  for (const key of [
    "packageJsonSha256",
    "packageLockSha256",
    "producerManifestSha256",
    "materializedInventorySha256",
  ]) {
    if (!isDigest(recipe[key])) fail();
  }
  if (!Array.isArray(value.entries) || !value.entries.length) fail();
  const entries = new Map(),
    folded = new Map();
  let previous = "";
  for (const entry of value.entries) {
    if (!entry || !safePath(entry.path) || entry.path <= previous) fail();
    previous = entry.path;
    if (entry.type === "file") {
      if (
        !keysAre(entry, ["path", "type", "bytes", "mode", "sha256"]) ||
        !Number.isSafeInteger(entry.bytes) ||
        entry.bytes < 0 ||
        !Number.isSafeInteger(entry.mode) ||
        entry.mode < 0 ||
        entry.mode > 0o777 ||
        !isDigest(entry.sha256)
      )
        fail();
    } else if (entry.type === "symlink") {
      if (
        !keysAre(entry, ["path", "type", "target"]) ||
        typeof entry.target !== "string" ||
        !/^[A-Za-z0-9_@.+/-]+$/.test(entry.target) ||
        entry.target.startsWith("/") ||
        entry.target.split("/").some((part) => !part || part === ".")
      )
        fail();
    } else fail();
    entries.set(entry.path, entry);
    const parts = entry.path.split("/");
    for (let count = 1; count <= parts.length; count++) {
      const path = parts.slice(0, count).join("/"),
        lower = path.toLowerCase();
      if (folded.has(lower) && folded.get(lower) !== path) fail();
      folded.set(lower, path);
    }
  }
  for (const entry of value.entries) {
    let parent = posix.dirname(entry.path);
    while (parent !== ".") {
      if (entries.has(parent)) fail();
      parent = posix.dirname(parent);
    }
    if (entry.type === "symlink") {
      const target = posix.normalize(posix.join(posix.dirname(entry.path), entry.target));
      if (!safePath(target) || entries.get(target)?.type !== "file") fail();
      // Ancestor-entry rejection above also excludes symlink ancestors of targets.
    }
  }
  const archive = value.archive;
  if (
    !keysAre(archive, ["releaseTag", "assetName", "sha256", "bytes"]) ||
    !isDigest(archive.sha256) ||
    !Number.isSafeInteger(archive.bytes) ||
    archive.bytes <= 0 ||
    archive.releaseTag !== `mira-vendor-v1-${COMPONENT}-${id}` ||
    archive.assetName !== `${COMPONENT}-${id}.tar.gz`
  )
    fail();
  const identity = {
    v: 1,
    component: COMPONENT,
    recipeKey: digest(recipe),
    inventoryDigest: digest({ v: 1, entries: value.entries }),
    archiveSha256: archive.sha256,
  };
  if (
    value.recipeKey !== identity.recipeKey ||
    JSON.stringify(value.identity) !== JSON.stringify(identity) ||
    digest(identity) !== id
  )
    fail();
  return freeze(value);
}

async function hashFile(path, signal) {
  const hash = createHash("sha256");
  let bytes = 0;
  const stream = createReadStream(path, { signal });
  const closed = new Promise((resolve) => stream.once("close", resolve));
  let primary;
  try {
    for await (const chunk of stream) {
      checkAbort(signal);
      bytes += chunk.length;
      hash.update(chunk);
    }
    checkAbort(signal);
    return { bytes, sha256: hash.digest("hex") };
  } catch (error) {
    primary = error;
    throw error;
  } finally {
    stream.destroy();
    try {
      await closed;
    } catch (error) {
      if (primary) throw new AggregateError([primary, error], primary.message);
      throw error;
    }
  }
}

// Caller owns an immutable cache/scratch tree for this verification lifetime.
// This detects content differences; it is not concurrent hostile-writer confinement.
export async function verifyServicePayload(root, manifest, signal) {
  try {
    checkAbort(signal);
    if (!(await lstat(root)).isDirectory()) integrity();
    const directories = new Set(),
      actual = [];
    for (const entry of manifest.entries) {
      let parent = posix.dirname(entry.path);
      while (parent !== ".") {
        directories.add(parent);
        parent = posix.dirname(parent);
      }
    }
    async function walk(relative = "") {
      checkAbort(signal);
      for (const name of (await readdir(join(root, relative))).sort(lexical)) {
        checkAbort(signal);
        const path = relative ? `${relative}/${name}` : name;
        if (!safePath(path)) integrity();
        const full = join(root, path),
          stat = await lstat(full);
        if (stat.isDirectory()) {
          if (!directories.has(path)) integrity();
          await walk(path);
        } else if (stat.isFile()) {
          const hashed = await hashFile(full, signal);
          actual.push({
            path,
            type: "file",
            bytes: hashed.bytes,
            mode: stat.mode & 0o7777,
            sha256: hashed.sha256,
          });
        } else if (stat.isSymbolicLink()) {
          actual.push({ path, type: "symlink", target: await readlink(full) });
        } else integrity();
      }
    }
    await walk();
    checkAbort(signal);
    actual.sort((a, b) => lexical(a.path, b.path));
    if (
      JSON.stringify(actual) !== JSON.stringify(manifest.entries) ||
      digest({ v: 1, entries: actual }) !== manifest.identity.inventoryDigest
    )
      integrity();
  } catch (error) {
    checkAbort(signal);
    if (/^VENDOR_ARTIFACT_/.test(error?.message || "")) throw error;
    throw new Error("VENDOR_ARTIFACT_INTEGRITY_INVALID", { cause: error });
  }
}

// Only these public SDK exports are supplied to the existing managed HTTP shim.
// The resolver has already verified this immutable service payload and its lifetime.
export function loadManagedMcpSdk(verified) {
  if (
    !verified ||
    !Object.isFrozen(verified) ||
    verified.component !== COMPONENT ||
    !isAbsolute(verified.root || "") ||
    !Object.isFrozen(verified.manifest) ||
    verified.manifest.component !== COMPONENT ||
    verified.artifactId !== verified.manifest.artifactId ||
    !isDigest(verified.artifactId) ||
    !Array.isArray(verified.manifest.entries)
  )
    integrity();
  const files = new Set(
    verified.manifest.entries.filter((e) => e.type === "file").map((e) => e.path),
  );
  if (!files.has("package.json")) integrity();
  const require = createRequire(join(verified.root, "package.json"));
  const load = (specifier) => {
    let resolved;
    try {
      resolved = require.resolve(specifier);
    } catch {
      integrity();
    }
    const name = relative(verified.root, resolved).split(sep).join("/");
    if (isAbsolute(name) || name === ".." || name.startsWith("../") || !files.has(name))
      integrity();
    try {
      return require(resolved);
    } catch {
      integrity();
    }
  };
  const { Server } = load("@modelcontextprotocol/sdk/server/index.js");
  const { StreamableHTTPServerTransport } = load(
    "@modelcontextprotocol/sdk/server/streamableHttp.js",
  );
  const { ListToolsRequestSchema, CallToolRequestSchema } = load(
    "@modelcontextprotocol/sdk/types.js",
  );
  if (
    typeof Server !== "function" ||
    typeof StreamableHTTPServerTransport !== "function" ||
    !ListToolsRequestSchema ||
    !CallToolRequestSchema
  )
    integrity();
  return Object.freeze({
    Server,
    StreamableHTTPServerTransport,
    ListToolsRequestSchema,
    CallToolRequestSchema,
  });
}
