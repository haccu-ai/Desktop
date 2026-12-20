import { presentBrowser } from './linux-browser-presentation.mjs';
// Fixed read/close adapter over Chromium's inherited native protocol pipes.
// No listening port, endpoint discovery, cookie API or CAPTCHA interaction.
const pause = () => new Promise(resolve => setTimeout(resolve, 300));
export function openBrowserPipe(child, onEvent) {
  const input = child.stdio[3], output = child.stdio[4], pending = new Map();
  let buffer = Buffer.alloc(0), next = 0;
  const alive = () => child.exitCode === null && child.signalCode === null;
  const rejectAll = () => { for (const entry of pending.values()) entry.reject(Error('MIRA_SEARCH_VERIFICATION_CLOSED')); pending.clear(); };
  const receive = chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length > 32 * 1048576) { rejectAll(); output.destroy(); return; }
    let end;
    while ((end = buffer.indexOf(0)) >= 0) {
      let value; try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, end))); }
      catch { rejectAll(); output.destroy(); return; }
      buffer = buffer.subarray(end + 1);
      if (value.method) { onEvent?.(value); continue; }
      const entry = pending.get(value.id); if (!entry) continue; pending.delete(value.id);
      if (value.error && !/Cannot find context|Execution context was destroyed|Inspected target navigated/i.test(value.error.message || '')) entry.reject(Error('MIRA_BROWSER_CONTROL_FAILED'));
      else entry.resolve(value.result);
    }
  };
  output.on('data', receive); output.on('end', rejectAll); output.on('error', rejectAll); input.on('error', rejectAll);
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('MIRA_BROWSER_CONTROL_TIMEOUT')); }, 3000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    input.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
  return {call, alive, close() {
    rejectAll(); output.removeListener('data',receive); input.end(); output.destroy();
  }};
}

export async function captureVerifiedPage({child,expression}) {
  const pipe = openBrowserPipe(child);
  const {call,alive} = pipe;
  try {
    let target; const deadline = Date.now() + 5000;
    while (alive() && Date.now() < deadline) {
      const targets = (await call('Target.getTargets'))?.targetInfos;
      if (!Array.isArray(targets) || targets.length > 256) throw Error('MIRA_BROWSER_CONTROL_INVALID');
      target = targets.find(row => row.type === 'page')?.targetId;
      if (target) break; await pause();
    }
    if (!target) throw Error('MIRA_SEARCH_VERIFICATION_CLOSED');
    const sessionId = (await call('Target.attachToTarget', { targetId: target, flatten: true }))?.sessionId;
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256) throw Error('MIRA_BROWSER_CONTROL_INVALID');
    await presentBrowser(child);
    while (alive()) {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
      const html = result?.result?.value;
      if (typeof html === 'string') {
        if (Buffer.byteLength(html) > 5 * 1048576) throw Error('MIRA_WEB_SEARCH_RESPONSE_TOO_LARGE');
        await call('Browser.close').catch(error => { if (error.message !== 'MIRA_SEARCH_VERIFICATION_CLOSED') throw error; });
        return html;
      }
      await pause();
    }
    throw Error('MIRA_SEARCH_VERIFICATION_CLOSED');
  } finally {
    pipe.close();
  }
}
