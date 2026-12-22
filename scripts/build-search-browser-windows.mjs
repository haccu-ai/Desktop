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
// Windows installer and runtime binaries share the pinned compiler and runtime notices.
async function verifyOrBuild(path, source, args, expected, libraries = []) {
  const output = join(root, path);
  for (const parent of [join(root, 'build'), dirname(output)]) {
    try { if ((await lstat(parent)).isSymbolicLink()) throw Error('MIRA_BROWSER_BUILD_PATH_INVALID'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  try {
    const info = await lstat(output);
    if (!info.isFile() || info.isSymbolicLink() || hash(await readCheckedFile(output, info)) !== expected) throw Error('MIRA_BROWSER_BUILD_OUTPUT_CHANGED');
    console.log('REUSED_EXACT_WINDOWS_BINARY', path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const compiler = spawnSync('x86_64-w64-mingw32-g++', ['--version'], { encoding: 'utf8', shell: false });
    if (compiler.status !== 0 || compiler.stdout.split('\n')[0] !== config.compiler) throw Error('MIRA_BROWSER_BUILD_COMPILER_REQUIRED');
    await mkdir(dirname(output), { recursive: true });
    const built = spawnSync('x86_64-w64-mingw32-g++', [...args, source, ...libraries, '-o', output], { cwd: root, shell: false, encoding: 'utf8', timeout: 30000 });
    if (built.status !== 0 || hash(await readCheckedFile(output, await lstat(output))) !== expected) throw Error('MIRA_BROWSER_BUILD_NOT_REPRODUCED');
    console.log('BUILT_EXACT_WINDOWS_BINARY', path);
  }

}
const entry = 'packaging/windows/launcher.cpp';
if (hash(await readFile(join(root,entry))) !== config.launcher.sourceSha256) throw Error('MIRA_WINDOWS_LAUNCHER_SOURCE_CHANGED');
await verifyOrBuild(config.stagingPath, 'native/process-supervisor/main.cpp', config.arguments, config.sha256);
await verifyOrBuild('build/windows-launcher/HACCU.exe', entry, [...config.arguments, '-mwindows'], config.launcher.sha256);
const check = 'packaging/windows/install-folder.cpp';
if (hash(await readFile(join(root, check))) !== config.folderCheck.sourceSha256) throw Error('MIRA_FOLDER_CHECK_SOURCE_CHANGED');
await verifyOrBuild('build/windows-launcher/InstallFolder.dll', check, [...config.arguments, '-shared', '-Wl,--image-base,0x180000000'], config.folderCheck.sha256, ['-lmsi']);
