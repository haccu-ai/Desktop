// Browser attachment normalization is kept at the UI seam.  It prepares files
// for the stock chat input; extraction and model capability authority remain
// behind the existing gateway APIs.
export function createAttachments({ api, ui, getModalities, showAppMessage }) {
  const automaticMimeTypes = new Map(Object.entries({
    txt: "text/plain", text: "text/plain", md: "text/markdown", markdown: "text/markdown", csv: "text/csv", tsv: "text/tab-separated-values",
    json: "application/json", jsonl: "application/x-ndjson", xml: "application/xml", html: "text/html", htm: "text/html",
    yaml: "application/yaml", yml: "application/yaml", toml: "application/toml", ini: "text/plain", cfg: "text/plain",
    js: "text/javascript", mjs: "text/javascript", cjs: "text/javascript", ts: "text/typescript", tsx: "text/typescript",
    jsx: "text/javascript", py: "text/x-python", sh: "text/x-shellscript", ps1: "text/plain", css: "text/css", scss: "text/x-scss", sql: "application/sql",
    svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
    bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff", heic: "image/heic", heif: "image/heif",
    pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet", odp: "application/vnd.oasis.opendocument.presentation",
    mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", flac: "audio/flac", m4a: "audio/mp4",
    mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska"
  }));
  const extractableDocumentExtensions = new Set(["docx", "xlsx", "pptx", "pdf", "odt", "ods", "odp"]);
  const sourceFileExtensions = new Set([
    "txt", "text", "md", "markdown", "json", "jsonl", "csv", "tsv", "html", "htm", "xml", "yaml", "yml", "toml", "ini", "cfg",
    "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "sh", "ps1", "css", "scss", "sql", "svg", "mmd", "mermaid",
    "docx", "xlsx", "pptx", "pdf", "odt", "ods", "odp", "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"
  ]);
  const extensionOf = (name) => String(name || "").toLowerCase().match(/\.([^.]+)$/)?.[1] || "";
  const sourceFiletypeList = [...sourceFileExtensions].map((extension) => `.${extension}`).join(", ");
  async function detectedMimeType(file) {
    const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const ascii = String.fromCharCode(...bytes);
    if (ascii.startsWith("%PDF-")) return "application/pdf";
    if (bytes[0] === 0x89 && ascii.slice(1, 4) === "PNG") return "image/png";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (ascii.startsWith("GIF87a") || ascii.startsWith("GIF89a")) return "image/gif";
    if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP") return "image/webp";
    if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WAVE") return "audio/wav";
    if (ascii.startsWith("OggS")) return "audio/ogg";
    if (ascii.startsWith("fLaC")) return "audio/flac";
    if (ascii.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return "audio/mpeg";
    const providedType = String(file.type || "").toLowerCase();
    if (providedType === "audio/webm" || providedType === "audio/webm;codecs=opus") return providedType;
    if (ascii.slice(4, 8) === "ftyp") return extensionOf(file.name) === "m4a" ? "audio/mp4" : "video/mp4";
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return extensionOf(file.name) === "webm" ? "video/webm" : "video/x-matroska";
    if (ascii.startsWith("BM")) return "image/bmp";
    if (ascii.startsWith("II*") || ascii.startsWith("MM\u0000*")) return "image/tiff";
    return automaticMimeTypes.get(extensionOf(file.name)) || file.type || "application/octet-stream";
  }
  const isM4a = (file) => extensionOf(file.name) === "m4a";
  let conversion = Promise.resolve();
  async function prepareM4a(file, signal) {
    const page = globalThis.__miraPlanningPage;
    if (!getModalities().audio) throw new Error(file.name);
    const response = await fetch("/_runtime/attachments/m4a", {
      method: "POST", body: file, signal, redirect: "error", mode: "same-origin",
      headers: { "content-type": "application/octet-stream",
        "x-mira-incarnation": page.incarnationId, "x-mira-ui-revision": page.uiRevision }
    });
    if (!response.ok) throw new Error(file.name);
    const wav = await response.blob();
    if (wav.type !== "audio/wav" || await detectedMimeType(wav.slice(0, 16)) !== "audio/wav") throw new Error(file.name);
    return new File([wav], file.name.replace(/\.m4a$/i, ".wav"), {
      type: "audio/wav", lastModified: file.lastModified
    });
  }
  const needsExtraction = file => extractableDocumentExtensions.has(extensionOf(file.name)) &&
    !(extensionOf(file.name) === "pdf" && getModalities().vision);
  async function normalizedChatFile(file) {
    const extension = extensionOf(file.name);
    const extract = async (prefix) => {
      const extracted = await api(`/_runtime/attachments/extract?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: await file.arrayBuffer() });
      return new File([`${prefix}${file.name}\n\n${extracted.text}`], file.name, { type: "text/plain", lastModified: file.lastModified });
    };
    // A vision-capable target can use the vendor PDF reader, including its
    // image/text preference. Other documents keep the existing text fallback.
    if (needsExtraction(file)) return extract("File: ");
    const mime = await detectedMimeType(file);
    if (mime.startsWith("image/") && !getModalities().vision && new Set(["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"]).has(extension)) return extract("OCR from ");
    return mime === file.type ? file : new File([file], file.name, { type: mime, lastModified: file.lastModified });
  }
  function normalizeSelection(selection, chooser, signal) {
    if (!selection.some(isM4a)) return Promise.all(selection.map(normalizedChatFile));
    // One draft conversion at a time, including across overlapping selections.
    const result = conversion.then(async () => {
      const files = [];
      for (const file of selection) {
        signal.throwIfAborted();
        if (isM4a(file)) {
          try { files.push(await prepareM4a(file, signal)); }
          catch { throw new Error(file.name); }
        } else {
          // Stock paste and drop (including chat import) own all other files.
          files.push(chooser ? await normalizedChatFile(file) : file);
        }
      }
      return files;
    });
    conversion = result.then(() => {}, () => {});
    return result;
  }
  const preparations = new WeakMap();
  function prepareChatFileInput(input) {
    if (!input || input.dataset.localUiAutomaticType === "true") return;
    input.dataset.localUiAutomaticType = "true";
    const root = input.parentElement;
    const form = () => root?.querySelector("form.conversation-chat-form");
    let preparing = 0;
    let observer;
    const disabled = new Set();
    const syncDisabled = () => {
      for (const button of form()?.querySelectorAll('button[type="submit"]') || []) {
        if (!button.disabled) { disabled.add(button); button.disabled = true; }
      }
    };
    const blockWhilePreparing = (event) => {
      if (!preparing || !event.target.closest?.("form.conversation-chat-form") || (event.type === "keydown" && (event.key !== "Enter" || event.shiftKey || event.isComposing))) return;
      event.preventDefault(); event.stopImmediatePropagation();
    };
    root?.addEventListener("submit", blockWhilePreparing, true);
    root?.addEventListener("keydown", blockWhilePreparing, true);
    const prepare = async (event, selection) => {
      event.preventDefault(); event.stopImmediatePropagation();
      const route = location.href;
      const draft = form()?.querySelector("textarea");
      if (event.type === "drop" && selection.some(needsExtraction)) draft?.focus({preventScroll:true});
      const controller = new AbortController();
      const cancel = () => controller.abort();
      const current = () => !controller.signal.aborted && input.isConnected &&
        location.href === route && draft === form()?.querySelector("textarea");
      window.addEventListener("hashchange", cancel);
      window.addEventListener("pagehide", cancel);
      preparing += 1;
      if (preparing === 1 && root) {
        observer = new MutationObserver(syncDisabled);
        observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
      }
      syncDisabled();
      let released = false;
      const finishPreparation = () => {
        if (released) return;
        released = true;
        if (--preparing === 0) {
          observer?.disconnect();
          disabled.forEach((button) => { button.disabled = false; });
          disabled.clear();
        }
      };
      try {
        const documentDrop = event.type === "drop" && selection.some(needsExtraction);
        const files = await normalizeSelection(selection, event.type === "change" || documentDrop, controller.signal);
        if (!current()) return;
        const audio = selection.find(isM4a);
        if (audio && !getModalities().audio) throw new Error(audio.name);
        const transfer = new DataTransfer(); files.forEach((file) => transfer.items.add(file));
        finishPreparation();
        if (event.type === "drop" && !documentDrop) {
          input.closest(".chat-screen")?.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
          return;
        }
        // Prepared documents use the stock file input, like picker files.
        // Redispatching a .docx drop would try to extract the text a second time.
        if (event.type === "paste") {
          event.target.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }));
          return;
        }
        input.files = transfer.files;
        input.dataset.localUiRedispatching = "true";
        input.dispatchEvent(new Event("change", { bubbles: true }));
        delete input.dataset.localUiRedispatching;
        input.value = "";
      } catch (error) {
        if (!current()) return;
        cancel();
        await showAppMessage(ui("errors.readFile", { error: error.message }));
      } finally {
        window.removeEventListener("hashchange", cancel);
        window.removeEventListener("pagehide", cancel);
        finishPreparation();
      }
    };
    preparations.set(input, prepare);
    input.addEventListener("change", (event) => {
      if (input.dataset.localUiRedispatching === "true" || !input.files?.length) return;
      const selection = [...input.files];
      input.value = "";
      void prepare(event, selection);
    }, true);
  }
  function installDocumentInputInterception() {
    const prepareTransfer = (event) => {
      const files = [...((event.dataTransfer || event.clipboardData)?.files || [])];
      if (!files.some(isM4a) && !(event.type === "drop" && files.some(needsExtraction))) return;
      const screen = event.target.closest?.(".chat-screen");
      const input = screen?.querySelector('input[type="file"][data-local-ui-automatic-type="true"]');
      if (!preparations.has(input)) return;
      if (event.type === "paste" && !event.target.closest("form.conversation-chat-form")) return;
      // Let the vendor clear its drag overlay immediately, even on failure.
      if (event.type === "drop") screen.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true }));
      void preparations.get(input)(event, files);
    };
    document.addEventListener("drop", prepareTransfer, true);
    document.addEventListener("paste", prepareTransfer, true);
    document.addEventListener("click", (event) => {
      const item = event.target.closest?.('[role="menuitem"],button');
      if (!item || (!item.closest('[role="menu"]') && !item.closest('[data-slot="sheet-content"]')) || item.textContent.trim() !== "Add files") return;
      const input = [...document.querySelectorAll('input[type="file"]')].find((candidate) => !candidate.closest("dialog,#local-ui-project-dialog,#local-ui-knowledge-dialog"));
      if (!input) return;
      event.preventDefault(); event.stopImmediatePropagation(); prepareChatFileInput(input);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true })); input.click();
    }, true);
  }
  return Object.freeze({ extensionOf, sourceFileExtensions, sourceFiletypeList, prepareChatFileInput, installDocumentInputInterception });
}

export function mountAttachments({ api, ui, showAppMessage }) {
  globalThis.__miraMediaCapabilities.configure({ api });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) globalThis.__miraMediaCapabilities.invalidate();
  });
  const attachments = createAttachments({
    api, ui, showAppMessage,
    getModalities: () => globalThis.__miraMediaCapabilities?.current?.() || { vision: false, audio: false, video: false }
  });
  // Register before preload releases the stock Add files action.
  attachments.installDocumentInputInterception();
  return attachments;
}
