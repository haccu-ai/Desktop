import { runtime as runtimeTarget } from "../../../lib/runtime-target.mjs";
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const component = runtimeTarget.components.documents;
const publicExports = new Set(['docx', 'exceljs', 'jszip', 'pdf-lib', 'pdf-parse',
  'pdf-parse/worker', 'pptxgenjs', 'tesseract.js', '@tesseract.js-data/eng', 'utif',
  'pngjs', 'image-size', '@dagrejs/dagre', '@modelcontextprotocol/sdk/server/mcp.js',
  '@modelcontextprotocol/sdk/server/stdio.js', 'zod/v4', 'cheerio', 'ipaddr.js', 'unzipper', 'tar-stream']);
const invalid = () => { throw new Error('DOCUMENT_DEPENDENCY_UNVERIFIED'); };

// The application resolver owns verification and immutable payload lifetime.
// This is a closed public dependency/resource adapter, never a runtime installer.
export function createDocumentDependencies(verifiedDocuments) {
  if (!verifiedDocuments || !Object.isFrozen(verifiedDocuments)
    || verifiedDocuments.component !== component || typeof verifiedDocuments.root !== 'string' || !isAbsolute(verifiedDocuments.root)
    || !Object.isFrozen(verifiedDocuments.manifest)
    || verifiedDocuments.manifest.component !== component
    || verifiedDocuments.artifactId !== verifiedDocuments.manifest.artifactId
    || typeof verifiedDocuments.artifactId !== 'string' || !/^[0-9a-f]{64}$/.test(verifiedDocuments.artifactId)
    || !Array.isArray(verifiedDocuments.manifest.entries)) invalid();
  const root = verifiedDocuments.root;
  const files = new Set(verifiedDocuments.manifest.entries.filter(entry => entry.type === 'file').map(entry => entry.path));
  if (!files.has('package.json')) invalid();
  const anchoredRequire = createRequire(join(root, 'package.json'));
  function resolvePublic(specifier) {
    if (!publicExports.has(specifier)) invalid();
    let resolved;
    try { resolved = anchoredRequire.resolve(specifier); } catch { invalid(); }
    const name = relative(root, resolved).split(sep).join('/');
    if (isAbsolute(name) || name === '..' || name.startsWith('../') || !files.has(name)) invalid();
    return resolved;
  }
  function resource(name, directory = false) {
    if (directory ? ![...files].some(path => path.startsWith(name + '/')) : !files.has(name)) invalid();
    return join(root, name) + (directory ? sep : '');
  }
  const resources = Object.freeze({
    pdfStandardFonts: resource('node_modules/pdfjs-dist/standard_fonts', true),
    pdfCmaps: resource('node_modules/pdfjs-dist/cmaps', true),
    pdfWasm: resource('node_modules/pdfjs-dist/wasm', true),
    tesseractWorker: resource('node_modules/tesseract.js/src/worker-script/node/index.js'),
    tesseractCore: resource('node_modules/tesseract.js-core', true),
    tesseractEnglish: resource('node_modules/@tesseract.js-data/eng/4.0.0', true),
  });
  resource('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf');
  resource('node_modules/@tesseract.js-data/eng/4.0.0/eng.traineddata.gz');
  return Object.freeze({ resources, resolvePublic,
    requirePublic(specifier) { return anchoredRequire(resolvePublic(specifier)); },
    importPublic(specifier) { return import(pathToFileURL(resolvePublic(specifier)).href); },
  });
}
