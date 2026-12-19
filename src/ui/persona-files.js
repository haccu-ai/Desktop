import { buildStatus } from "./control-status.js";
import { buildNotice } from "./control-notice.js";
import { modelChoices } from "./conference-models.js";

// Import takes a MIRA backup, showing only its personas, and still reads a personas file;
// Export opens the backup dialog for personas (O29).
export function wirePersonaFiles(page, { api, ui, state, refresh, showAppMessage, openPageExport, openPageImport }) {
  const controls = page.querySelector(".local-ui-projects-overview-controls");
  const picker = document.createElement("input");
  picker.type = "file";
  picker.accept = ".json,application/json,.tar.gz,.tgz,application/gzip";
  picker.hidden = true;
  controls.append(picker);
  const notice = buildStatus({className:"mira-status--notice"});
  controls.closest("header").after(notice);
  let clearNotice, fromPrompt = false;
  const CONFIRM_KEY = "miraPersonaImportConfirmed";
  function confirmImport() {
    const confirmation = buildNotice({position:"top"});
    confirmation.classList.add("mira-notice--confirmation");
    confirmation.textContent = ui("persona.importSuccess");
    document.body.append(confirmation);
    setTimeout(() => confirmation.remove(), 2200);
  }
  try { if (sessionStorage.getItem(CONFIRM_KEY)) { sessionStorage.removeItem(CONFIRM_KEY); confirmImport(); } } catch { /* confirmation is a convenience only */ }
  picker.addEventListener("change", async () => {
    const file = picker.files[0];
    const prompted = fromPrompt; fromPrompt = false;
    picker.value = "";
    if (!file) return;

    try {
      if (await openPageImport("personas", file, controls.querySelector(".local-ui-projects-new"), prompted ? {reloadKey:CONFIRM_KEY} : undefined)) return;
      if (file.size > 32 * 1024 * 1024) throw new Error(ui("persona.tooLarge"));
      let bundle;
      try { bundle = JSON.parse(await file.text()); } catch { throw new Error(ui("persona.badFile")); }
      if (bundle?.format !== "mira-personas" || ![1, 2].includes(bundle.version) || !Array.isArray(bundle.personas))
        throw new Error(ui("persona.badFile"));
      const result = await api("/_runtime/personas/import", {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(bundle)});
      state.setList(result.personas);
      refresh();
      const added = new Set(result.added);
      if (prompted) {
        if (added.size) confirmImport();
        if (result.skipped.length) await showAppMessage(ui("persona.skippedNames", {names:result.skipped.join(", ")}));
        return;
      }
      const catalogue = await api("/_runtime/models").catch(() => null);
      const targets = new Set((catalogue?.modelTargets?.items ?? modelChoices()).map(choice => choice.identity));
      const missing = result.personas.filter(row => added.has(row.id) && row.modelBinding && !targets.has(row.modelBinding));
      const lines = [ui(added.size === 1 ? "persona.importedOne" : "persona.importedCount", {count:added.size})];
      if (result.skipped.length) lines.push(ui("persona.skippedNames", {names:result.skipped.join(", ")}));
      if (missing.length) lines.push(ui("persona.missingModels", {names:missing.map(row => row.title).join(", ")}));
      clearTimeout(clearNotice);
      notice.dataset.extended = String(lines.length > 1);
      notice.textContent = lines.join("\n");
      for (const animation of notice.getAnimations()) { animation.cancel(); animation.play(); }
      clearNotice = setTimeout(() => { notice.textContent = ""; }, lines.length > 1 ? 10000 : 4000);
    } catch (error) { await showAppMessage(error.message); }

  });
  return {
    importAction: { label:ui("persona.importFile"), run:() => { fromPrompt = false; picker.click(); } },
    importFromPrompt: () => { fromPrompt = true; picker.click(); },
    exportAction: { label:ui("persona.exportFile"), run:() => openPageExport("personas", controls.querySelector(".local-ui-projects-new")) }
  };
}
