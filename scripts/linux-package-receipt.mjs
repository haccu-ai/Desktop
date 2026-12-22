// Private build receipt. Git identifies the source; dpkg owns extraction.
// Hash the copy that will actually enter WiX, not a sibling staging tree.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyInstalledTree } from './verify-installed-tree.mjs';

// One Linux payload location for native DEBs and Windows' embedded DEB.
// Only a single safe /opt component can enter shell, tar and AppArmor templates.
export const { packageRoot } = JSON.parse(readFileSync(new URL('../packaging/windows/runtime-config.json', import.meta.url), 'utf8'));
export function renderPackageRoot(text, path = packageRoot) {
  if (typeof path !== 'string' || !/^\/opt\/[a-z0-9][a-z0-9_-]*$/.test(path)) throw Error('MIRA_PACKAGE_ROOT_INVALID');
  return text.replaceAll('@PACKAGE_ROOT@',path);
}
renderPackageRoot(''); // Validate before joining even a non-template staging path.

export function cleanSource(root, expected) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const source = git('rev-parse', 'HEAD');
  if ((expected && source !== expected) ||
      git('status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none')) {
    throw Error('MIRA_PACKAGE_SOURCE_CHANGED');
  }
  return source;
}

export async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function packageReceipt(path, app, metadata, source, candidate) {
  const file = await lstat(path);
  if (!file.isFile()) throw Error('MIRA_PACKAGE_INPUT_INVALID');
  return {
    schemaVersion: 1, file: metadata.linuxArtifact, source, version: metadata.packageVersion,
    candidate, bytes: file.size, sha256: await sha256(path),
    inventorySha256: await sha256(join(app, 'release-files.json')),
  };
}

export async function verifyLinuxPackage(path, receiptPath, metadata, source) {
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  if (receipt.schemaVersion !== 1 || receipt.candidate !== false || receipt.source !== source ||
      receipt.version !== metadata.packageVersion || receipt.file !== metadata.linuxArtifact) {
    throw Error('MIRA_PACKAGE_RECEIPT_MISMATCH');
  }
  const file = await lstat(path);
  if (!file.isFile() || file.size !== receipt.bytes || await sha256(path) !== receipt.sha256) {
    throw Error('MIRA_PACKAGE_DIGEST_MISMATCH');
  }
  // The native desktop DEB shares the filename and release identity, but
  // only the internal package can be installed by the WSL wrapper.
  for (const [field, value] of [['Package', metadata.packageId], ['Version', metadata.debVersion], ['Architecture', 'amd64']]) {
    if (execFileSync('dpkg-deb', ['--field', path, field], { encoding: 'utf8' }).trim() !== value) {
      throw Error('MIRA_PACKAGE_ROLE_MISMATCH');
    }
  }
  const directory = await mkdtemp(join(tmpdir(), 'mira-deb-'));
  try {
    execFileSync('dpkg-deb', ['--extract', path, directory]);
    const app = join(directory, packageRoot);
    if (await sha256(join(app, 'release-files.json')) !== receipt.inventorySha256) {
      throw Error('MIRA_PACKAGE_INVENTORY_MISMATCH');
    }
    const installed = await verifyInstalledTree(app);
    if (installed.source !== source || installed.version !== metadata.packageVersion || installed.candidate) {
      throw Error('MIRA_PACKAGE_RELEASE_MISMATCH');
    }
    return receipt;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
