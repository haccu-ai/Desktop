// Maintainer step only. Use the verified release tree, never the default browser.
import {chromium} from 'playwright';
import {writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {sha256} from '../../scripts/linux-package-receipt.mjs';

const executablePath = resolve(process.argv[2]);
if (await sha256(executablePath) !== '7d38686caf1136e00dbe49a8f2d0a53f5ffb21dbf0d67e194118e664c6208c7a' ||
    await sha256(join(dirname(executablePath), 'resources.pak')) !== '55ed7a304f09e52cc97a1370f39056c25d70ec965720f525ea57756ee140dda5') {
  throw Error('MIRA_BROWSER_INPUT_MISMATCH');
}
const browser = await chromium.launch({executablePath, chromiumSandbox:true});
try {
  const page = await browser.newPage();
  await page.goto('chrome://credits/');
  const source = await page.locator('.open-sourced').evaluate(el =>
    el.textContent.trim().replace(/\s+/g, ' ') + ' ' + el.querySelector('a').href);
  const rows = await page.locator('.product').evaluateAll(items => items.map(el => [
    el.querySelector('.title')?.textContent,
    el.querySelector('a')?.href,
    el.querySelector('pre')?.textContent
  ]));
  if (browser.version() !== '159.0.8154.107' || rows.length !== 479 ||
      rows.length !== await page.locator('pre').count() || !rows.every(([name,,body]) => name && body?.trim())) {
    throw Error('MIRA_BROWSER_CREDITS_INCOMPLETE');
  }
  const text = 'Chromium ' + browser.version() + ' · chrome://credits/\n' + source + '\n\n' +
    rows.map(row => row.join('\n')).join('\n\n');
  await writeFile(process.argv[3], text, {flag:'wx'});
} finally {
  await browser.close();
}
