// S-DIST selects the same accepted FFmpeg bytes in an installed package or
// source environment. The package depends on the distribution's ABI libraries;
// this does not admit arbitrary PATH binaries or move codec semantics to MIRA.
import { readCheckedFile } from "../lib/checked-read.mjs";
import { join } from 'node:path';
import { lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
export async function resolveMediaToolArtifact(repoRoot) {
  const sha256 = process.arch === 'arm64' ? 'dbb8cc21c4b4e0e9bbb750cf74f7af6b023199e1b311eb2f6aec31c9722ceb88' : 'ed16af623947494a72e284b6eb8ff225f2da22b38b5d5069c2fd4b4ba3384e41';
  let path = join(repoRoot, 'bin/ffmpeg');
  try { const info = await lstat(path); if (!info.isFile() || info.isSymbolicLink()) throw Error('VENDOR_ARTIFACT_INTEGRITY_INVALID'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; path = '/usr/bin/ffmpeg'; }
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || createHash('sha256').update(await readCheckedFile(path, info)).digest('hex') !== sha256) throw Error('VENDOR_ARTIFACT_INTEGRITY_INVALID');
  return Object.freeze({ path, sha256 });
}
