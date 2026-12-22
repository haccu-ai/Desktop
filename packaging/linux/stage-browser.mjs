import { readFile, writeFile, cp, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { renderPackageRoot, sha256 } from '../../scripts/linux-package-receipt.mjs';

// Linux amd64 browser for desktop and WSL search. The pin covers all resources and notices.
const archive = 'chromium-159.0.8154.107-linux-x64.tar.gz';
const digest = '01368634999a18983216f5e557133bed5da2cc30aa4a52feb160282ad16effeb';
const dependencies = [
  'python3 (>= 3.3)', 'perl', 'libgbm1', 'libgl1', 'libglx-mesa0', 'libgtk-3-0',
  'fonts-noto-core', 'libnss3', 'libsecret-1-0', 'libxss1', 'shared-mime-info', 'libxshmfence1',
  'libasound2t64', 'libcups2t64', 'libxcomposite1', 'libxdamage1', 'libxrandr2', 'libxkbcommon0'
];

export async function stageBrowser(root, stage, app, run, { desktop = true } = {}) {
  const scratch = await mkdtemp(join(root, 'build/browser-'));
  try {
    const input = join(root, 'build/browser-input', archive);
    const copy = join(scratch, archive);
    if (!(await lstat(input)).isFile()) throw Error('MIRA_BROWSER_INPUT_MISMATCH');
    await cp(input, copy);
    if (!(await lstat(copy)).isFile() || await sha256(copy) !== digest) throw Error('MIRA_BROWSER_INPUT_MISMATCH');
    // Extract only the verified copy. No registration, maintainer scripts or host browser.
    if (process.env.TAR_OPTIONS || process.env.GZIP) throw Error('MIRA_BROWSER_EXTRACTION_OPTIONS');
    run('tar', ['--extract', '--gzip', '--no-same-owner', '--same-permissions', '--file', copy, '--directory', scratch]);
    for (const [path, expected] of [
      ['browser/chromium', '7d38686caf1136e00dbe49a8f2d0a53f5ffb21dbf0d67e194118e664c6208c7a'],
      ['licenses/chromium/LICENSE', '368cca1106be99d39ecd32a38d8305585d802a475effb66380b91ffc9bcf709b'],
      ['licenses/chromium/CREDITS.txt', '0a8f8a1b311f8be1219014610a2e139f09aa91cca01bd1a4a102cd4117121130']
    ]) {
      if (await sha256(join(scratch, path)) !== expected) throw Error('MIRA_BROWSER_CONTENT_MISMATCH');
    }
    for (const path of ['browser', 'licenses/chromium']) {
      const dest = join(app, path);
      await cp(join(scratch, path), dest, {recursive:true, force:false, errorOnExist:true});
    }
    await cp(join(root, 'packaging/linux/CHROMIUM.md'), join(app, 'licenses/chromium/CHROMIUM.md'));
    // Chromium's Linux link and header inputs include components not named
    // by the upstream credits generator. Stage only these audited files.
    for (const name of [
      'PipeWire-LICENSE.txt', 'S2-LICENSE.txt', 'S2-NOTICE.txt',
      'Vulkan-Utility-Libraries-LICENSE.md', 'libdrm-MIT.txt'
    ]) {
      await cp(join(root, 'packaging/linux/chromium-notices', name),
        join(app, 'licenses/chromium/supplemental', name));
    }
    if (desktop) {
      await mkdir(join(stage, 'etc/apparmor.d'), {recursive:true});
      const profile = await readFile(join(root, 'packaging/linux/haccu-chromium'), 'utf8');
      await writeFile(join(stage, 'etc/apparmor.d/haccu-chromium'), renderPackageRoot(profile), {mode:0o644});
    }
    return dependencies.join(', ');
  } finally {
    await rm(scratch, {recursive:true, force:true});
  }
}
