import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolveVendorArtifacts } from '../src/shims/dist-artifacts.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const canonicalLlama = join(repoRoot, 'third_party', 'llama.cpp');
const pin = '3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41';
const git = (args) => execFileSync('git', args, { cwd: canonicalLlama, encoding: 'utf8', shell: false }).trim();
if (git(['rev-parse', 'HEAD']) !== pin) throw new Error('MIRA_PHASE3_CANONICAL_LLAMA_PIN_MISMATCH');
if (git(['status', '--porcelain']) !== '') throw new Error('MIRA_PHASE3_CANONICAL_LLAMA_DIRTY');
const verified = await resolveVendorArtifacts({ repoRoot });
const recipe = verified.llama.manifest.recipeIdentity;
for (const [path, expected] of [
  ['scripts/phase3-cycle-a-llama-public-model-facts.patch', recipe.publicModelFactsPatchSha256],
  ['native/phase3-cycle-a/mira-cycle-a-facts.cpp', recipe.factsHelperSourceSha256],
  ['native/phase3-cycle-a/projector.hpp', recipe.projectorHelperSha256],
  ['native/phase3-cycle-a/CMakeLists.txt', recipe.factsHelperCmakeSha256],
]) {
  const actual = createHash('sha256').update(await readFile(join(repoRoot, path))).digest('hex');
  if (actual !== expected) throw new Error('MIRA_PHASE3_PATCH_HASH_MISMATCH');
}
if (!verified.llama.manifest.files.some((file) => file.path === 'bin/mira-cycle-a-facts')) throw new Error('MIRA_PHASE3_BUILD_ARTIFACT_MISSING');
process.stdout.write(verified.paths.facts + '\n');
