#!/usr/bin/env node
// Rebind retained installed-tree gate to the current app and selected manifests.
import { readFile,lstat,readdir,readlink } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join,resolve,dirname } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { verifyInstalledVendorArtifacts } from '../src/shims/dist-artifacts.mjs';
import { resolveMediaToolArtifact } from '../src/shims/dist-media-tool.mjs';
import { readProductMetadata } from './product-metadata.mjs';
import { generateNotices } from './generate-third-party-notices.mjs';
const hash=async p=>{const h=createHash('sha256');for await(const b of createReadStream(p))h.update(b);return h.digest('hex');};
export async function inventoryTree(root, { forInstall = false } = {}) {
  const rows=[];
  async function walk(relative='') {for(const name of (await readdir(join(root,relative))).sort()){
    const path=relative?`${relative}/${name}`:name;if(path==='release-files.json')continue;
    const info=await lstat(join(root,path));if(info.isSymbolicLink()){const target=await readlink(join(root,path));const actual=resolve(dirname(join(root,path)),target);if(!path.startsWith('vendor-cache/')||!actual.startsWith(resolve(root)+'/'))throw Error('MIRA_INSTALLED_SYMLINK');rows.push({path,type:'symlink',target});continue;}
    if (forInstall) {
      const required = info.isDirectory() || (info.mode & 0o111) ? 0o055 : 0o044;
      if ((info.mode & required) !== required) throw Error('MIRA_PACKAGE_ACCESS_INVALID: ' + path);
    }
    if(info.isDirectory())await walk(path);else if(info.isFile())rows.push({path,bytes:info.size,mode:info.mode&0o777,sha256:await hash(join(root,path))});else throw Error('MIRA_INSTALLED_FILE_TYPE');
  }}await walk();return rows;
}
// Check actual package bytes against the independent notice catalogue, not
// just a receipt generated from whatever the build host happened to contain.
export function verifyNoticeFiles(files,catalogue,spec) {
  const hashes=new Map(files.map(f=>[f.path,f.sha256]));
  function requireHash(path,expected) {
    if(!expected||hashes.get(path)!==expected)throw Error('MIRA_INSTALLED_NOTICE_MISMATCH: '+path);
  }
  const binding=id=>catalogue.bindings.find(b=>b.id===id)?.sha256;
  requireHash('licenses/Node.js-LICENSE',binding('node-bundled'));
  requireHash('licenses/FFmpeg-copyright',binding('ffmpeg-copyright'));
  if(spec.version!==catalogue.components.find(c=>c.id==='os:ffmpeg-executable')?.version||
    spec.files.length!==4||new Set(spec.files.map(f=>f.file)).size!==4)throw Error('MIRA_CORRESPONDING_SOURCE_MISSING');
  for(const f of spec.files)requireHash('sources/ffmpeg/'+f.file,f.sha256);
  if(hashes.has('browser/chromium')) {
    const refs=catalogue.components.find(c=>c.id==='supplement:linux-browser')?.notices;
    if(refs?.length!==8)throw Error('MIRA_BROWSER_NOTICES_MISSING');
    for(const n of refs) {
      const folder=n.path.includes('chromium-notices/')?'supplemental/':'';
      requireHash('licenses/chromium/'+folder+n.path.split('/').pop(),n.sha256);
    }
  }
}
export async function verifyInstalledTree(root,{allowCandidate=false}={}) {
  const manifest=JSON.parse(await readFile(join(root,'release-files.json'),'utf8'));
  if(manifest.schema!=='mira-installed-files-v1'||! /^[0-9a-f]{40}$/.test(manifest.source)||typeof manifest.candidate!=='boolean'||manifest.candidate&&!allowCandidate)throw Error('MIRA_RELEASE_IDENTITY_INVALID');
  if(JSON.stringify(await inventoryTree(root, { forInstall: true }))!==JSON.stringify(manifest.files))throw Error('MIRA_INSTALLED_INVENTORY_CHANGED');
  if(manifest.files.some(f=>/\.gguf$|(^|\/)\.git(\/|$)|^runtime\//i.test(f.path)))throw Error('MIRA_PACKAGE_PRIVATE_OR_MODEL_DATA');
  for(const path of ['browser/chromium','src/services/web/linux-search-session.mjs','src/services/web/linux-login-return.py','src/launcher.mjs','build/phase2-supervisor/bin/mira-process-supervisor','node/bin/node','bin/ffmpeg','licenses/Node.js-LICENSE','licenses/FFmpeg-copyright'])if(!manifest.files.some(f=>f.path===path))throw Error('MIRA_INSTALLED_INPUT_MISSING');
  const metadata=await readProductMetadata(root);if(metadata.packageVersion!==manifest.version)throw Error('MIRA_RELEASE_VERSION_MISMATCH');
  await verifyInstalledVendorArtifacts({repoRoot:root});await resolveMediaToolArtifact(root);const legal=await generateNotices(root,{check:true});
  // External user-selected weights are not shipped by this package. Preserve
  // declaration-only/unknown-external facts in the report; never fabricate a
  // notice absent from upstream. Every shipped component must have an actual
  // declared licence, and all provided notice bytes remain inventory-bound.
  const catalogue=JSON.parse(await readFile(join(root,'config/distribution/legal-notice-inputs.json'),'utf8'));
  verifyNoticeFiles(manifest.files,catalogue,JSON.parse(await readFile(join(root,'config/distribution/ffmpeg-source.json'),'utf8')));
  if(!allowCandidate&&catalogue.components.some(c=>c.scope==='bundled'&&!c.license))throw Error('MIRA_BUNDLED_LICENCE_UNKNOWN');
  return {source:manifest.source,version:manifest.version,candidate:manifest.candidate,files:manifest.files.length,legal};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{const args=process.argv.slice(2),index=args.indexOf('--root');const root=index>=0?resolve(args[index+1]):resolve(dirname(fileURLToPath(import.meta.url)),'..');
    if(args.some((a,i)=>a!=='--allow-candidate'&&a!=='--root'&&i!==index+1))throw Error('MIRA_VERIFY_ARGUMENT_INVALID');
    console.log(JSON.stringify(await verifyInstalledTree(root,{allowCandidate:args.includes('--allow-candidate')})));
  }catch(error){console.error(error.message);process.exitCode=1;}
}
