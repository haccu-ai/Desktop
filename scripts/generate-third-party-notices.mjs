#!/usr/bin/env node
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { loadLegalInputs } from './legal-inputs.mjs';
import { renderNotices } from './legal-components.mjs';
export async function generateNotices(projectRoot, { check = false } = {}) {
  const { catalogue, hashes, productName } = await loadLegalInputs(projectRoot);
  const result = renderNotices(catalogue, hashes, productName);
  if (result.notices.length > 33554432 || result.inventory.length > 33554432) throw new Error('MIRA_LEGAL_OUTPUT_TOO_LARGE');
  const directory = join(projectRoot, 'legal');
  const outputs = [['THIRD-PARTY-NOTICES.txt', result.notices], ['third-party-inventory.json', result.inventory]];
  if (check) {
    for (const [name, bytes] of outputs) {
      if (!bytes.equals(await readFile(join(directory, name)))) throw new Error('MIRA_LEGAL_OUTPUT_STALE');
    }
    return result.summary;
  }
  await mkdir(directory, { recursive: true });
  const token = randomUUID(), staged = outputs.map(([name]) => join(directory, `.${name}.${token}.tmp`));
  let replaced = false;
  try {
    for (let i = 0; i < outputs.length; i++) await writeFile(staged[i], outputs[i][1], { flag: 'wx', mode: 0o644 });
    for (let i = 0; i < outputs.length; i++) {
      await rename(staged[i], join(directory, outputs[i][0])); replaced = true;
    }
  } catch (cause) {
    throw Object.assign(new Error(replaced ? 'MIRA_LEGAL_PAIR_COMMIT_UNCERTAIN' : 'MIRA_LEGAL_WRITE_FAILED', { cause }),
      { code: replaced ? 'MIRA_LEGAL_PAIR_COMMIT_UNCERTAIN' : 'MIRA_LEGAL_WRITE_FAILED' });
  } finally {
    await Promise.allSettled(staged.map(path => rm(path, { force: true })));
  }
  return result.summary;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || args.length && args[0] !== '--check') throw new Error('MIRA_LEGAL_ARGUMENT_INVALID');
    const root = dirname(dirname(fileURLToPath(import.meta.url)));
    console.log(JSON.stringify(await generateNotices(root, { check: args[0] === '--check' })));
  } catch (error) { console.error(error.code || error.message); process.exitCode = 1; }
}
