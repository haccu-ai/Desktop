  // Rows from the host's preview and the browser's comparison with what MIRA holds.
export function rowsOf(preview, states, text) {
    const keyed = preview.chats.filter((chat) => chat.conversationId);
    const describe = chats => ({ chatKeys: chats.map(chat => chat.sourceId) });
    const rows = preview.projects.map((project) => {
      const own = describe(keyed.filter((chat) => chat.projectRef === project.sourceId));
      const offers = project.sameName ? ["duplicate", "merge", "skip"] : [];
      return { id: `project:${project.sourceId}`, kind: "project", sourceId: project.sourceId, label: text("projects"), name: project.name, ...own, offers,
        applied: (project.present || project.merged) && !project.newSources, starter: project.starter, choice: offers.length ? "merge" : null, description: project.latest !== undefined ? text("latest",{title:project.latest}) : project.sameName ? text("sameName") : "", ticked: !project.starter, count: own.chatKeys.length };
    });
    for(const group of preview.groups??[]) rows.push({id:"source:"+group.id,sourceId:group.id,kind:"source",name:group.name,label:text("sources"),
      applied:group.applied,files:group.files,pending:group.pending,chatKeys:[],offers:[],description:"",ticked:true});
    const loose = describe(keyed.filter((chat) => !chat.projectRef));
    if (loose.chatKeys.length||preview.looseFiles) rows.push({ id: "unsorted", newFiles:preview.newLooseFiles, kind: "unsorted", label: text("unsorted"), name: "", ...loose, offers: [], description: "", ticked: true });
    if (preview.memory) rows.push({ id: "memory", kind: "memory", applied: preview.news?.memory === false, label: text("memory"), name: "", chatKeys: [], differing: [], offers: [], choice: null, description: "", ticked: true, count: preview.memory });
    return rows;
  }

// A file may be in several selected knowledge bases. Count it once.
export function workCount(work,copy) {
  const files=new Set();
  let count=0;
  for(const row of work) {
    if(row.kind!=="source") count++;
    else for(const id of copy?row.files:row.pending) files.add(id);
  }
  return count+files.size;
}

export const SLOTS = ["duplicate", "merge", "overwrite", "skip"];
// A MIRA backup's groups in O28's order, and which a page's own Import shows (O29).
export const BACKUP_GROUPS = [["projects", ["projects"]], ["portfolios", ["portfolios"]], ["sources", ["sources"]], ["personas", ["personas"]], ["settings", ["models", "computer", "chatSettings"]], ["indices", ["indices"]]];
const PAGE_GROUPS = { projects: ["projects"], portfolios: ["portfolios"], sources: ["sources"], personas: ["personas"], chats: [] };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const shortDate = (ms) => { const at = new Date(ms); return `${at.getDate()} ${MONTHS[at.getMonth()]}${at.getFullYear() === new Date().getFullYear() ? "" : ` ${at.getFullYear()}`}`; };

const sizeOf = (bytes) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${+(bytes / 1024).toFixed(1)} KB` : `${+(bytes / 1048576).toFixed(1)} MB`;

  // A backup's items as the host offers them (O28): what does not fit this computer, or is already here, is shown but not ticked.
export function backupRows(preview, page, ui, text) {
    const shown = page ? PAGE_GROUPS[page] : BACKUP_GROUPS.map(([group]) => group);
    const rows = [];
    for (const item of preview.backup.rows) {
      const group = BACKUP_GROUPS.find(([, kinds]) => kinds.includes(item.kind))?.[0];
      if (!group) continue;
      const usable = item.state !== "notHere" && item.state !== "same", offers = (item.choices ?? []).filter((choice) => SLOTS.includes(choice));
      rows.push({ id: `backup:${item.part}:${item.kind}:${item.id}`, kind: "backup", group, applied: item.applied === true, part: item.part, backupKind: item.kind, backupId: item.id, projects: item.children?.projects ?? [], documents: item.children?.documents?.length,
        label: text(group), name: item.name ?? ui(`chatImport.${item.labelKey}`), offers, choice: offers.length ? item.initial : null, action: item.initial ?? "new",
        description: item.state === "notHere" ? ui("chatImport.reason.notHere") : item.state === "match" ?
          comparison(item, text) : "", ticked: usable, disabled: !usable,
        hidden: !shown.includes(group), chatKeys: [], differing: [], count: 1 });
    }
    // Model owners share one visible choice. Same and unavailable parts stay excluded.
    const roles = rows.filter(row => row.backupKind === "models" && row.backupId === "roles");
    if (roles.length > 1) {
      const parts = roles.filter(row => !row.disabled);
      const primary = parts.find(row => row.offers.length) ?? parts[0] ?? roles[0];
      const grouped = { ...primary, id: "backup:models:roles", parts };
      for (const row of roles.slice(1)) rows.splice(rows.indexOf(row), 1);
      rows[rows.indexOf(roles[0])] = grouped;
    }
    // Chats travel with their projects; the rest are Unsorted chats, and a page's Import of chats takes them all.
    const keyed = preview.chats.filter((chat) => chat.conversationId), loose = keyed.filter((chat) => page === "chats" || !chat.projectRef);
    if (loose.length && (!page || page === "chats")) rows.push({ id: "unsorted", kind: "unsorted", label: text("unsorted"), name: "",
      chatKeys: loose.map(chat => chat.sourceId), offers: [], description: "", ticked: true });
    return rows;
  }

function comparison(item, text) {
  const dated = Number.isFinite(item.yours) && Number.isFinite(item.incoming);
  const sized = Number.isFinite(item.yoursBytes) && Number.isFinite(item.incomingBytes);
  if (!dated && !sized) return text("sameName");
  const detail = (ms,bytes) => [dated && shortDate(ms), sized && sizeOf(bytes)].filter(Boolean).join(", ");
  return text("changed", {date:[detail(item.yours,item.yoursBytes),detail(item.incoming,item.incomingBytes)]});
}

// Replaces <token> placeholders; a list of values fills the same token in order (<n> of <n>).
export const fillText = (text, values = {}) => {
  const used = {};
  // Inflect the template, never a filename or app name inserted into it.
  return text.replace(/<([A-Za-z]+)>( (?:[A-Za-z]+ )?(?:workspaces|accounts|chats|projects|portfolios|libraries|personas|files|documents|notes|items|conflicts|folders)\b)?/g, (token, name, noun = "") => {
    if (!Object.hasOwn(values, name)) return token;
    const supplied = values[name];
    used[name] = (used[name] ?? -1) + 1;
    const value = Array.isArray(supplied) ? supplied[Math.min(used[name], supplied.length - 1)] : supplied;
    if (name !== "n" || !Number.isSafeInteger(value)) return String(value) + noun;
    const suffix = value === 1 ? noun.replace(/ies$/, "y").replace(/s$/, "") : noun;
    return (noun ? value.toLocaleString("en-GB") : String(value)) + suffix;
  });
};
