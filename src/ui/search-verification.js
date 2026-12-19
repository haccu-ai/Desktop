export function installSearchVerification({ api, ui, showAppMessage }) {
  const prompted = new Set();
  let prompting = false, queuedVerification = null;
  const presentVerification = async () => {
    if (prompting) return;
    prompting = true;
    try {
      while (queuedVerification) {
        const { verificationId: id, turnToken, signal } = queuedVerification;
        queuedVerification = null;
        const key = id + ":" + turnToken;
        if (prompted.has(key) || signal?.aborted) continue;
        prompted.add(key); if (prompted.size > 64) prompted.delete(prompted.values().next().value);
        try {
          const accepted = await showAppMessage(ui("shell.searchVerificationMessage"), { confirmLabel: ui("shell.verifyGoogle"), variant: "search-verification", signal });
          if (signal?.aborted) continue;
          const page = globalThis.__miraPlanningPage;
          await api("/_runtime/search-browser", { method: "POST", headers: { "x-ui-action": accepted ? "open-search-browser" : "cancel-search-verification", "x-mira-incarnation": page.incarnationId, "x-mira-ui-revision": page.uiRevision, "x-mira-search-verification": id } });
        } catch (error) { if (!signal?.aborted) await showAppMessage(error.message); }
      }
    } finally { prompting = false; }
  };
  window.addEventListener("mira-search-verification-required", (event) => {
    const { verificationId, turnToken, signal } = event.detail || {};
    if (typeof verificationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(verificationId) || typeof turnToken !== "string" || !turnToken || turnToken.length > 512) return;
    queuedVerification = { verificationId, turnToken, signal };
    void presentVerification();
  });
}
