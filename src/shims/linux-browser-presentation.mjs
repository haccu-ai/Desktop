import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const browserPresentation = fileURLToPath(new URL('./linux-browser-presentation.py', import.meta.url));
const run = promisify(execFile);

export function presentBrowser(child) {
  return run('/usr/bin/python3', [browserPresentation, 'present', String(child.pid)], {timeout:8000});
}
