import { buildStatus } from "./control-status.js";
import { buildDisclosureSummary } from "./control-dropdown.js";
// Read only the vendor's conversation headers. File operations never open the message store.
function threadTitles() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("LlamaUi");
    const failed = () => reject(new Error("Could not read All Threads. Please reopen the app and try again."));
    request.onerror = failed;
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("conversations")) { db.close(); failed(); return; }
      const tx = db.transaction("conversations");
      const rows = tx.objectStore("conversations").getAll();
      tx.oncomplete = () => {
        db.close();
        resolve(new Map(rows.result.map(r => [String(r.id || r.uuid || r.conversationId), r.name || r.title])));
      };
      tx.onabort = () => { db.close(); failed(); };
    };
  });
}

// An overview page's hidden file chooser, placed after `anchor` (O29); `onFile` gets the chosen file.
export function pageFilePicker(anchor, accept, onFile) {
  const picker = document.createElement("input");
  picker.type = "file"; picker.accept = accept; picker.hidden = true;
  anchor.after(picker);
  picker.addEventListener("change", () => { const file = picker.files[0]; picker.value = ""; if (file) void onFile(file); });
  return picker;
}

// The page's Import takes a MIRA backup, showing only the page's kind, and still reads a setup file;
// its Export opens the backup dialog for the page's kind (O29).
export function areaFileActions(page, kind, {api, ui, refresh, openPageExport, openPageImport, showAppMessage}) {
  const picker = document.createElement("input");
  picker.type = "file"; picker.accept = ".json,application/json,.tar.gz,.tgz,application/gzip"; picker.hidden = true;
  const notice = buildStatus({tag:"div", collapse:true});
  page.querySelector("header").after(picker, notice);
  picker.addEventListener("change", async () => {
    const selected = picker.files[0]; picker.value = "";
    if (!selected) return;
    try {
      if (await openPageImport(kind === "libraries" ? "sources" : kind, selected, page.querySelector(".local-ui-projects-new"))) return;
      if (selected.size > 32 * 1024 * 1024) throw new Error("This setup file is too large.");
      let file;
      try { file = JSON.parse(await selected.text()); } catch { throw new Error("Choose a HACCU Desktop setup JSON file."); }
      const threads = kind === "projects" ? await threadTitles() : new Map();
      const availableThreads = Array.isArray(file?.links) ? file.links.filter(link => link?.kind === "threads" && threads.has(link.id)).map(link => link.id) : [];
      const result = await api("/_runtime/"+kind+"/import", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({file,availableThreads})});
      await refresh();
      notice.textContent = "Setup imported. " + result.connected + " of " + file.links.length + " links connected.";
      if (result.missing.length) {
        const details = document.createElement("details");
        details.append(buildDisclosureSummary("Details"));
        for (const name of result.missing) { const line = document.createElement("p"); line.textContent = "Unavailable: " + name; details.append(line); }
        notice.append(details);
      }
    } catch (error) { await showAppMessage(error.message); }
  });
  return [
    {label:ui("persona.importFile"),run:() => picker.click()},
    {label:ui("persona.exportFile"),run:() => openPageExport(kind === "libraries" ? "sources" : kind, page.querySelector(".local-ui-projects-new"))}
  ];
}
