#!/usr/bin/env node
// Retained Legacy14909a verified Windows input stage; no SSH, credentials,
// public upload, native-Windows app or replacement WSL installer.
import { cp,mkdir,mkdtemp,readFile,rename,rm,writeFile,lstat } from 'node:fs/promises';
import { cleanSource, sha256 as sha, verifyLinuxPackage } from './linux-package-receipt.mjs';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { stageWindowsNotices } from '../packaging/windows/stage-notices.mjs';
import { readProductMetadata } from './product-metadata.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),stage=join(root,'build/windows-wsl-input');
const offline = process.argv[2] === '--offline';
if (process.argv.length !== (offline ? 4 : 2) || (offline && !process.argv[3])) {
  throw Error('Usage: stage-windows-wrapper.mjs [--offline <staged offline payload directory>]');
}
const source = cleanSource(root);
const metadata=await readProductMetadata(root),deb=join(root,'build/artifacts',metadata.linuxArtifact);
const render=spawnSync(process.execPath,[join(root,'scripts/render-windows-license.mjs')],{encoding:'utf8',shell:false});if(render.status!==0)throw Error(render.stderr);
await mkdir(stage,{recursive:true});if((await lstat(stage)).isSymbolicLink())throw Error('MIRA_WINDOWS_STAGE_UNSAFE');
const scratch = await mkdtemp(join(stage,'.deb-'));
let receipt;
try {
  const stagedDeb = join(scratch,metadata.linuxArtifact);
  await cp(deb,stagedDeb);
  receipt = await verifyLinuxPackage(stagedDeb,deb+'.receipt.json',metadata,source);
  await rename(stagedDeb,join(stage,metadata.linuxArtifact));
} finally {
  await rm(scratch,{recursive:true,force:true});
}
const names=['DesktopWslRuntime.psm1','DesktopRuntimePackage.ps1','DesktopRuntimeDependencies.ps1','ubuntu-dependencies.sh','DesktopRuntimeStorage.ps1','DesktopRuntimeMaintenance.ps1','DesktopRuntimeReports.ps1','Enable-DesktopRuntimePrerequisites.ps1','Install-DesktopRuntime.ps1','Launch-DesktopRuntime.ps1','Remove-DesktopRuntimeData.ps1','Repair-DesktopRuntime.ps1','SetupRecovery.ps1','DesktopSetupWindow.ps1','Prepare-DesktopRuntime.ps1','Setup-DesktopRuntime.ps1','runtime-config.json','Product.wxs','Mira.ico','MiraWizardBanner.bmp','MiraWizardDialog.bmp','build.ps1','verify-install.ps1','verify-wsl-module.ps1'];
for(const name of names)await cp(join(root,'packaging/windows',name),join(stage,name));
await cp(join(root,'src/shims/windows-window-owner.ps1'),join(stage,'windows-window-owner.ps1'));
names.push('windows-window-owner.ps1');
await cp(join(root,'packaging/offline/offline-apt.sh'),join(stage,'offline-apt.sh'));
for(const name of ['product.json','ui-text.json'])await cp(join(root,'config',name),join(stage,name));
await cp(join(root,'build/windows-License.rtf'),join(stage,'windows-License.rtf'));
await writeFile(join(stage,'build-metadata.json'),JSON.stringify({...metadata,installationChoices:JSON.parse(await readFile(join(root,'config/installation-choices.json'),'utf8'))},null,2)+'\n');
await writeFile(join(stage,'linux-package.json'),JSON.stringify(receipt,null,2)+'\n');
const browserBuild=spawnSync(process.execPath,[join(root,'scripts/build-search-browser-windows.mjs')],{encoding:'utf8',shell:false});if(browserBuild.status!==0)throw Error(browserBuild.stderr||'MIRA_BROWSER_SUPERVISOR_NOT_VERIFIED');
const browser=JSON.parse(await readFile(join(root,'config/distribution/windows-browser.json'),'utf8'));
await cp(join(root,'build/windows-launcher/HACCU.exe'),join(stage,'HACCU.exe'));
await cp(join(root,'build/windows-launcher/InstallFolder.dll'),join(stage,'InstallFolder.dll'));
names.push('HACCU.exe','InstallFolder.dll');
await cp(join(root,browser.stagingPath),join(stage,browser.filename));
await cp(join(root,'config/distribution/windows-browser.json'),join(stage,'windows-browser.json'));
await cp(join(root,'legal/upstream/MinGW-runtime-copyright'),join(stage,'MinGW-runtime-copyright'));
const notices = await stageWindowsNotices(root, stage);
const offlineInputs = [];
if (offline) {
  const fragment = 'OfflineFiles.wxs';
  const generate = spawnSync('python3', [join(root, 'packaging/offline/windows-msi-input.py'), resolve(process.argv[3]), join(stage, fragment), receipt.sha256], {stdio: 'inherit'});
  if (generate.status !== 0) throw Error('MIRA_OFFLINE_INPUT_NOT_VERIFIED');
  offlineInputs.push(fragment, 'offline-inventory.txt');
}
const inputs=[];for(const file of [browser.filename,'windows-browser.json','MinGW-runtime-copyright',...notices,...names,...offlineInputs,'offline-apt.sh','product.json','ui-text.json','windows-License.rtf',metadata.linuxArtifact,'build-metadata.json','linux-package.json'])inputs.push({file,bytes:(await lstat(join(stage,file))).size,sha256:await sha(join(stage,file))});
if (inputs.find(input=>input.file===metadata.linuxArtifact).sha256 !== receipt.sha256) throw Error('MIRA_PACKAGE_DIGEST_MISMATCH');
cleanSource(root, source);
await writeFile(join(stage,'payload-manifest.json'),JSON.stringify({version:1,inputs},null,2)+'\n');
console.log(JSON.stringify({stage,inputs:inputs.length,status:'PREPARED_NOT_WINDOWS_ACCEPTED',command:'powershell.exe -NoProfile -File build.ps1 -InputDir <staged-directory> -BuildRoot <owned-build-directory>'}));
