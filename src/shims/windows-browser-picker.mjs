// Private inherited Chromium pipes, not a listening debugger or an HTTP file API.
// Chromium retains FileList construction, change events and directory traversal.
import { setTimeout as delay } from 'node:timers/promises';
import { openBrowserPipe } from './browser-verification.mjs';

const matches = (url, origin) => {
  try { return new URL(url).origin === origin; } catch { return false; }
};

async function inputAt(page, { frameId, backendNodeId }, origin) {
  const { frameTree: { frame } } = await page('Page.getFrameTree');
  if (frame.id !== frameId || !matches(frame.url, origin)) return;
  const { node } = await page('DOM.describeNode', { backendNodeId });
  if (node.nodeName !== 'INPUT') return;
  const attrs = new Map();
  for (let i = 0; i < node.attributes.length; i += 2)
    attrs.set(node.attributes[i], node.attributes[i + 1]);
  if (attrs.get('type')?.toLowerCase() !== 'file' || attrs.has('disabled')) return;
  return { loader: frame.loaderId, multiple: attrs.has('multiple'), directory: attrs.has('webkitdirectory') };
}

export async function forwardChooser(page, event, origin, pickInput, signal) {
  const { backendNodeId } = event;
  if (!Number.isSafeInteger(backendNodeId)) return;
  const before = await inputAt(page, event, origin);
  if (!before || signal.aborted) return;
  let files;
  try {
    files = await pickInput({ multiple: !before.directory && before.multiple, directory: before.directory, signal });
  } catch (error) {
    if (signal.aborted) return;
    // A disconnected drive is not a broken browser bridge. Preserve the selection
    // and keep the native dialog available for another choice.
    if (error.code !== 'MIRA_INPUT_PICKER_UNMAPPED') throw error;
    console.error('MIRA_INPUT_PICKER_UNMAPPED');
    files = [];
  }
  if (signal.aborted) return;
  const after = await inputAt(page, event, origin);
  if (!after || after.loader !== before.loader || after.multiple !== before.multiple ||
      after.directory !== before.directory) return;
  if (files.length) {
    await page('DOM.setFileInputFiles', { backendNodeId, files });
  } else {
    // Preserve any previous selection. Setting an empty FileList would clear it.
    const { object } = await page('DOM.resolveNode', { backendNodeId });
    try {
      await page('Runtime.callFunctionOn', { objectId: object.objectId,
        functionDeclaration: 'function(){this.dispatchEvent(new Event("cancel",{bubbles:true}))}' });
    } finally { await page('Runtime.releaseObject', { objectId: object.objectId }); }
  }
}

export async function attachPicker(pipe, origin, signal) {
  while (!signal.aborted && pipe.alive()) {
    const { targetInfos } = await pipe.call('Target.getTargets');
    const target = targetInfos.find(t => t.type === 'page' && matches(t.url, origin));
    if (target) {
      const { sessionId } = await pipe.call('Target.attachToTarget', {targetId:target.targetId, flatten:true});
      const page = (method, params) => pipe.call(method, params, sessionId);
      await page('Page.enable');
      await page('Page.setInterceptFileChooserDialog', { enabled:true });
      return { page, sessionId };
    }
    await delay(100, undefined, {signal});
  }
}

export function connectPicker(child, url, pickInput) {
  const origin = new URL(url).origin;
  const controller = new AbortController();
  const { signal } = controller;
  let active, busy = false;
  const pipe = openBrowserPipe(child, event => {
    if (!active || busy || event.sessionId !== active.sessionId || event.method !== 'Page.fileChooserOpened') return;
    busy = true;
    forwardChooser(active.page, event.params, origin, pickInput, signal)
      .catch(() => {
        if (signal.aborted) return;
        console.error('MIRA_WINDOWS_PICKER_FAILED');
        // On failure let Chromium handle the next click instead of swallowing it.
        return active.page('Page.setInterceptFileChooserDialog', {enabled:false}).catch(() => {});
      }).finally(() => { busy = false; });
  });
  child.once('close', () => { controller.abort(); pipe.close(); });
  attachPicker(pipe, origin, AbortSignal.any([signal, AbortSignal.timeout(30000)])).then(value => { active = value; })
    .catch(() => { if (!signal.aborted) console.error('MIRA_WINDOWS_PICKER_UNAVAILABLE'); });
}
