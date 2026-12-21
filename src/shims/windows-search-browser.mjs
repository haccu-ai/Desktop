// Typed WSL→Windows browser mechanics reuse the existing Windows supervisor,
// PowerShell argument serializer and native Job settlement reader.
import { readCheckedFile } from "../lib/checked-read.mjs";
import { readFile, mkdir, lstat, writeFile, unlink } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join, normalize } from 'node:path';
import { directoryIdentity } from './app-vendor-launch.mjs';
import { runWindowsNativeChild, runCycleAChild } from './app-child-transport.mjs';
import { createAuxiliaryMarkerOps } from './auxiliary-markers.mjs';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const windowsPath = value => {
  const match = /^\/mnt\/([a-z])\/(.+)$/.exec(value);
  if (!match || normalize(value) !== value || /[\0\r\n\\:]/.test(match[2])) throw Error('MIRA_SEARCH_BROWSER_PATH_UNSAFE');
  return match[1].toUpperCase() + ':\\' + match[2].replaceAll('/', '\\');
};
export async function resolveWindowsUiSupervisor({ repoRoot, hostRoot }) {
  if (!/microsoft/i.test(await readFile('/proc/sys/kernel/osrelease', 'utf8'))) throw Error('MIRA_SEARCH_BROWSER_PLATFORM_INVALID');
  const config = JSON.parse(await readFile(join(repoRoot, 'config/distribution/windows-browser.json'), 'utf8'));
  if (config.filename !== 'mira-browser-supervisor.exe' || !/^[0-9a-f]{64}$/.test(config.sha256)) throw Error('MIRA_SEARCH_BROWSER_HOST_INVALID');
  const supervisor = join(hostRoot, config.filename);
  const info = await lstat(supervisor);
  if (!info.isFile() || digest(await readCheckedFile(supervisor, info)) !== config.sha256) throw Error('MIRA_SEARCH_BROWSER_HOST_INVALID');
  return supervisor;
}
export async function createWindowsSearchBrowserProcess({ dataRoot, repoRoot, hostRoot, windowsDataRoot, signal }) {
  const supervisor = await resolveWindowsUiSupervisor({ repoRoot, hostRoot });
  const ownedRoot = await lstat(windowsDataRoot);
  if (!ownedRoot.isDirectory() || ownedRoot.isSymbolicLink()) throw Error('MIRA_SEARCH_BROWSER_PATH_UNSAFE');
  // A fixed read-only Win32 call proves interop is available before any
  // browser operation/containment debt is created; no UI is opened here.
  const nativeRoot = await directoryIdentity({ supervisor, dataRoot: windowsPath(hostRoot), platform: 'win32',
    runCycleAChild: (command, args, options) => runCycleAChild({ command, args, ...options, parentSignal: signal, registerChild: () => {}, settleChild: () => {} }) });
  const windowOwner = await readFile(join(repoRoot, 'src/shims/windows-window-owner.ps1'), 'utf8');
  const sessionScript = join(repoRoot, 'src/shims/windows-search-session.ps1');
  const script = (await readFile(join(repoRoot, 'src/shims/windows-browser-verification.ps1'), 'utf8')) + '\n' + (await readFile(join(repoRoot, 'src/shims/windows-search-browser.ps1'), 'utf8'));
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  const markers = createAuxiliaryMarkerOps({ dataRoot, rootDigest: () => digest(nativeRoot + '\0' + dataRoot) });
  await markers.assertStartupClear();
  return Object.freeze({ async run(request, signal, onSettled) {
    if (typeof onSettled !== "function") throw Error("MIRA_SEARCH_BROWSER_PROCESS_INVALID");
    signal.throwIfAborted();
    const marker = await markers.create({ nonce: randomBytes(32).toString('hex') });
    const records = new Set();
    const input = join(request.output, '..', 'windows-request.json');
    try {
      signal.throwIfAborted();
      const value = { hostRoot: windowsPath(hostRoot), dataRoot: windowsPath(windowsDataRoot), profile: windowsPath(request.profile), output: windowsPath(request.output), ready: windowsPath(request.ready), url: request.url, visible: request.visible, session: request.session === true, login: request.login === true, accountOrigin:request.accountOrigin, captureExpression: request.captureExpression };
      // Keep arbitrary Unicode query text out of Windows' bounded command line.
      // This file lives in the already-owned private Windows request directory.
      await writeFile(input, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      const inputPath = Buffer.from(windowsPath(input)).toString('base64');
      // The native transport bounds its command line. Compress only the fixed
      // worker source; the search and all request data stay in the private file.
      const worker = request.visible ? windowOwner + '\n' + (request.session ? await readFile(sessionScript,'utf8') + '\n' : '') + script : script;
      const packed = gzipSync(worker).toString('base64');
      const source = `$miraInput=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${inputPath}'));$miraRequest=ConvertFrom-Json ([IO.File]::ReadAllText($miraInput,[Text.UTF8Encoding]::new($false,$true)))
$z=[IO.Compression.GZipStream]::new([IO.MemoryStream]::new([Convert]::FromBase64String('${packed}')),[IO.Compression.CompressionMode]::Decompress)
$r=[IO.StreamReader]::new($z)
try{. ([scriptblock]::Create($r.ReadToEnd()))}finally{$r.Dispose()}`;
      await runWindowsNativeChild({ supervisor, parentSignal: signal, signal, mode: 'ui',
        encodedCommand: Buffer.from(source, 'utf16le').toString('base64'), operationId: randomUUID(), sessionLifetime: request.session === true || request.login === true, timeoutMs: request.visible ? 600000 : 22000,
        registerChild: record => records.add(record), settleChild: record => records.delete(record), reportChildDebt: () => {} });
    } catch (error) {
      if (records.size) {
        // Never claim the Windows job empty after a lost protocol/interop peer.
        throw new Error('MIRA_SEARCH_BROWSER_CLEANUP_DEBT', { cause: error });
      }
      throw error;
    } finally {
      if (!records.size) onSettled({ release: async () => {
        await unlink(input).catch(error => { if (error.code !== 'ENOENT') throw error; });
        await markers.removeAfterSettled(marker);
      } });
    }
  } });
}
