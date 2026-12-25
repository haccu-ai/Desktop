#!/usr/bin/env node
// S-DIST's existing service-artifact-v1 recipe, using locked patched upstream
// packages. No Pi/llama rebuild, package patch or alternative document engine.
import { runtime } from '../src/lib/runtime-target.mjs';
import { mkdir,readFile,writeFile,cp,chmod,rm,rmdir,readdir,lstat,readlink,rename } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { homedir } from 'node:os';
import { validateServiceManifest,verifyServicePayload } from '../src/shims/dist-service-manifest.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),input=join(root,'vendor/inputs/documents-public-beta');
const work=join(root,'build/public-beta-documents'),payload=join(work,'payload');
const hash=b=>createHash('sha256').update(b).digest('hex'),digest=x=>hash(Buffer.from(JSON.stringify(x)));
const fileHash=async p=>{const h=createHash('sha256');for await(const b of createReadStream(p))h.update(b);return h.digest('hex');};
if(process.version!=='v22.24.0'||process.platform!=='linux')throw Error('MIRA_DOCUMENT_PRODUCER_PLATFORM');
const producerScriptSha256=await fileHash(fileURLToPath(import.meta.url));
// Refuse stale state rather than deleting or silently retrying a failed producer.
await mkdir(work);await mkdir(payload,{mode:0o700});
for(const name of ['package.json','package-lock.json']) {
  await cp(join(input,name),join(payload,name));
  await chmod(join(payload,name),0o644);
}
async function run(command,args,timeout,log){
  const env={...process.env,LC_ALL:'C',TZ:'UTC'};delete env.TAR_OPTIONS;delete env.GZIP;delete env.NODE_OPTIONS;
  const child=spawn(command,args,{cwd:payload,env,shell:false,detached:true,stdio:['ignore','pipe','pipe']});let output='',stdout='',stderr='',expired=false;
  child.stdout.on('data',b=>{output+=b;stdout+=b;if(output.length>8*1024*1024)child.kill('SIGTERM');});child.stderr.on('data',b=>{output+=b;stderr+=b;if(output.length>8*1024*1024)child.kill('SIGTERM');});
  const timer=setTimeout(()=>{expired=true;try{process.kill(-child.pid,'SIGTERM');}catch{}},timeout);let kill;
  child.once('spawn',()=>{kill=setTimeout(()=>{if(expired)try{process.kill(-child.pid,'SIGKILL');}catch{}},timeout+5000);});
  try{const [code,signal]=await once(child,'close');await writeFile(join(work,log),output);if(expired||code!==0||signal)throw Error('MIRA_DOCUMENT_PRODUCER_FAILED');return {stdout,stderr};}
  finally{clearTimeout(timer);clearTimeout(kill);}
}
// npm packs this local compatibility export into node_modules, never a symlink.
const adapter=join(payload,'dom-adapter');
await mkdir(adapter);
for(const name of ['package.json','index.js'])await cp(join(input,'dom-adapter',name),join(adapter,name));
const npm=resolve(dirname(process.execPath),'../lib/node_modules/npm/bin/npm-cli.js');
if(JSON.parse(await readFile(resolve(dirname(npm),'../package.json'),'utf8')).version!=='10.9.9')throw Error('MIRA_DOCUMENT_PRODUCER_NPM_VERSION');
await run(process.execPath,[npm,'ci','--install-links','--omit=dev','--ignore-scripts','--no-audit','--no-fund','--registry=https://registry.npmjs.org'],120000,'materialize.log');
const audit=await run(process.execPath,[npm,'audit','--install-links','--omit=dev','--json','--registry=https://registry.npmjs.org'],30000,'audit.json');if(JSON.parse(audit.stdout).metadata.vulnerabilities.total!==0)throw Error('MIRA_DOCUMENT_AUDIT_NOT_CLEAN');
const adapterSha256={};
for(const name of ['package.json','index.js']){
  adapterSha256[name]=await fileHash(join(adapter,name));
  if(adapterSha256[name]!==await fileHash(join(payload,'node_modules/domutils',name)))throw Error('MIRA_DOCUMENT_ADAPTER_MISMATCH');
  await rm(join(adapter,name));
}
await rmdir(adapter);
const entries=[];async function walk(relative=''){for(const name of(await readdir(join(payload,relative))).sort()){const path=relative?`${relative}/${name}`:name;const info=await lstat(join(payload,path));if(info.isDirectory())await walk(path);else if(info.isFile())entries.push({path,type:'file',bytes:info.size,mode:info.mode&0o777,sha256:await fileHash(join(payload,path))});else if(info.isSymbolicLink())entries.push({path,type:'symlink',target:await readlink(join(payload,path))});else throw Error('MIRA_DOCUMENT_PAYLOAD_TYPE');}}await walk();entries.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
const archive=join(work,'documents.tar.gz');await run('tar',['--sort=name','--mtime=@0','--owner=0','--group=0','--numeric-owner','--format=posix','--pax-option=delete=atime,delete=ctime','--create','--gzip','--file',archive,'--directory',payload,'.'],60000,'archive.log');
const component=runtime.components.documents,inventoryDigest=digest({v:1,entries});
if(await fileHash(fileURLToPath(import.meta.url))!==producerScriptSha256)throw Error('MIRA_DOCUMENT_PRODUCER_SOURCE_CHANGED');
const producer={schema:'mira-documents-locked-producer-v1',scriptSha256:producerScriptSha256,adapterSha256,materializer:['npm','ci','--install-links','--omit=dev','--ignore-scripts','--no-audit','--no-fund','--registry=https://registry.npmjs.org'],archive:'GNU tar sorted,posix,uid/gid0,mtime0,no atime/ctime,gzip',audit:'zero production npm advisories'};
await writeFile(join(work,'producer.json'),JSON.stringify(producer)+'\n');
const recipeIdentity={v:1,component,platform:'linux',arch:runtime.abi,nodeVersion:'v22.24.0',npmVersion:'10.9.9',packageJsonSha256:await fileHash(join(payload,'package.json')),packageLockSha256:await fileHash(join(payload,'package-lock.json')),producerManifestSha256:hash(Buffer.from(JSON.stringify(producer)+'\n')),materializedInventorySha256:inventoryDigest};
const recipeKey=digest(recipeIdentity),archiveSha256=await fileHash(archive),identity={v:1,component,recipeKey,inventoryDigest,archiveSha256},artifactId=digest(identity);
const manifest={schema:'mira-service-artifact-v1',component,artifactId,recipeIdentity,recipeKey,identity,archive:{releaseTag:`mira-vendor-v1-${component}-${artifactId}`,assetName:`${component}-${artifactId}.tar.gz`,sha256:archiveSha256,bytes:(await lstat(archive)).size},entries};
validateServiceManifest(manifest,artifactId);await verifyServicePayload(payload,manifest);
const destination=join(process.env.XDG_CACHE_HOME||join(homedir(),'.cache'),'mira/vendor/v1',component,artifactId);await mkdir(destination);await cp(payload,join(destination,'payload'),{recursive:true,verbatimSymlinks:true});await verifyServicePayload(join(destination,'payload'),manifest);
await writeFile(join(root,'vendor/manifests',component,`${artifactId}.json`),JSON.stringify(manifest)+'\n');
const selector=JSON.parse(await readFile(join(root,'vendor/active-artifacts.json'),'utf8'));selector.documents=artifactId;await writeFile(join(root,'vendor/active-artifacts.json'),JSON.stringify(selector)+'\n');
const path='config/distribution/documents.json',binding=JSON.parse(await readFile(join(root,path),'utf8'));binding.component=component;binding.nodeVersion=recipeIdentity.nodeVersion;binding.artifactId=artifactId;binding.manifestPath=`vendor/manifests/${component}/${artifactId}.json`;binding.manifestSha256=hash(Buffer.from(JSON.stringify(manifest)+'\n'));binding.archive=manifest.archive;await writeFile(join(root,path),JSON.stringify(binding,null,2)+'\n');
console.log(JSON.stringify({artifactId,archive,archiveSha256,entries:entries.length,audit:'ZERO',uploaded:false}));
