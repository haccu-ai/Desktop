// Only the fragment on the dedicated loopback landing page carries a job.
if (window.top === window && /^#[0-9a-f]{64}$/.test(location.hash)) {
  (globalThis.browser ?? chrome).runtime.sendMessage({ action: 'search' }).catch(() => {});
}
