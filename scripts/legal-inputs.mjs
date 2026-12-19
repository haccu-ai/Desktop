import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { sha256, validateCatalogue } from './legal-components.mjs';
const fail = () => { throw new Error('MIRA_LEGAL_INPUT_MISMATCH'); };
const paths = Object.freeze({ catalogueSha256: 'config/distribution/legal-notice-inputs.json',
  productConfigSha256: 'config/product.json', legalInputModuleSha256: 'scripts/legal-inputs.mjs',
  legalComponentsSha256: 'scripts/legal-components.mjs', noticeGeneratorSha256: 'scripts/generate-third-party-notices.mjs' });
const localPath = path => typeof path === 'string' && path.length > 0 &&
  !path.startsWith('/') && !path.includes('\\') && !path.includes('\0') &&
  path.split('/').every(part => part && part !== '.' && part !== '..');
const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
export async function loadLegalInputs(projectRoot) {
  const bytes = {}, hashes = {};
  for (const [key, path] of Object.entries(paths)) {
    bytes[key] = await readFile(resolve(projectRoot, path));
    if (bytes[key].length > 33554432) fail();
    hashes[key] = sha256(bytes[key]);
  }
  const catalogue = validateCatalogue(JSON.parse(decode(bytes.catalogueSha256)));
  const product = JSON.parse(decode(bytes.productConfigSha256));
  if (typeof product.name !== 'string' || !product.name || /[\r\n]/.test(product.name)) fail();
  const manifests = new Map();
  for (const binding of catalogue.bindings) {
    if (binding.path.startsWith('https://')) {
      const url = new URL(binding.path);
      if (url.username || url.password || url.hash) fail();
      // Frozen upstream source evidence only; generation never fetches this URL.
      continue;
    }
    if (!localPath(binding.path)) fail();
    const raw = await readFile(resolve(projectRoot, binding.path));
    if (raw.length > 33554432 || sha256(raw) !== binding.sha256) fail();
    if (binding.path.startsWith('vendor/manifests/')) {
      const manifest = JSON.parse(decode(raw)), entries = manifest.files ?? manifest.entries;
      if (!Array.isArray(entries)) fail();
      manifests.set(binding.id, new Map(entries.map(entry => [entry.path, entry])));
    }
  }
  const bindings = new Map(catalogue.bindings.map(binding => [binding.id, binding]));
  for (const row of catalogue.components) {
    const manifest = manifests.get(row.metadata.binding);
    if (manifest && manifest.get(row.metadata.path)?.sha256 !== row.metadata.sha256) fail();
    for (const notice of row.notices) {
      const source = bindings.get(notice.binding), inventory = manifests.get(notice.binding);
      if (inventory && inventory.get(notice.path)?.sha256 !== notice.sha256) fail();
      if (source.path.startsWith('https://') && source.sha256 !== notice.sha256) fail();
    }
  }
  for (const [id, manifest] of manifests) {
    for (const path of manifest.keys()) {
      if (!path.startsWith('node_modules/') || !path.endsWith('/package.json')) continue;
      const tail = path.slice(path.lastIndexOf('node_modules/') + 13).split('/');
      if (tail.length !== (tail[0].startsWith('@') ? 3 : 2)) continue;
      if (catalogue.components.filter(row => row.metadata.binding === id && row.metadata.path === path).length !== 1) fail();
    }
  }
  return { catalogue, hashes, productName: product.name };
}
