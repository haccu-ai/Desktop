import { pageFilePicker } from "./area-files.js";
import { openEmptyThread } from "./vendor-dom.js";
import { buildHistoryArrow, buildButton, buildListRow, buildMenuButton, dropdownItem } from "./style-central.js";
export function createThreadOverview({ allRecords, threadRecordDate, openConversationId, requestThreadDeletion, beginStoredRename, openSettings, threadsOverviewPage, ui, formatProjectDate, configureMenuSurface, positionRowMenu, closeCollectionCardMenus, enrolRightPane, readThreadSnapshot, showManagementPage, wireAreaActions, openPageExport, openPageImport, showAppMessage }) {
  const list = threadsOverviewPage.querySelector(".local-ui-project-card-grid");
  list.className = "mira-list mira-list--offset local-ui-pane-list";
  const pageSize = 20;
  let index = 0, recent = false;
  const pager = document.createElement("div");
  pager.className = "mira-dialog-actions mira-dialog-actions--center";
  const previous = buildHistoryArrow("back",ui("shell.back"));
  const next = buildHistoryArrow("forward",ui("shell.forward"));
  previous.classList.add("local-ui-thread-previous");
  next.classList.add("local-ui-thread-next");
  const count = document.createElement("span");
  count.setAttribute("aria-live","polite");
  pager.append(previous,count,next);
  list.after(pager);
  const renderThreadsOverview = (snapshot) => {
    const search = threadsOverviewPage.querySelector('.local-ui-project-search input').value.trim().toLocaleLowerCase();
    const sort = threadsOverviewPage.querySelector("select").value;
    const sortDate = record => sort === "newest" ? (record.createdAt || record.created_at || record.timestamp || threadRecordDate(record)) : threadRecordDate(record);
    const library = allRecords(snapshot).filter(record => record.hasConversation);
    const records = (recent ? library.slice(0,10) : library).filter(record => !search || record.name.toLocaleLowerCase().includes(search));
    records.sort((left, right) => sort === "name"
      ? left.name.localeCompare(right.name, undefined, { sensitivity: "base" })
      : (new Date(sortDate(right.metadata)).getTime() || 0) - (new Date(sortDate(left.metadata)).getTime() || 0));
    const pages = Math.ceil(records.length / pageSize);
    index = Math.max(0, Math.min(index,pages-1));
    pager.hidden = pages <= 1;
    previous.disabled = index === 0;
    next.disabled = index + 1 >= pages;
    count.textContent = pages ? (index+1)+" of "+pages : "";
    list.replaceChildren(...records.slice(index*pageSize,(index+1)*pageSize).map((record) => {
      const row = buildListRow("threadOverview");
      const open = buildButton("", {variant:"threadOverview"});
      const title = document.createElement("strong"); title.className = "local-ui-thread-overview-title"; title.textContent = record.name;
      const date = document.createElement("small"); date.textContent = formatProjectDate(threadRecordDate(record.metadata));
      open.append(title, date); open.addEventListener("click", () => openConversationId(record.id, "general"));
      const menuButton = buildMenuButton({ surface: "thread", label: ui("threads.options", { name: record.name }) });
      const menu = document.createElement("div"); menu.className = "local-ui-sidebar-group-menu local-ui-project-thread-menu"; menu.setAttribute("role", "menu"); menu.hidden = true;
      const action = (label, run) => dropdownItem(ui(label), {
        variant: "action", action: () => { closeCollectionCardMenus(threadsOverviewPage); run(); }
      });
      menu.append(
        action("common.rename", () => beginStoredRename(row, record)),
        action("threads.settings", () => openSettings(record.id, record.name)),
        action("common.delete", () => requestThreadDeletion(record.id))
      );
      menuButton.addEventListener("click", (event) => { event.stopPropagation(); const opening = menu.hidden; closeCollectionCardMenus(threadsOverviewPage, opening ? menu : null); menu.hidden = !opening; menuButton.setAttribute("aria-expanded", String(opening)); if (opening) positionRowMenu(menuButton, menu); });
      row.append(open, menuButton, menu); configureMenuSurface(menu); return row;
    }));
    enrolRightPane(threadsOverviewPage);
  };
  const searchBox = threadsOverviewPage.querySelector(".local-ui-project-search");
  const input = searchBox.querySelector("input");
  const changePage = position => {
    index = position;
    renderThreadsOverview();
    list.scrollTop = 0;
    if (!threadsOverviewPage.hidden) list.firstElementChild?.scrollIntoView({block:"nearest"});
  };
  previous.addEventListener("click", () => changePage(index-1));
  next.addEventListener("click", () => changePage(index+1));
  const showThreadsOverview = button => {
    const showRecent = Boolean(button?.matches(".local-ui-recent-threads"));
    if (recent !== showRecent) {
      recent = showRecent;
      input.value = "";
      searchBox.hidden = true;
      threadsOverviewPage.querySelector(".local-ui-thread-search").setAttribute("aria-expanded","false");
    }
    threadsOverviewPage.querySelector(".local-ui-right-pane-title h2").textContent =
      ui(recent ? "navigation.recentThreads" : "navigation.allThreads");
    index = 0;
    renderThreadsOverview();
    showManagementPage(threadsOverviewPage,button);
    void readThreadSnapshot({catalogueOnly:true});
  };
  input.addEventListener("input", () => changePage(0));
  threadsOverviewPage.querySelector("select").addEventListener("change", () => changePage(0));
  // The + menu: a new thread, Import of a backup's chats, and Export of chosen chats (O29).
  const addButton = threadsOverviewPage.querySelector(".local-ui-projects-new");
  const picker = pageFilePicker(addButton, ".tar.gz,.tgz,application/gzip", async (file) => {
    try { if (!(await openPageImport("chats", file, addButton))) await showAppMessage(ui("chatImport.file.none")); }
    catch (error) { await showAppMessage(ui(`chatImport.${error.text ?? "reason.damaged"}`)); }
  });
  wireAreaActions(threadsOverviewPage, [{label:ui("overview.createNew"), run:() => { void openEmptyThread(); }}, {label:ui("persona.importFile"), run:() => picker.click()},
    {label:ui("persona.exportFile"), run:() => openPageExport("chats", addButton)}]);
  threadsOverviewPage.addEventListener("pointerdown", (event) => { if (!event.target.closest?.(".local-ui-project-thread-menu-button,.local-ui-thread-overview-row .local-ui-sidebar-group-menu")) closeCollectionCardMenus(threadsOverviewPage); });
  return Object.freeze({ renderThreadsOverview, showThreadsOverview });
}
