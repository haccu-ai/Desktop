import { buildButton, buildList, buildListRow, buildRowMeta, buildStatus } from "./style-central.js";
import { styleActionButton } from "./control-button.js";

// Navigation list of participating threads: the row reads, Open enters the live conversation.
export function renderWorkspaceThreads(host,{ui,threads,counts,read,open}) {
  const list = buildList({className:"local-ui-pane-list",scroll:"tall",dense:true});
  for (const record of threads) {
    const row = buildListRow("source");
    const title = buildButton("",{variant:"thread"});
    const caption = document.createElement("span");
    caption.textContent = record.name;
    title.dataset.localUiItemTooltip = "true";
    title.dataset.localUiTooltip = ui("project.readThreadTooltip",{name:record.name});
    title.onclick = () => read(record);
    const total = counts.get(record.id) || 0;
    title.append(caption,buildRowMeta(total + (total === 1 ? " contribution" : " contributions")));
    const link = styleActionButton(buildButton(ui("common.open")),"text");
    link.dataset.localUiTooltip = ui("project.openThreadTooltip",{name:record.name});
    link.setAttribute("aria-label",ui("project.openThreadAriaLabel",{name:record.name}));
    link.classList.add("mira-tooltip--below-end");
    link.onclick = event => { event.stopPropagation(); open(record); };
    row.addEventListener("click",event => { if (event.target === row) title.click(); });
    row.append(title,link);
    list.append(row);
  }
  if (!threads.length) {
    const empty = buildStatus({tone:"muted",collapse:true});
    empty.textContent = "No contributions yet.";
    list.append(empty);
  }
  host.replaceChildren(list);
}
