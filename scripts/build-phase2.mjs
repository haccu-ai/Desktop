import { readCheckedFile } from "../src/lib/checked-read.mjs";
import { lstat, mkdir, open, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolveVendorArtifacts } from '../src/shims/dist-artifacts.mjs';
import { canonicalVendorLaunchContext } from '../src/shims/app-process.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceDist = join(repoRoot, 'third_party', 'llama.cpp', 'ui', 'apps', 'chat', 'dist');
async function assertSourceDistAbsent() {
  try { await lstat(sourceDist); }
  catch (error) { if (error?.code === 'ENOENT') return; throw error; }
  throw new Error('MIRA_SOURCE_UI_DIST_PRESENT');
}
if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('MIRA_PLATFORM_UNSUPPORTED');
await assertSourceDistAbsent();
const cleanEnv = { ...process.env };
delete cleanEnv.NODE_OPTIONS;
cleanEnv.NPM_CONFIG_NODE_OPTIONS = '--no-warnings';
cleanEnv.npm_config_node_options = '--no-warnings';
cleanEnv.NPM_CONFIG_SCRIPT_SHELL = '/bin/sh';
cleanEnv.npm_config_script_shell = '/bin/sh';
delete cleanEnv.HF_UI_VERSION;
delete cleanEnv.HF_WEBUI_VERSION;
for (const key of Object.keys(cleanEnv)) if (key.startsWith('VITE_PUBLIC_')) delete cleanEnv[key];

function run(executable, args, context = { cwd: repoRoot, env: cleanEnv }) {
  const result = spawnSync(executable, args, { ...context, encoding: 'utf8', maxBuffer: 67108864, shell: false });
  process.stdout.write(result.stdout || '');
  process.stderr.write(result.stderr || '');
  if (result.status !== 0) throw new Error('MIRA_CHILD_FAILED');
  return result.stdout.trim();
}
if (run('git', ['-C', 'third_party/llama.cpp', 'rev-parse', 'HEAD']) !== '3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41') throw new Error('MIRA_LLAMA_PIN_MISMATCH');
const verified = await resolveVendorArtifacts({ repoRoot });
const supervisorSource = join(repoRoot, 'native', 'process-supervisor');
const supervisorBuild = join(repoRoot, 'build', 'phase2-supervisor');
const supervisorBinary = join(supervisorBuild, 'bin', 'mira-process-supervisor');
const uid = process.getuid();
// F0_DIST_OWNED_SUPERVISOR_OUTPUT: every ancestor of the supervisor build must be
// physically inside this owned worktree, a directory, uid-owned and not a symlink.
for (let path = supervisorBuild; ; path = dirname(path)) {
  if (path === '/') throw new Error('MIRA_BUILD_DIR_UNSAFE');
  let info;
  try { info = await lstat(path); }
  catch (error) { if (error?.code === 'ENOENT' && path !== repoRoot) continue; throw new Error('MIRA_BUILD_DIR_UNSAFE'); }
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== uid) throw new Error('MIRA_BUILD_DIR_UNSAFE');
  if (path === repoRoot) break;
}
let existing = false;
try { const info = await lstat(supervisorBuild); existing = info.isDirectory() && !info.isSymbolicLink(); }
catch (error) { if (error?.code !== 'ENOENT') throw error; }
if (existing) {
  async function auditTree(root) {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const full = join(root, entry.name);
      const info = await lstat(full);
      if (info.isSymbolicLink() || info.uid !== uid || (info.isFile() && info.nlink > 1)) throw new Error('MIRA_BUILD_DIR_UNSAFE');
      if (info.isDirectory()) { await auditTree(full); continue; }
      if (!info.isFile()) throw new Error('MIRA_BUILD_DIR_UNSAFE');
    }
  }
  await auditTree(supervisorBuild);
  // An existing cache must name this exact native/process-supervisor source.
  const cache = await readFile(join(supervisorBuild, 'CMakeCache.txt'), 'utf8');
  const home = /^CMAKE_HOME_DIRECTORY:INTERNAL=(.*)$/m.exec(cache);
  if (!home || resolve(home[1]) !== supervisorSource) throw new Error('MIRA_BUILD_DIR_UNSAFE');
}
// Only /proc entries whose comm is the supervisor basename prefix are relevant.
// An unreadable matching reference is UNKNOWN and blocks; an active reference to the
// exact existing binary is refused, never deleted or stopped.
let targetBinary = null;
try { targetBinary = await stat(supervisorBinary); }
catch (error) { if (error?.code !== 'ENOENT') throw error; }
for (const pid of await readdir('/proc')) {
  if (!/^[0-9]+$/.test(pid)) continue;
  let comm;
  try { comm = (await readFile(join('/proc', pid, 'comm'), 'utf8')).trim(); }
  catch { continue; }
  if (!comm.startsWith('mira-process-su')) continue;
  let reference;
  try { reference = await stat(await realpath(join('/proc', pid, 'exe'))); }
  catch { throw new Error('MIRA_BUILD_PROC_UNKNOWN'); }
  if (targetBinary && reference.dev === targetBinary.dev && reference.ino === targetBinary.ino) {
    if (reference.uid !== uid) throw new Error('MIRA_BUILD_DIR_UNSAFE');
    throw new Error('MIRA_BUILD_PROC_ACTIVE');
  }
}
if (existing && targetBinary) {
  // Preserve the existing binary's exact original bytes in owned durable evidence
  // before replacing a proven inactive owned build.
  const bytes = await readCheckedFile(supervisorBinary, targetBinary);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const evidenceDir = join(repoRoot, '.phase4-evidence', 'f0');
  await mkdir(evidenceDir, { recursive: true, mode: 0o700 });
  const evidencePath = join(evidenceDir, `supervisor-binary-${digest.slice(0, 16)}.bin`);
  try {
    const handle = await open(evidencePath, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const kept = createHash('sha256').update(await readCheckedFile(evidencePath, await lstat(evidencePath))).digest('hex');
    if (kept !== digest) throw new Error('MIRA_BUILD_DIR_UNSAFE');
  }
  process.stdout.write(`MIRA_SUPERVISOR_BINARY_PRESERVED ${digest}\n`);
  await rm(supervisorBuild, { recursive: true });
}
await assertSourceDistAbsent();
run('cmake', ['-S', supervisorSource, '-B', supervisorBuild, '-G', 'Unix Makefiles', '-DCMAKE_BUILD_TYPE=Release']);
run('cmake', ['--build', supervisorBuild, '--target', 'mira-process-supervisor', '--parallel', '2']);
const output = await stat(verified.paths.supervisor);
if (!output.isFile() || output.isSymbolicLink() || output.uid !== uid || output.nlink > 1 || (output.mode & 0o111) === 0) throw new Error('MIRA_BUILD_ARTIFACT_MISSING');
process.stdout.write(`MIRA_SUPERVISOR_BINARY_OUTPUT ${createHash('sha256').update(await readCheckedFile(verified.paths.supervisor, output)).digest('hex')}\n`);
// The stock UI is frozen into this selected server's recipe/inventory. Actual
// root/sw.js serving and UiHost injection are retained production proof gates.
if (!verified.llama.manifest.recipeIdentity.stockUiInputDigest) throw new Error('MIRA_BUILD_ARTIFACT_MISSING');
run(verified.paths.llama, ['--version'], canonicalVendorLaunchContext(verified.paths.llama, cleanEnv));
await assertSourceDistAbsent();
