// Attach the exact platform documents to the same download on both hosts.
// Only an explicit refresh reads build inputs; installed verification uses
// the frozen text hashes and the tracked guide, not a maintainer's cache.
import { readCheckedFile } from "../src/lib/checked-read.mjs";
import {readFile,writeFile,lstat} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {sha256,validateCatalogue} from './legal-components.mjs';
import {generateNotices} from './generate-third-party-notices.mjs';

const guide='legal/SOURCE-GUIDE.md';
const linux='packaging/linux/',win='packaging/windows/';
const groups=[
  ['source-guide','Source locations and component terms','1','Apache-2.0',[guide]],
  ['linux-browser','Linux and Windows (WSL): Chromium and component credits','159.0.8154.107','BSD-3-Clause AND LicenseRef-Chromium-Components',
    ['build/browser-input/LICENSE','build/browser-input/CREDITS.txt',linux+'CHROMIUM.md',
      ...['PipeWire-LICENSE.txt','S2-LICENSE.txt','S2-NOTICE.txt','Vulkan-Utility-Libraries-LICENSE.md','libdrm-MIT.txt'].map(f=>linux+'chromium-notices/'+f)]],
  ['windows-installer','Windows only: WiX and MinGW-w64 runtime notices','3.14.1','MS-RL AND LicenseRef-MinGW-w64',
    ['WiX-LICENSE.txt','WiX-SOURCE.txt','MinGW-w64-runtime.txt'].map(f=>win+f)]
];
export async function platformNotices(root,catalogue,refresh=false) {
  const binding='platform-guide';
  const metadata={binding,path:guide,sha256:sha256(await readFile(join(root,guide)))};
  const rows=[];
  for(const [key,name,version,license,paths] of groups) {
    const notices=[];
    for(const path of paths) {
      const file=join(root,path);
      const info=await lstat(file); if(!info.isFile())throw Error('Non-regular notice: '+path);
      const bytes=await readCheckedFile(file, info),digest=sha256(bytes);
      if(refresh) catalogue.texts[digest]=bytes.toString('utf8');
      if(catalogue.texts[digest]!==bytes.toString('utf8'))throw Error('Unreviewed platform notice: '+path);
      notices.push({binding,path,sha256:digest});
    }
    rows.push({id:'supplement:'+key,family:'supplement',name,version,scope:'bundled',location:key,license,metadata,evidence:'bundled_notice',notices});
  }
  const ids=new Set(rows.map(r=>r.id));
  if(refresh) {
    catalogue.bindings=catalogue.bindings.filter(b=>b.id!==binding);
    catalogue.bindings.push({id:binding,path:guide,sha256:metadata.sha256});
    catalogue.components=catalogue.components.filter(r=>!ids.has(r.id)).concat(rows);
    const used=new Set(catalogue.components.flatMap(c=>c.notices.map(n=>n.sha256)));
    for(const h in catalogue.texts)if(!used.has(h))delete catalogue.texts[h];
  }
  if(JSON.stringify(catalogue.components.filter(r=>ids.has(r.id)))!==JSON.stringify(rows))
    throw Error('MIRA_PLATFORM_NOTICE_MISMATCH');
  validateCatalogue(catalogue);
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2);
  if(args.length!==1||!['--check','--refresh'].includes(args[0]))throw Error('Specify --check or --refresh');
  const root=dirname(dirname(fileURLToPath(import.meta.url)));
  const path=join(root,'config/distribution/legal-notice-inputs.json');
  const data=JSON.parse(await readFile(path,'utf8')),refresh=args[0]==='--refresh';
  await platformNotices(root,data,refresh);
  if(refresh)await writeFile(path,JSON.stringify(data,null,2)+'\n');
  console.log(await generateNotices(root,{check:!refresh}));
}
