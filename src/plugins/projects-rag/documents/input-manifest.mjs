import { DocumentScopeError, ID, canonicalJson, manifestDigest } from './operation-permit.mjs';
const fail = () => { throw new DocumentScopeError('DOCUMENT_INPUT_MANIFEST_INVALID'); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value,key));
function relativeName(value) {
  return typeof value === 'string' && value.length > 0 && !/[\\\x00-\x1f\x7f]/.test(value)
    && !value.startsWith('/') && value.split('/').every(part => part && part !== '.' && part !== '..');
}
export function splitServiceArguments(args) {
  if (!plain(args) || typeof args.__mira_operation_scope !== 'string') fail();
  const { __mira_operation_scope: permit, ...ordinaryArguments } = args;
  canonicalJson(ordinaryArguments); //1MiB/64container bound before schema dispatch.
  return { permit, ordinaryArguments };
}
export function validateInputManifest(manifest, operationId) {
  if (typeof operationId !== 'string' || !ID.test(operationId) ||
      !exact(manifest,['v','operationId','inputs']) || manifest.v !== 1 ||
      manifest.operationId !== operationId || !Array.isArray(manifest.inputs)) fail();
  canonicalJson(manifest,32*1024*1024);
  const names = new Set(), paths = new Set(), inputs = [];
  for (const entry of manifest.inputs) {
    if (!exact(entry,['viewName','relativePath','bytes','sha256','sourceRevision']) ||
        !relativeName(entry.viewName) || !relativeName(entry.relativePath) ||
        !/^inputs\/[0-9a-f]{32}\/[^/]+$/.test(entry.relativePath) ||
        !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > 64*1024*1024 ||
        typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256) ||
        !(entry.sourceRevision === null || (Number.isSafeInteger(entry.sourceRevision) && entry.sourceRevision > 0)) ||
        names.has(entry.viewName) || paths.has(entry.relativePath)) fail();
    names.add(entry.viewName); paths.add(entry.relativePath);
    inputs.push(Object.freeze({...entry}));
  }
  return Object.freeze({manifest:Object.freeze({v:1,operationId,inputs:Object.freeze(inputs)}),
    sha256:manifestDigest(manifest)});
}
