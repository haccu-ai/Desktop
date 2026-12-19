#!/usr/bin/env node
// Stage the exact Ubuntu corresponding source next to its FFmpeg executable.
// No compilation or generated substitute for upstream copyright/licence text.
import{readFile,writeFile,mkdir}from'node:fs/promises';import{createHash}from'node:crypto';import{resolve,dirname,join}from'node:path';import{fileURLToPath}from'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),spec=JSON.parse(await readFile(join(root,'config/distribution/ffmpeg-source.json'))),out=join(root,'build/ffmpeg-source');
await mkdir(out,{recursive:true});for(const row of spec.files){const path=join(out,row.file);let bytes;try{bytes=await readFile(path);}catch(e){if(e.code!=='ENOENT')throw e;const r=await fetch(spec.baseUrl+row.file,{signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error('MIRA_SOURCE_DOWNLOAD_FAILED');bytes=Buffer.from(await r.arrayBuffer());}
if(bytes.length!==row.bytes||createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw Error('MIRA_SOURCE_INTEGRITY_FAILED');await writeFile(path,bytes);}
console.log(JSON.stringify({component:spec.component,version:spec.version,files:spec.files.length,source:spec.baseUrl}));
