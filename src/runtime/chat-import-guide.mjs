// The chat import's guide links (D18, D19, O18): the only addresses the import
// opens, each only on the owner's click. Every link opens in the default browser
// except the project map's Install, which opens in a browser Claude's
// extension runs in (D19): an existing extension first, otherwise the
// isolated bundled browser before system browsers. A manifest's download links are opened only
// once a job has recognised that manifest. MIRA never drives, clicks in or
// reads a browser.

export const GUIDE_ADDRESSES = Object.freeze({
  "chatgpt-settings": "https://chatgpt.com/settings/data-controls",
  chatgpt: "https://chatgpt.com/",
  "claude-export": "https://claude.ai/new#settings/data-privacy-controls",
  extension: "https://chromewebstore.google.com/detail/claude/fcoeoabgfenejglbffodgkkbkcdhcgfn",
  "chrome-download": "https://www.google.com/chrome/",
});
const CLAUDE_LINK = /^https:\/\/claude\.ai\/export\/[A-Za-z0-9_-]+\/download\/[A-Za-z0-9._~-]+$/u;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };

// `openUrl(url, signal)` opens in the default browser through the composition's guide action.
export function createImportGuide({ openUrl, importDesktop }) {
  if (typeof openUrl !== "function" || !importDesktop) fail("MIRA_IMPORT_GUIDE_INVALID");
  const links = new Set();
  // Only use browser and extension installation metadata. Never infer sign-in.
  async function setup({signal} = {}) {
    const {browsers,extensionBrowser} = importDesktop.findClaudeSetup
      ? await importDesktop.findClaudeSetup({signal})
      : {browsers:await importDesktop.findBrowsers({signal})};
    const found = ["bundled","chrome","edge","chromium"].filter(name => browsers.includes(name));
    const installed = found.includes(extensionBrowser);
    const browser = installed ? extensionBrowser : found[0];
    return {browser, mapFirstStep: browser ? null : "chrome-download", extensionInstalled:installed};
  }
  return Object.freeze({
    // An address the guide action may open: a fixed one, or a recognised manifest's link.
    allowed: (url) => Object.values(GUIDE_ADDRESSES).includes(url) || links.has(url),
    // The map panel's first step: Chrome's download page when no browser that runs the extension is found.
    async mapFirstStep(options) { return (await setup(options)).mapFirstStep; },
    async mapSetup(options) {
      const {browser, mapFirstStep, extensionInstalled} = await setup(options);
      return {mapFirstStep, extensionInstalled, ...(browser === "bundled" ? {bundled:true} : {})};
    },
    async openImportGuide(target, { link, signal, origin } = {}) {
      if (target==="openwebui-site" || target==="openwebui-folders") {
        if(typeof origin!=="string"||!/^https?:\/\/[^\s\\/?#@]+\/?$/iu.test(origin)) fail("MIRA_CHAT_IMPORT_INPUT");
        let base;
        try {base=new URL(origin).origin;} catch {fail("MIRA_CHAT_IMPORT_INPUT");}
        const url=base+(target==="openwebui-site"?"/":"/api/v1/folders/");
        if(links.has(url)) fail("MIRA_CHAT_IMPORT_INPUT");
        links.add(url);
        try {await openUrl(url,signal);return {opened:true};} finally {links.delete(url);}
      }
      // chat-import passes only a link from a manifest its job has recognised (claude-export.mjs › linkOf).
      if (target === "claude-link") {
        if (typeof link !== "string" || !CLAUDE_LINK.test(link) || links.has(link)) fail("MIRA_CHAT_IMPORT_INPUT");
        links.add(link);
        try { await openUrl(link, signal); return { opened: true }; }
        finally { links.delete(link); }
      }
      if (target === "claude-browser") return importDesktop.resumeClaude({signal});
      const url = Object.hasOwn(GUIDE_ADDRESSES,target) && GUIDE_ADDRESSES[target];
      if (!url) fail("MIRA_CHAT_IMPORT_INPUT");
      if (target !== "extension") { await openUrl(url, signal); return { opened: true }; }
      const {browser} = await setup({signal});
      if (!browser) return { opened: false, firstStep: "chrome-download" };
      await importDesktop.openInBrowser({ browser, url, signal });
      return { opened: true };
    },
  });
}
