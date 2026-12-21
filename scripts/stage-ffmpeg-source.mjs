#!/usr/bin/env node
// Stage only the pinned Ubuntu sources. Never rewrite a verified cached file.
import { lstat, readFile, mkdir, open, link, unlink } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readCheckedFile } from '../src/lib/checked-read.mjs';

const root = join(import.meta.dirname, '..');
const spec = JSON.parse(await readFile(join(root, 'config/distribution/ffmpeg-source.json')));
const out = join(root, 'build/ffmpeg-source');
const base = new URL(spec.baseUrl);
if (base.origin !== 'https://snapshot.ubuntu.com' || base.username || base.password ||
    !/^\/ubuntu\/\d{8}T\d{6}Z\/pool\/universe\/f\/ffmpeg\/$/.test(base.pathname) ||
    base.search || base.hash) throw Error('MIRA_SOURCE_URL_INVALID');

async function publishExclusive(directory, path, bytes) {
  const partial = join(directory, `.${randomBytes(8).toString('hex')}.partial`);
  const handle = await open(partial, 'wx', 0o644);
  try {
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await link(partial, path);
  } finally { await unlink(partial); }
}

await mkdir(out, { recursive: true });
if (!(await lstat(out)).isDirectory()) throw Error('MIRA_SOURCE_DIRECTORY_INVALID');
for (const row of spec.files) {
  if (!/^ffmpeg_[a-zA-Z0-9.+~-]+$/.test(row.file)) throw Error('MIRA_SOURCE_NAME_INVALID');
  const path = join(out, row.file);
  let bytes, fetched = false;
  try {
    const info = await lstat(path);
    if (info.size !== row.bytes) throw Error('MIRA_SOURCE_INTEGRITY_FAILED');
    bytes = await readCheckedFile(path, info);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const response = await fetch(new URL(row.file, base), { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error('MIRA_SOURCE_DOWNLOAD_FAILED');
    bytes = Buffer.from(await response.arrayBuffer());
    fetched = true;
  }
  if (bytes.length !== row.bytes || createHash('sha256').update(bytes).digest('hex') !== row.sha256)
    throw Error('MIRA_SOURCE_INTEGRITY_FAILED');
  if (fetched) await publishExclusive(out, path, bytes);
}
console.log(JSON.stringify({component:spec.component,version:spec.version,files:spec.files.length,source:spec.baseUrl}));
