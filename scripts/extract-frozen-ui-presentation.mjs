// Export unchanged presentation assets from the verified original vendor UI.
// Run only against the original artifact on a temporary loopback asset server.
import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
const repo=resolve(import.meta.dirname,'..');
const origin=new URL(process.argv[2]||'http://127.0.0.1:41833');
if(origin.protocol!=='http:'||origin.hostname!=='127.0.0.1'||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)throw Error('local asset source required');
const recipeBytes=await readFile(join(repo,'config/ui-stock-source-bridge.json'));
const recipe=JSON.parse(recipeBytes), sourceId=recipe.vendorArtifact;
const sha=b=>createHash('sha256').update(b).digest('hex');
const payload=join(homedir(),'.cache/mira/vendor/v1/llama-runtime-linux-x86_64-cuda',sourceId,'payload');
const sourceManifest=JSON.parse(await readFile(join(repo,'vendor/manifests/llama-runtime-linux-x86_64-cuda',sourceId+'.json')));
for(const file of ['bin/llama-server','licenses/llama.cpp-LICENSE']){const entry=sourceManifest.files.find(e=>e.path===file);if(!entry||sha(await readFile(join(payload,file)))!==entry.sha256)throw Error('source artifact integrity mismatch');}
const get=async path=>{
  if(!/^\/[A-Za-z0-9_./-]*$/.test(path)||path.includes('..'))throw Error('unsafe asset '+path);
  let r=await fetch(origin.origin+path,{redirect:'error',signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('asset unavailable '+path);return {bytes:Buffer.from(await r.arrayBuffer()),type:r.headers.get('content-type')};};
const initial=new Map(await Promise.all(['/', '/sw.js',recipe.stockPath].map(async p=>[p,await get(p)])));
for(const [p,d] of [['/',recipe.rootSha256],['/sw.js',recipe.serviceWorkerSha256],[recipe.stockPath,recipe.stockSha256]])if(sha(initial.get(p).bytes)!==d)throw Error('frozen source drift '+p);
const root=initial.get('/').bytes.toString(), sw=initial.get('/sw.js').bytes.toString();
const paths=new Set(initial.keys());
paths.add('/build.json'); // The frozen version store fetches this outside the precache list.
for(const m of root.matchAll(/(?:href|src)="(?:\.\/)?([^"?#]+)"/g)){if(!/^(?:https?:|data:)/.test(m[1]))paths.add('/'+m[1].replace(/^\//,''));}
for(const m of sw.matchAll(/url:"([^"?#]+)"/g))paths.add('/'+m[1].replace(/^\//,''));
for(const m of sw.matchAll(/define\(\["\.\/([^"\]]+)"/g))paths.add('/'+m[1]+'.js');
if(paths.size>150)throw Error('unbounded asset inventory');

let size=0;const assets=[];let output=join(repo,'vendor/ui-frozen',sourceId);await mkdir(output,{recursive:true});
for(const p of [...paths].sort()){
 const a=initial.get(p)||await get(p);size+=a.bytes.length;if(size>64000000)throw Error('unbounded asset bytes');
 const compressed=gzipSync(a.bytes,{level:9});const file=sha(a.bytes)+'.gz';await writeFile(join(output,file),compressed,{mode:0o644});
 assets.push({url:p,file,contentType:a.type||'application/octet-stream',bytes:a.bytes.length,sha256:sha(a.bytes),compressedSha256:sha(compressed)});
}
const licenseRoot=join(payload,'licenses');
await copyFile(join(licenseRoot,'llama.cpp-LICENSE'),join(output,'LICENSE'));
await writeFile(join(repo,'config/frozen-ui-presentation.json'),JSON.stringify({schema:'mira-frozen-ui-presentation-v1',source:{component:'llama-runtime-linux-x86_64-cuda',artifactId:sourceId,rootSha256:recipe.rootSha256,stockSha256:recipe.stockSha256,serviceWorkerSha256:recipe.serviceWorkerSha256},assets},null,2)+'\n');
await writeFile(join(repo,'config/ui-stock-source-bridge.json'),recipeBytes);
console.log(JSON.stringify({assets:assets.length,totalBytes:size,compressedBytes:(await Promise.all(assets.map(a=>readFile(join(output,a.file))))).reduce((n,b)=>n+b.length,0)}));
