// Run from the selected payload directory under the ESM loader, not the
// development checkout's node_modules. Historical preparation probes stay frozen.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { verifyInstalledVendorArtifacts } from "../src/shims/dist-artifacts.mjs";
const {pi} = await verifyInstalledVendorArtifacts({repoRoot:process.cwd()});
const imports = [
  "marked",
  "@earendil-works/pi-ai", "@earendil-works/pi-coding-agent", "@earendil-works/pi-tui",
  "@earendil-works/pi-ai/api/openai-completions.lazy","@earendil-works/pi-ai/api/openai-completions",
  "@earendil-works/pi-ai/api/constrained-sampling",
  "@earendil-works/pi-ai/api/simple-options","@earendil-works/pi-ai/providers/openrouter","openai","@anthropic-ai/sdk",
];
for (const [name, expected] of [["openai","7.59.0"],["@anthropic-ai/sdk","0.129.0"]]) {
  const version = JSON.parse(readFileSync(pi.root + "/node_modules/" + name + "/package.json")).version;
  assert.equal(version,expected); console.log(name,version);
}
const result = spawnSync(process.execPath, ["--input-type=module","--eval",`
  for (const name of ${JSON.stringify(imports)}) {
    const url = import.meta.resolve(name);
    if (!url.startsWith(${JSON.stringify(pathToFileURL(pi.root+"/").href)})) throw Error("Unverified import " + name);
    await import(name); console.log("OK",name);
  }`], {cwd:pi.root,stdio:"inherit"});
assert.equal(result.status,0); console.log("Verified Pi payload",pi.artifactId);
