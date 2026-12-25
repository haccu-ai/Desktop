import { runtime as runtimeTarget } from "../lib/runtime-target.mjs";
import { readCheckedFileSync } from "../lib/checked-read.mjs";
import { createHash } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";
import { dirname, join } from "node:path";

import { validateServiceManifest } from "./dist-service-manifest.mjs";

export const COMPONENTS = runtimeTarget.components;
const HEX = /^[0-9a-f]{64}$/;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const jsonHash = (value) => sha256(Buffer.from(JSON.stringify(value), "utf8"));
const fail = (code) => { throw new Error(code); };
const invalid = () => fail("VENDOR_ARTIFACT_SELECTOR_INVALID");
const keysAre = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && JSON.stringify(Object.keys(value)) === JSON.stringify(keys);
export const safePath = (path) => typeof path === "string" && /^[A-Za-z0-9_@.+/-]+$/.test(path) && !path.startsWith("/") && path.split("/").every((part) => part && part !== "." && part !== "..");
const freeze = (value) => { if (value && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };

function canonicalJson(path) {
  const info = lstatSync(path); if (!info.isFile()) invalid();
  const bytes = readCheckedFileSync(path, info);
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!bytes.equals(Buffer.from(`${JSON.stringify(value)}\n`, "utf8"))) invalid();
  return value;
}

function validateManifest(manifest, component, id) {
  if (!keysAre(manifest, ["schema", "component", "artifactId", "recipeIdentity", "recipeKey", "identity", "archive", "files"]) || manifest.schema !== "mira-vendor-artifact-v1" || manifest.component !== component || manifest.artifactId !== id) invalid();
  const recipe = manifest.recipeIdentity;
  const arm = runtimeTarget.arch === "arm64";
  const llamaKeys = arm ? ["v", "component", "llamaPin", "platform", "arch", "backend", "publicModelFactsPatchSha256", "factsHelperSourceSha256", "factsHelperCmakeSha256", "canonicalBuilderSha256", "packagerSha256", "stockUiInputDigest", "sysrootDigest"] : ["v", "component", "llamaPin", "publicModelFactsPatchSha256", "factsHelperSourceSha256", "factsHelperCmakeSha256", "canonicalBuilderSha256", "platform", "arch", "backend", "cxxVersionDigest", "cmakeVersionDigest", "buildToolVersionDigest", "cudaVersionDigest", "cudaArchitectures", "packagerSha256", "stockUiInputDigest", "runtimeLibraries", "shaderSourcesSha256", "wslVulkanBuilderSha256", "projectorHelperSha256"];
  const piKeys = ["v", "component", "packageJsonSha256", "packageLockSha256", "piVersion", "canonicalMaterializerSha256", "platform", "arch", "nodeVersion", "npmVersion"];
  const downloaderKeys = ["v", "component", "llamaPin", "platform", "arch", "buildRecipeSha256", "buildDriverSha256", "packagerSha256", "uiInputDigest", "opensslArchiveSha256", "licenseInputDigest", "systemLibraries"];
  if (!keysAre(recipe, component === COMPONENTS.llama ? llamaKeys : component === COMPONENTS.downloader ? downloaderKeys : piKeys) || recipe.v !== 1 || recipe.component !== component || recipe.platform !== "linux" || recipe.arch !== runtimeTarget.abi) invalid();
  for (const [key, value] of Object.entries(recipe)) if (/Sha256$|Digest$/.test(key) && !HEX.test(value)) invalid();
  if (component === COMPONENTS.llama && arm) {
    if (recipe.llamaPin !== "3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41" || recipe.backend !== "cpu" ||
        llamaKeys.filter(key => /Sha256$|Digest$/.test(key)).some(key => typeof recipe[key] !== "string")) invalid();
  } else if (component === COMPONENTS.llama) {
    if (recipe.llamaPin !== "3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41" || recipe.backend !== "cuda+vulkan" || !Array.isArray(recipe.cudaArchitectures) || !recipe.cudaArchitectures.length || recipe.cudaArchitectures.some((x) => typeof x !== "string") || !Array.isArray(recipe.runtimeLibraries)) invalid();
    const libraries = [["lib/libcudart.so.12", "12.9.79"], ["lib/libcublas.so.12", "12.9.1.4"], ["lib/libcublasLt.so.12", "12.9.1.4"], ["lib/libnccl.so.2", "2.27.6"]];
    if (recipe.runtimeLibraries.length !== libraries.length) invalid();
    for (const [index, library] of recipe.runtimeLibraries.entries()) if (!keysAre(library, ["path", "version", "sha256"]) || library.path !== libraries[index][0] || library.version !== libraries[index][1] || !HEX.test(library.sha256)) invalid();
  } else if (component === COMPONENTS.downloader) {
    if (recipe.llamaPin !== "cd959bae99ff4bed22bef2604f45241c09bbb8c8" || !Array.isArray(recipe.systemLibraries)) invalid();
    const expected = arm ? [["libc.so.6", "libc6", "2.39-0ubuntu8.14"], ["libgcc_s.so.1", "libgcc-s1", "14.2.0-4ubuntu2~24.04.2"], ["libm.so.6", "libc6", "2.39-0ubuntu8.14"], ["libstdc++.so.6", "libstdc++6", "14.2.0-4ubuntu2~24.04.2"]] : [["libc.so.6", "libc6", "2.39-0ubuntu8.9"], ["libgcc_s.so.1", "libgcc-s1", "14.2.0-4ubuntu2~24.04.1"], ["libgomp.so.1", "libgomp1", "14.2.0-4ubuntu2~24.04.1"], ["libm.so.6", "libc6", "2.39-0ubuntu8.9"], ["libstdc++.so.6", "libstdc++6", "14.2.0-4ubuntu2~24.04.1"]];
    if (recipe.systemLibraries.length !== expected.length) invalid();
    for (const [index, library] of recipe.systemLibraries.entries()) if (!keysAre(library, ["soname", "package", "version"]) || JSON.stringify([library.soname, library.package, library.version]) !== JSON.stringify(expected[index])) invalid();
    for (const key of downloaderKeys.filter((key) => /Sha256$|Digest$/.test(key))) if (typeof recipe[key] !== "string" || !HEX.test(recipe[key])) invalid();
  } else if (recipe.piVersion !== "1.11.0" || recipe.nodeVersion !== "v22.24.0" || recipe.npmVersion !== "10.9.9") invalid();
  const files = manifest.files;
  if (!Array.isArray(files) || !files.length) invalid();
  const names = new Set(), folded = new Map(); let previous = "";
  for (const file of files) {
    if (!keysAre(file, ["path", "mode", "bytes", "sha256"]) || !safePath(file.path) || file.path <= previous || !Number.isSafeInteger(file.mode) || file.mode < 0 || file.mode > 0o777 || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || !HEX.test(file.sha256)) invalid();
    previous = file.path; names.add(file.path);
    const parts = file.path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const name = parts.slice(0, i).join("/"), lower = name.toLowerCase();
      if (folded.has(lower) && folded.get(lower) !== name) invalid();
      folded.set(lower, name);
    }
  }
  for (const name of names) { let parent = dirname(name); while (parent !== ".") { if (names.has(parent)) invalid(); parent = dirname(parent); } }
  if (arm && component === COMPONENTS.llama && !["bin/llama-server", "bin/llama-fit-params", "bin/mira-cycle-a-facts", "bin/libggml-cpu.so", "bin/libllama.so.1", "bin/libggml.so.1", "bin/libggml-base.so.1"].every(name => names.has(name))) invalid();
  if (!arm && component === COMPONENTS.llama && !["bin/libggml-cuda.so", "bin/libggml-vulkan.so", "lib/libvulkan_dzn.so", "lib/dzn.json", "licenses/mesa-NOTICES.txt", "bin/libggml-cpu-x64.so"].every(name => names.has(name))) invalid();
  if (!arm && component === COMPONENTS.llama) for (const library of recipe.runtimeLibraries) if (!files.some((file) => file.path === library.path && file.sha256 === library.sha256)) invalid();
  const archive = manifest.archive;
  if (!keysAre(archive, ["releaseTag", "assetName", "sha256", "bytes"]) || !HEX.test(archive.sha256) || !Number.isSafeInteger(archive.bytes) || archive.bytes <= 0 || archive.releaseTag !== `mira-vendor-v1-${component}-${id}` || archive.assetName !== `${component}-${id}.tar.gz`) invalid();
  const identity = { v: 1, component, recipeKey: jsonHash(recipe), inventoryDigest: jsonHash({ v: 1, files }), archiveSha256: archive.sha256 };
  if (manifest.recipeKey !== identity.recipeKey || JSON.stringify(manifest.identity) !== JSON.stringify(identity) || jsonHash(identity) !== id) invalid();
  return freeze(manifest);
}

