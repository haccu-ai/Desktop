// Shared Linux + Windows/WSL package gate. Hiding GPUs does not remove the driver.
// Start the verified staged app with only the OS ABI closure, no host library
// directories, display, network, devices, user profile or optional drivers.
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { join } from 'node:path';
import { packageRoot } from './linux-package-receipt.mjs';

export function verifyDriverlessLaunch(app, llama) {
  const payload = join('vendor-cache', llama.component, llama.artifactId, 'payload');
  const bin = join(app, payload, 'bin');
  const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
  const libs = new Set();
  // Document discovery loads the packaged native canvas module before UI readiness.
  const native = globSync('vendor-cache/documents-*/**/*-gnu.node', { cwd: app });
  for (const file of [...native.map(path => join(app, path)), '/usr/bin/env', join(app, 'node/bin/node'), join(app, 'build/phase2-supervisor/bin/mira-process-supervisor'),
    ...['llama-server', 'llama-fit-params', 'mira-cycle-a-facts', 'libggml-cpu-x64.so'].map(name => join(bin, name))]) {
    const deps = execFileSync('/usr/bin/ldd', [file], { cwd: bin, env, encoding: 'utf8' });
    if (/not found|libcuda\.so|libggml-(?:cuda|vulkan)|libvulkan|libnvidia/.test(deps)) throw Error('MIRA_DRIVERLESS_DEPENDENCY_INVALID');
    for (const [, path] of deps.matchAll(/^\s*(?:\S+ => )?(\/(?:usr\/)?lib(?:64)?\/\S+)\s+\(/gm)) libs.add(path);
  }
  execFileSync('/usr/bin/bwrap', [
    '--unshare-all', '--die-with-parent', '--new-session', '--clearenv', '--dev', '/dev', '--proc', '/proc',
    '--ro-bind', '/usr/bin/env', '/usr/bin/env', '--tmpfs', '/tmp', '--dir', '/home/test', '--setenv', 'HOME', '/home/test', '--setenv', 'PATH', env.PATH,
    '--setenv', 'LOCAL_LLM_DATA_DIR', '/home/test/data',
    ...Array.from(libs).flatMap(path => ['--ro-bind', path, path]),
    '--ro-bind', app, packageRoot, '--chdir', packageRoot,
    join(packageRoot, 'node/bin/node'), '--input-type=module', '-e', `
      import { spawn } from 'node:child_process';
      import { createInterface } from 'node:readline';
      import { existsSync } from 'node:fs';
      const bin = ${JSON.stringify(join(packageRoot, payload, 'bin'))};
      if (!['cuda','vulkan'].every(name => existsSync(bin + '/libggml-' + name + '.so'))) throw Error('MIRA_ACCELERATOR_MODULE_MISSING');
      const app = spawn(process.execPath, ['src/launcher.mjs', '--no-browser'], {stdio:['ignore','pipe','inherit']});
      let ready = false;
      app.on('exit', code => { if (!ready || code !== 0) process.exitCode = 1; });
      for await (const line of createInterface({input:app.stdout})) {
        if (!line.startsWith('{')) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.event !== 'MIRA_READY') continue;
        const response = await fetch(event.uiUrl);
        if (!response.ok || !response.headers.get('content-type')?.includes('text/html') || !(await response.text()).toLowerCase().includes('<html')) throw Error('MIRA_DRIVERLESS_UI_UNAVAILABLE');
        ready = true;
        app.kill('SIGTERM');
      }
    `
  ], { cwd: bin, env, timeout: 120000, killSignal: 'SIGKILL', stdio: ['ignore','inherit','inherit'] });
}
