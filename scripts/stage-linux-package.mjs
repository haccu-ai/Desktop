#!/usr/bin/env node
// Rebound Legacy14909a DEB assembly. Existing vendor manifests own payload
// integrity; dpkg owns packaging. No vendor build or model is staged here.
import { cp, mkdir, readFile, writeFile, rm, lstat, chmod, readdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cleanSource, packageReceipt, packageRoot, renderPackageRoot } from './linux-package-receipt.mjs';
import { linuxControlFields, readProductMetadata } from './product-metadata.mjs';
import { verifyInstalledVendorArtifacts } from '../src/shims/dist-artifacts.mjs';
import { resolveMediaToolArtifact } from '../src/shims/dist-media-tool.mjs';
import { verifyInstalledTree, inventoryTree } from './verify-installed-tree.mjs';
import { verifyDriverlessLaunch } from './verify-driverless-launch.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
import { stageBrowser } from '../packaging/linux/stage-browser.mjs';
const desktop = process.argv[2] === '--desktop';
const args = process.argv.slice(desktop ? 3 : 2);
const candidate = args.length === 1 && args[0] === '--candidate';
if (args.length && !candidate) throw Error('MIRA_PACKAGE_ARGUMENT_INVALID');
const run = (file,args) => { const result = spawnSync(file,args,{cwd:root,encoding:'utf8',shell:false,maxBuffer:16*1024*1024}); if(result.status!==0) throw Error(result.stderr || `${file} failed`); return result.stdout.trim(); };
const source = candidate ? run('git',['rev-parse','HEAD']) : cleanSource(root);
const metadata = await readProductMetadata(root);
const verified = await verifyInstalledVendorArtifacts({repoRoot:root});
const ffmpeg = await resolveMediaToolArtifact(root);
if (process.version !== 'v22.24.0') throw Error('MIRA_PACKAGE_NODE_VERSION_INVALID');
// Root-owned DEB contents must work for an ordinary desktop or WSL account.
process.umask(0o022);
const stage = join(root,'build/deb-root'), app = join(stage,packageRoot);
// Never follow a replacement symlink through destructive staging.
for (const path of [join(root,'build'),stage]) { try { const s=await lstat(path);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid())throw Error('MIRA_STAGE_UNSAFE'); } catch(e){if(e.code!=='ENOENT')throw e;} }
await rm(stage,{recursive:true,force:true});
const tracked = run('git',['ls-files','-z']).split('\0').filter(Boolean);
const scripts = new Set(['scripts/verify-installed-tree.mjs','scripts/product-metadata.mjs','scripts/generate-third-party-notices.mjs','scripts/legal-inputs.mjs','scripts/legal-components.mjs']);
const documents = JSON.parse(await readFile(join(root,'config/distribution-documents.json'),'utf8')).documents;
for (const path of documents) if(!/^[A-Z][A-Z0-9-]*\.md$/.test(path))throw Error('MIRA_DOCUMENT_PATH_INVALID');
const selected = tracked.filter(p=>p.startsWith('src/')||p.startsWith('config/')||p.startsWith('legal/')||p.startsWith('vendor/')||scripts.has(p)||['package.json','package-lock.json','tools/code-editor/package-lock.json','LICENSE',...documents].includes(p));
for (const path of selected) {
  const info=await lstat(join(root,path)); if(!info.isFile()||info.isSymbolicLink())throw Error('MIRA_PACKAGE_INPUT_INVALID');
  await mkdir(dirname(join(app,path)),{recursive:true}); await cp(join(root,path),join(app,path));
  await chmod(join(app,path), info.mode & 0o100 ? 0o755 : 0o644);
}
for(const [key,item] of Object.entries(verified)) {
  if(key==='paths')continue;
  await cp(item.root,join(app,'vendor-cache',item.component,item.artifactId,'payload'),{recursive:true,verbatimSymlinks:true});
}
await mkdir(join(app,'bin'),{recursive:true}); await cp(ffmpeg.path,join(app,'bin/ffmpeg'));
await mkdir(join(app,'node/bin'),{recursive:true});await cp(process.execPath,join(app,'node/bin/node'));
await mkdir(join(app,'sources/ffmpeg'),{recursive:true});
const sourceSpec=JSON.parse(await readFile(join(root,'config/distribution/ffmpeg-source.json'),'utf8'));
for(const entry of sourceSpec.files){const bytes=await readFile(join(root,'build/ffmpeg-source',entry.file));if(bytes.length!==entry.bytes||createHash('sha256').update(bytes).digest('hex')!==entry.sha256)throw Error('MIRA_CORRESPONDING_SOURCE_MISSING');await cp(join(root,'build/ffmpeg-source',entry.file),join(app,'sources/ffmpeg',entry.file));}
await mkdir(join(app,'licenses'),{recursive:true});await cp(resolve(dirname(process.execPath),'../LICENSE'),join(app,'licenses/Node.js-LICENSE'));
await cp(join(root,'legal/upstream/FFmpeg-6.1.1-copyright'),join(app,'licenses/FFmpeg-copyright'));
await mkdir(join(app,'build/phase2-supervisor/bin'),{recursive:true});await cp(verified.paths.supervisor,join(app,'build/phase2-supervisor/bin/mira-process-supervisor'));
// Cache extraction directories are private in a maintainer cache; installed
// immutable program directories must be traversable by ordinary users. File
// modes/symlink bytes remain exactly as their vendor manifests specify.
async function publicDirectories(path, documents = false) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) {
      const notices = path === app && ['licenses', 'sources'].includes(entry.name);
      await publicDirectories(file, documents || notices);
    } else if (documents && entry.isFile()) await chmod(file, 0o644);
  }
  await chmod(path, 0o755);
}
const browserDepends = ', ' + await stageBrowser(root, stage, app, run, { desktop });
await publicDirectories(app);
const choices = JSON.parse(await readFile(join(root,"config/installation-choices.json"),"utf8"));
const values={...Object.fromEntries(Object.entries(choices).map(([key,text])=>["CHOICE_"+key.toUpperCase(),text])),...linuxControlFields(metadata,desktop),COPYRIGHT_HOLDER:metadata.copyrightHolder,PRODUCT_DISPLAY_NAME:metadata.displayName,RELEASE_LABEL_LOWER:metadata.releaseSlug};
const render=async(input,output,extra={})=>{
  let text=renderPackageRoot(await readFile(join(root,input),'utf8'));for(const [k,v]of Object.entries({...values,...extra}))text=text.replaceAll(`@${k}@`,String(v));
  if(/@[A-Z_]+@/.test(text))throw Error('MIRA_TEMPLATE_UNBOUND');await mkdir(dirname(join(stage,output)),{recursive:true});await writeFile(join(stage,output),text);
};
await mkdir(join(stage,'usr/bin'),{recursive:true});await render('packaging/linux/local-llm-desktop','usr/bin/local-llm-desktop');await chmod(join(stage,'usr/bin/local-llm-desktop'),0o755);
await render('packaging/linux/local-llm-desktop.desktop.in','usr/share/applications/local-llm-desktop.desktop');
const installedSize=Number(run('du',['-sk',stage]).split(/\s/)[0]);await render('packaging/linux/control.in','DEBIAN/control',{INSTALLED_SIZE:installedSize,BROWSER_DEPENDS:browserDepends,DESKTOP_PRE_DEPENDS:desktop ? ", python3 (>= 3.9)" : ""});
await render('packaging/linux/preinst.in','DEBIAN/preinst');
await render('packaging/linux/postinst','DEBIAN/postinst');
for (const name of ['preinst','postinst']) await chmod(join(stage,'DEBIAN',name),0o755);
await writeFile(join(app,'release-files.json'),JSON.stringify({schema:'mira-installed-files-v1',source,candidate,version:metadata.packageVersion,files:await inventoryTree(app)},null,2)+'\n');
await verifyInstalledTree(app,{allowCandidate:candidate});
verifyDriverlessLaunch(app,verified.llama);
const output=join(root,'build/artifacts',desktop ? 'desktop' : '',metadata.linuxArtifact);await mkdir(dirname(output),{recursive:true});
run('dpkg-deb',['--root-owner-group','--build','-Zzstd','-z3',stage,output]);
const receipt = await packageReceipt(output, app, metadata, source, candidate);
if (!candidate) cleanSource(root, source);
await writeFile(output + '.receipt.json', JSON.stringify(receipt,null,2)+'\n');
console.log(JSON.stringify({artifact:output,...receipt}));