export function selectedInputs(repoRoot) {
  try {
    const selector = canonicalJson(join(repoRoot, "vendor/active-artifacts.json"));
    const downloaderSelected = selector.schema === "mira-vendor-active-v3";
    const serviceSelected = downloaderSelected || selector.schema === "mira-vendor-active-v2";
    if (!keysAre(selector, downloaderSelected ? ["schema", "llama", "pi", "documents", "downloader"] : serviceSelected ? ["schema", "llama", "pi", "documents"] : ["schema", "llama", "pi"])
      || (!serviceSelected && selector.schema !== "mira-vendor-active-v1") || !HEX.test(selector.llama) || !HEX.test(selector.pi)
      || (serviceSelected && (typeof selector.documents !== "string" || !HEX.test(selector.documents)))
      || (downloaderSelected && (typeof selector.downloader !== "string" || !HEX.test(selector.downloader)))) invalid();
    const selectedKeys = downloaderSelected ? ["llama", "pi", "documents", "downloader"] : serviceSelected ? ["llama", "pi", "documents"] : ["llama", "pi"];
    const manifests = Object.fromEntries(selectedKeys.map((key) => {
      const component = COMPONENTS[key], value = canonicalJson(join(repoRoot, "vendor/manifests", component, `${selector[key]}.json`));
      return [key, key === "documents" ? validateServiceManifest(value, selector[key]) : validateManifest(value, component, selector[key])];
    }));
    for (const [file, expected] of [["package.json", manifests.pi.recipeIdentity.packageJsonSha256], ["package-lock.json", manifests.pi.recipeIdentity.packageLockSha256]]) {
      if (sha256(readFileSync(join(repoRoot, file))) !== expected) invalid();
    }
    return manifests;
  } catch { invalid(); }
}
