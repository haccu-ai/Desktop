import { cp, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '../../scripts/linux-package-receipt.mjs';

// Windows wrapper only. The GCC notice is separate from the MinGW-w64 CRT.
export const wrapperNotices = [
  ['packaging/windows', 'MinGW-w64-runtime.txt', '6d9584e2d10c2b7c55275309f63055622cf479396cdd81f0270b82cfb1074d1d'],
  ['packaging/windows', 'WiX-LICENSE.txt', 'dfdf2048787635215a6baf3b9d461dee89a2904d246787258a44f072a98d4786'],
  ['packaging/windows', 'WiX-SOURCE.txt', '6591c9c1666da6865590fd3cd2a095a6a9f1bbd03b6be547a1c06ed1a311e0ec'],
  ['build/windows-source', 'wix3-3.14.1-wrapper-source.tar.gz', '9bcf8972dbab519e59892375b99c542d38abecaad00084fcc8618bd64ef25809']
];

export async function stageWindowsNotices(root, stage) {
  const files = [];
  for (const [dir, file, digest] of wrapperNotices) {
    const source = join(root, dir, file);
    const dest = join(stage, file);
    if (!(await lstat(source)).isFile()) throw Error('MIRA_WINDOWS_NOTICE_INVALID: ' + file);
    await cp(source, dest);
    if (!(await lstat(dest)).isFile() || await sha256(dest) !== digest) throw Error('MIRA_WINDOWS_NOTICE_INVALID: ' + file);
    files.push(file);
  }
  return files;
}
