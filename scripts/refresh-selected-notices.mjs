#!/usr/bin/env node
// Rebind the existing source catalogue to the verified selected payloads.
// Notice text is read, never reconstructed from an SPDX label.
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { verifyInstalledVendorArtifacts } from '../src/shims/dist-artifacts.mjs';
import { generateNotices } from './generate-third-party-notices.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hash = b => createHash('sha256').update(b).digest('hex');
const path = join(root, 'config/distribution/legal-notice-inputs.json');
const previous = JSON.parse(await readFile(path, 'utf8'));
const selected = await verifyInstalledVendorArtifacts({ repoRoot: root });
const catalogue = { ...previous, generatedAt: previous.generatedAt, bindings: previous.bindings.filter(b => !['pi','llama','downloader','documents','upstream-pi','haccu-license'].includes(b.id)), components: previous.components.filter(c => !['pi','llama','downloader','documents'].includes(c.family)), texts: { ...previous.texts } };
const piLicense = await readFile(join(root, 'legal/upstream/pi-1.11.0-LICENSE'));
const piNotice = { binding: 'upstream-pi', path: 'LICENSE', sha256: hash(piLicense) };
catalogue.bindings.push({ id: 'upstream-pi', path: 'legal/upstream/pi-1.11.0-LICENSE', sha256: piNotice.sha256 });
catalogue.texts[piNotice.sha256] = piLicense.toString('utf8');
for (const family of ['pi','llama','downloader','documents']) {
  const item = selected[family], manifestPath = `vendor/manifests/${item.component}/${item.artifactId}.json`;
  catalogue.bindings.push({ id: family, path: manifestPath, sha256: hash(await readFile(join(root, manifestPath))) });
  const files = new Map((item.manifest.files ?? item.manifest.entries).map(f => [f.path,f]));
  async function notices(paths) {
    const out = [];
    for (const path of paths) {
      const file = files.get(path), bytes = await readFile(join(item.root,path));
      if (!file || hash(bytes) !== file.sha256) throw Error('MIRA_LEGAL_INPUT_MISMATCH');
      catalogue.texts[file.sha256] = bytes.toString('utf8'); out.push({ binding: family, path, sha256: file.sha256 });
    }
    return out;
  }
  if (family !== 'pi' && family !== 'documents') {
    const entry = item.manifest.files.find(f => f.path === (family === 'llama' ? 'bin/llama-server' : 'bin/llama'));
    const refs = await notices([...files.keys()].filter(p => p.startsWith('licenses/')));
    catalogue.components.push({ id: `${family}:payload`, family, name: item.component, version: item.artifactId, scope: 'bundled', location: 'payload', license: family === 'llama' ? 'MIT AND BSD-3-Clause AND LicenseRef-NVIDIA-CUDA' : 'MIT AND Apache-2.0 AND OpenSSL', metadata: { binding: family, path: entry.path, sha256: entry.sha256 }, evidence: 'bundled_notice', notices: refs });
    continue;
  }
  for (const [path,entry] of files) {
    if (!path.startsWith('node_modules/') || !path.endsWith('/package.json')) continue;
    const tail = path.slice(path.lastIndexOf('node_modules/')+13).split('/');
    if (tail.length !== (tail[0].startsWith('@') ? 3 : 2)) continue;
    const metadata = JSON.parse(await readFile(join(item.root,path),'utf8')), location = dirname(path);
    const own = [...files.keys()].filter(p => dirname(p) === location && /^(licen[sc]e|copying|notice|copyright)([._-]|$)/i.test(p.slice(location.length+1)));
    let refs = await notices(own);
    if (!refs.length) {
      const readme = [...files.keys()].find(p => dirname(p) === location && /^readme(?:\.|$)/i.test(p.slice(location.length+1)));
      if (readme) { const text = await readFile(join(item.root,readme),'utf8'); if (/Copyright[\s\S]*Permission is hereby granted[\s\S]*THE SOFTWARE IS PROVIDED/i.test(text)) refs = await notices([readme]); }
    }
    if (!refs.length && family === 'pi' && metadata.name?.startsWith('@earendil-works/')) refs = [piNotice];
    if (!refs.length) {
      const old = previous.components.find(c => c.family === family && c.location === location && c.metadata.sha256 === entry.sha256);
      if (old) refs = old.notices.filter(n => n.binding !== family);
    }
    // The two-file adapter is first-party code, not the domutils package it forwards to.
    if (family === 'documents' && location === 'node_modules/domutils' && metadata.name === '@haccu/dom-adapter') {
      const members = [...files.keys()].filter(p => p.startsWith(location + '/'));
      if (members.length !== 2) throw Error('MIRA_ADAPTER_REVIEW_REQUIRED');
      for (const name of ['index.js', 'package.json']) {
        const source = await readFile(join(root, 'vendor/inputs/documents-public-beta/dom-adapter', name));
        if (files.get(location + '/' + name)?.sha256 !== hash(source)) throw Error('MIRA_ADAPTER_REVIEW_REQUIRED');
      }
      const text = await readFile(join(root, 'LICENSE'), 'utf8');
      const license = { id: 'haccu-license', path: 'LICENSE', sha256: hash(text) };
      catalogue.bindings.push(license);
      catalogue.texts[license.sha256] = text;
      refs = [{ binding: license.id, path: license.path, sha256: license.sha256 }];
      metadata.license = 'Apache-2.0';
    }
    // Keep reviewed native supplements only for the same package identity.
    const prior = previous.components.find(c => c.family === family && c.location === location);
    for (const notice of prior?.notices ?? []) {
      if (!notice.binding.startsWith('supplement-')) continue;
      if (prior.metadata.sha256 !== entry.sha256) throw Error('MIRA_NATIVE_NOTICE_REVIEW_REQUIRED');
      if (!refs.some(ref => ref.binding === notice.binding)) refs.push(notice);
    }
    // Preserve nested font, codec and vendored notices under their owner.
    const nested = [...files.keys()].filter(p => p.startsWith(location + '/') &&
      !p.slice(location.length + 1).includes('node_modules/') && !own.includes(p) &&
      /^(?:licen[sc]e|copying|notice|copyright(?:notice)?|authors|patents)(?:[._-]|$)/i.test(basename(p)));
    refs.push(...await notices(nested));
    catalogue.components.push({ id: `${family}:${location}`, family, name: metadata.name || location, version: metadata.version || 'unspecified', scope: 'bundled', location, license: typeof metadata.license === 'string' ? metadata.license : null, metadata: { binding: family,path,sha256: entry.sha256 }, evidence: refs.length ? (refs.every(r=>r.binding===family)?'bundled_notice':'upstream_notice') : 'declaration_only', notices: refs });
  }
}
const used = new Set(catalogue.components.flatMap(c=>c.notices.map(n=>n.sha256)));
catalogue.texts = Object.fromEntries(Object.entries(catalogue.texts).filter(([h])=>used.has(h)));
await writeFile(path,JSON.stringify(catalogue,null,2)+'\n');
console.log(JSON.stringify(await generateNotices(root)));
