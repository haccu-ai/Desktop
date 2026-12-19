import { createHash } from 'node:crypto';
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const fail = () => { throw new Error('MIRA_LEGAL_CATALOGUE_INVALID'); };
const string = value => typeof value === 'string' && value.length > 0;
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export function validateCatalogue(value) {
  if (!closed(value, ['schema', 'generatedAt', 'scope', 'bindings', 'components', 'texts']) ||
    value.schema !== 'mira-legal-source-catalogue-v1' || value.scope !== 'source-application' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.generatedAt) ||
    !Number.isFinite(Date.parse(value.generatedAt)) || !Array.isArray(value.bindings) ||
    !Array.isArray(value.components) || !value.components.length || !value.texts || typeof value.texts !== 'object' || Array.isArray(value.texts)) fail();
  const bindings = new Map(), texts = new Map(), ids = new Set(), usedTexts = new Set();
  for (const binding of value.bindings) {
    if (!closed(binding, ['id', 'path', 'sha256']) || !string(binding.id) || !string(binding.path) ||
      !hash(binding.sha256) || bindings.has(binding.id)) fail();
    bindings.set(binding.id, binding);
  }
  for (const [digest, text] of Object.entries(value.texts)) {
    if (!hash(digest) || !string(text) || sha256(Buffer.from(text, 'utf8')) !== digest) fail();
    texts.set(digest, text);
  }
  for (const row of value.components) {
    if (!closed(row, ['id', 'family', 'name', 'version', 'scope', 'location', 'license', 'metadata', 'evidence', 'notices']) ||
      ![row.id, row.family, row.name, row.version, row.location].every(string) || ids.has(row.id) ||
      !['bundled', 'external'].includes(row.scope) || !(row.license === null || string(row.license)) ||
      !closed(row.metadata, ['binding', 'path', 'sha256']) || !bindings.has(row.metadata.binding) ||
      !string(row.metadata.path) || !hash(row.metadata.sha256) ||
      !['bundled_notice', 'upstream_notice', 'declaration_only'].includes(row.evidence) || !Array.isArray(row.notices)) fail();
    ids.add(row.id);
    if ((row.evidence === 'declaration_only') !== (row.notices.length === 0)) fail();
    const refs = new Set();
    for (const notice of row.notices) {
      if (!closed(notice, ['binding', 'path', 'sha256']) || !bindings.has(notice.binding) || !string(notice.path) ||
        !hash(notice.sha256) || !texts.has(notice.sha256)) fail();
      const key = `${notice.binding}\0${notice.path}\0${notice.sha256}`;
      if (refs.has(key)) fail(); refs.add(key); usedTexts.add(notice.sha256);
    }
  }
  if (usedTexts.size !== texts.size) fail();
  return value;
}
// SPDX MIT permission and warranty terms only. Never import a different
// component's copyright line or treat a declaration as an upstream notice.
// Bind author credits to verified package.json bytes, not presumed ownership.
const packageCredits = new Map([
  ['b603509212196b5d09e10519bf252c1e344b79704d065e0d62886846f8554c80', 'Package author: Balearica. Contributors: Balearica and jeromewu.'],
  ['7b7c2579ea138d20d4f7699ca78ef16c526f35168dbf694f1d47cc861b0954d4', 'Package author: Nathan Rajlich.']
]);
const mitTerms = `Standard MIT terms (https://spdx.org/licenses/MIT.html)
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

export const inputHashKeys = Object.freeze(['catalogueSha256', 'productConfigSha256', 'legalInputModuleSha256', 'legalComponentsSha256', 'noticeGeneratorSha256']);
export function renderNotices(catalogue, generatedFrom, productName) {
  validateCatalogue(catalogue);
  if (!closed(generatedFrom, inputHashKeys) || inputHashKeys.some(key => !hash(generatedFrom[key])) || !string(productName) || /[\r\n]/.test(productName)) fail();
  const components = [...catalogue.components].sort((a, b) => compare(a.family, b.family) || compare(a.location, b.location) || compare(a.id, b.id));
  const summary = { components: components.length,
    declarationOnly: components.filter(row => row.evidence === 'declaration_only').length,
    unknownDeclaration: components.filter(row => row.license === null).length };
  summary.releaseReviewRequired = summary.declarationOnly > 0 || summary.unknownDeclaration > 0;
  const lines = [`${productName} — THIRD-PARTY SOURCE NOTICES`, `Generated: ${catalogue.generatedAt}`,
    'Scope: source application. This report is not release or redistribution approval.',
    'First-party licence terms remain separate from the component declarations and notices below.', ''];
  for (const row of components) {
    lines.push('='.repeat(78), `${row.name} ${row.version}`, `Membership: ${row.id}`, `Scope: ${row.scope}`,
      `Declared licence: ${row.license ?? 'UNKNOWN'}`, `Evidence: ${row.evidence}`,
      `Metadata: ${row.metadata.binding}:${row.metadata.path} SHA256 ${row.metadata.sha256}`);
    if (!row.notices.length) lines.push('No standalone notice is bound for this component; the recorded declaration is metadata, not a reconstructed notice.');
    if (!row.notices.length && row.scope === 'bundled' && row.license === 'MIT') {
      const credit = packageCredits.get(row.metadata.sha256);
      if (credit) lines.push(credit);
      lines.push('No copyright line supplied. See THIRD-PARTY-SUMMARY.md for published attribution.', mitTerms);
    }
    for (const notice of row.notices) lines.push(`Notice: ${notice.binding}:${notice.path} SHA256 ${notice.sha256}`);
    lines.push('');
  }
  for (const digest of Object.keys(catalogue.texts).sort(compare)) {
    lines.push('='.repeat(78), `NOTICE TEXT SHA256 ${digest}`, '', catalogue.texts[digest], '');
  }
  const notices = Buffer.from(`${lines.join('\n')}\n`, 'utf8');
  const inventory = Buffer.from(`${JSON.stringify({ schemaVersion: 3, generatedAt: catalogue.generatedAt,
    scope: catalogue.scope, generatedFrom, noticesSha256: sha256(notices), summary,
    bindings: catalogue.bindings, components }, null, 2)}\n`, 'utf8');
  return { notices, inventory, summary };
}
