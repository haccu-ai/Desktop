// MIRA remembers the user's setup choice in the search profile's storage.
// Only Google knows whether the account session is still signed in.
export function installGoogleSearchSetup({api,ui,showAppMessage}) {
  let pending;
  async function control(action,signal) {
    const page=globalThis.__miraPlanningPage;
    return api("/_runtime/search-browser",{method:"POST",signal,headers:{
      "x-ui-action":action,"x-mira-incarnation":page.incarnationId,"x-mira-ui-revision":page.uiRevision
    }});
  }
  async function waitForWindow(signal) {
    for (;;) {
      signal?.throwIfAborted();
      const state=await control("google-setup-state",signal);
      if (!state.waiting) return;
      await new Promise(resolve=>setTimeout(resolve,500));
    }
  }
  async function setup(force,signal) {
    if (!force) {
      const state=await control("google-setup-state",signal);
      if (state.waiting) return waitForWindow(signal);
      if (state.configured) return;
      const signin=await showAppMessage(ui("shell.googleSetup"),{confirmLabel:ui("shell.googleLogin"),cancelLabel:ui("shell.searchSignedOut"),variant:"confirm",signal});
      signal?.throwIfAborted();
      if (!signin) { await control("google-skip-setup",signal); return; }
    }
    await control("google-signin",signal);
    await waitForWindow(signal);
  }
  function start(force,signal) {
    pending ??= setup(force,signal).finally(()=>{pending=undefined;});
    return pending;
  }
  globalThis.__miraPrepareGoogleSearch=signal=>start(false,signal);
  return ()=>start(true);
}
