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
  async function setup(request) {
    const {force,signal}=request;
    let started=force;
    if (force) await control("google-signin",signal);
    for (;;) {
      signal?.throwIfAborted();
      const state=await control("google-setup-state",signal);
      signal?.throwIfAborted();
      // File or Settings can be clicked while the first status read is in flight.
      // Honor that click before releasing the search, without opening twice.
      if (!started && request.force && !state.waiting) {
        await control("google-signin",signal);
        started=true;
        continue;
      }
      if (state.waiting) {
        started=true;
        await new Promise(resolve=>setTimeout(resolve,500));
        continue;
      }
      if (state.configured) return true;
      if (force) return false; // Closing a standalone sign-in cancels it.
      const explanation=ui("shell.googleSetup",{file:ui("common.file"),signIn:ui("shell.googleSignin")});
      const signin=await showAppMessage(explanation.split("\n\n"),{confirmLabel:ui("shell.googleLogin"),cancelLabel:ui("shell.searchSignedOut"),variant:"setup",distinguishDismiss:true,signal});
      signal?.throwIfAborted();
      if (signin === undefined) throw new DOMException("Search cancelled","AbortError");
      if (signin === false) {
        // The dialog has closed; a new File click can arrive during the write.
        request.force=false;
        await control("google-skip-setup",signal);
        signal?.throwIfAborted();
        if (!request.force) return true;
      }
      started=true;
      await control("google-signin",signal);
    }
  }
  async function start(force,signal) {
    for (;;) {
      signal?.throwIfAborted();
      if (!pending) {
        pending={signal,force};
        pending.task=setup(pending).finally(()=>{pending=undefined;});
      } else if (force) pending.force=true;
      const owner=pending;
      try {
        const ready=await owner.task;
        signal?.throwIfAborted();
        if (force || ready) return;
        // A search joined a standalone sign-in that was closed early.
      } catch (error) {
        // Stopping the first chat must not cancel another chat waiting on it.
        if (!owner.signal?.aborted || owner.signal === signal) throw error;
      }
    }
  }
  globalThis.__miraPrepareGoogleSearch=signal=>start(false,signal);
  return ()=>start(true);
}
