#!/usr/bin/env node
// Recipient materials for the two standard installers. No publication or network.
import {createHash} from 'node:crypto';
import {readCheckedFile} from '../src/lib/checked-read.mjs';
import {copyFile,lstat,mkdir,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {sha256} from './linux-package-receipt.mjs';
import {generateNotices} from './generate-third-party-notices.mjs';
import {platformNotices} from './platform-notices.mjs';
import {stageWindowsNotices} from '../packaging/windows/stage-notices.mjs';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
const readJSON=async path=>JSON.parse(await readFile(join(root,path),'utf8'));
async function manifest(dir) {
  const entries=[];
  async function walk(relative) {
    for(const name of (await readdir(join(dir,relative))).sort()) {
      const path=join(relative,name),full=join(dir,path);
      if(/[\r\n\\]/.test(path))throw Error('Unsafe source name');
      const info=await lstat(full);
      if(info.isDirectory())await walk(path);
      else if(!info.isFile())throw Error('Non-regular source: '+path);
      else if(path!=='SHA256SUMS')entries.push(await sha256(full)+'  '+path+'\n');
    }
  }
  if(!(await lstat(dir)).isDirectory())throw Error('Expected a directory');
  await walk('');
  if(!entries.length)throw Error('Empty source bundle');
  return entries.join('');
}
export async function seal(dir) {
  const sums=join(dir,'SHA256SUMS');
  await writeFile(sums,await manifest(dir),{flag:'wx'});
  return sha256(sums);
}
export async function verify(dir,expected) {
  const sums=join(dir,'SHA256SUMS');
  const info=await lstat(sums);
  if(!/^[0-9a-f]{64}$/.test(expected)||!info.isFile()) throw Error('Source inventory mismatch');
  const contents=await readCheckedFile(sums, info);
  if(createHash('sha256').update(contents).digest('hex')!==expected||contents.toString('utf8')!==await manifest(dir))
    throw Error('Source inventory mismatch');
}
async function copy(source,to,expected) {
  const input=join(root,source);
  if(!(await lstat(input)).isFile())throw Error('Bad input: '+source);
  await mkdir(dirname(to),{recursive:true});
  await copyFile(input,to);
  if(await sha256(to)!==(expected??await sha256(input)))throw Error('Source mismatch: '+source);
}
async function assemble(dir,browser,cache) {
  await generateNotices(root,{check:true});
  const catalogue=await readJSON('config/distribution/legal-notice-inputs.json');
  await platformNotices(root,catalogue);
  await mkdir(dir); // never overwrite or clean up someone else's directory
  try {
    for(const file of ['LICENSE','NOTICE.md','legal/SOURCE-GUIDE.md','legal/THIRD-PARTY-NOTICES.txt',
      'legal/THIRD-PARTY-SUMMARY.md','legal/third-party-inventory.json','legal/BETA-TERMS.md',
      'legal/FIRST-PARTY-RIGHTS.md','legal/COPYRIGHT.md','legal/upstream/GPL-2',
      'legal/upstream/FFmpeg-6.1.1-copyright','legal/upstream/Node-v22.24.0-LICENSE',
      'legal/upstream/MinGW-runtime-copyright'])await copy(file,join(dir,file));
    const spec=await readJSON('config/distribution/ffmpeg-source.json');
    for(const item of spec.files) {
      if(!/^ffmpeg_[A-Za-z0-9._-]+$/.test(item.file))throw Error('Invalid FFmpeg input');
      await copy('build/ffmpeg-source/'+item.file,join(dir,'common/ffmpeg',item.file),item.sha256);
    }
    await mkdir(join(dir,'windows'));
    await stageWindowsNotices(root,join(dir,'windows'));
    await copy('legal/upstream/MinGW-runtime-copyright',join(dir,'windows/MinGW-runtime-copyright'));
    const run=(script,...args)=>execFileSync('python3',[join(root,script),...args],{cwd:root,stdio:'inherit'});
    run('packaging/native-source-kit.py',root,join(dir,'common/native'),'--cache',cache);
    await mkdir(join(dir,'linux'));
    run('packaging/linux/browser-source-kit.py',browser,join(dir,'linux/browser'));
    const product=await readJSON('config/product.json');
    await writeFile(join(dir,'README.txt'),product.name+' '+product.displayVersion+
      ' — notices and corresponding source\n\nSee legal/SOURCE-GUIDE.md. To verify all files on Linux, run sha256sum -c SHA256SUMS from this directory.\n');
    const checksum=await seal(dir);
    await verify(dir,checksum);
    console.log(checksum+'  SHA256SUMS');
  } catch(error) {
    await rm(dir,{recursive:true,force:true});
    throw error;
  }
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const [mode,out,arg,cache,...extra]=process.argv.slice(2);
  if(mode==='--check'&&out&&arg&&!cache&&!extra.length)await verify(resolve(out),arg);
  else if(mode==='--assemble'&&out&&arg&&cache&&!extra.length)
    await assemble(resolve(out),resolve(arg),resolve(cache));
  else throw Error('Use --assemble NEW_DIR BROWSER_INPUT NATIVE_CACHE or --check DIR EXPECTED_SHA256SUMS_DIGEST');
}
