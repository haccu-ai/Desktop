#!/usr/bin/env node
// Reproduce/reuse the existing S-APP Windows Job supervisor; no AI vendor build.
import { readCheckedFile } from "../src/lib/checked-read.mjs";
import { readFile, mkdir, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(await readFile(join(root, 'config/distribution/windows-browser.json'), 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
if (!/^build\/search-browser-windows(?:-[a-f0-9]{8})?\/mira-browser-supervisor\.exe$/.test(config.stagingPath)) throw Error('MIRA_BROWSER_BUILD_PATH_INVALID');
for (const [path, expected] of Object.entries(config.sourceFiles)) if (hash(await readFile(join(root, path))) !== expected) throw Error('MIRA_BROWSER_BUILD_SOURCE_CHANGED');
if (hash(await readFile(join(root, 'legal/upstream/MinGW-runtime-copyright'))) !== config.notice.sha256) throw Error('MIRA_BROWSER_BUILD_NOTICE_CHANGED');
const output = join(root, config.stagingPath);
for (const parent of [join(root, 'build'), dirname(output)]) {
  try { if ((await lstat(parent)).isSymbolicLink()) throw Error('MIRA_BROWSER_BUILD_PATH_INVALID'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
try {
  const info = await lstat(output);
  if (!info.isFile() || info.isSymbolicLink() || hash(await readCheckedFile(output, info)) !== config.sha256) throw Error('MIRA_BROWSER_BUILD_OUTPUT_CHANGED');
  console.log('REUSED_EXACT_WINDOWS_BROWSER_SUPERVISOR');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  const compiler = spawnSync('x86_64-w64-mingw32-g++', ['--version'], { encoding: 'utf8', shell: false });
  if (compiler.status !== 0 || compiler.stdout.split('\n')[0] !== config.compiler) throw Error('MIRA_BROWSER_BUILD_COMPILER_REQUIRED');
  await mkdir(dirname(output), { recursive: true });
  const built = spawnSync('x86_64-w64-mingw32-g++', [...config.arguments, 'native/process-supervisor/main.cpp', '-o', output], { cwd: root, shell: false, encoding: 'utf8', timeout: 30000 });
  if (built.status !== 0 || hash(await readCheckedFile(output, await lstat(output))) !== config.sha256) throw Error('MIRA_BROWSER_BUILD_NOT_REPRODUCED');
  console.log('BUILT_EXACT_WINDOWS_BROWSER_SUPERVISOR');
}
