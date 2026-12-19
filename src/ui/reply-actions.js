import { headingMarkup } from "./control-heading.js";
import { buildDialogActions, buildTextField } from "./style-central.js";
import { createAppModal } from "./dialogs.js";
import { readReply, replaceBody, replySections, revise } from "./reply-revisions.js";

let settings, generating;
export function configureReplyActions(options) { settings = options; }
export function revisionTurn(chatId) {
  return generating && globalThis.__miraReplyHistory.active()?.id === generating.chatId &&
    (!chatId || chatId.split("::")[0] === generating.chatId) ? generating.turn : null;
}
function ask(action,initial,name) {
  const dialog = createAppModal("local-ui-speaker-action");
  const editing = action === "Edit";
  dialog.innerHTML = `<div class="mira-dialog__body mira-dialog__body--message local-ui-message-dialog-panel">${headingMarkup("panel")}</div>`;
  dialog.querySelector("h2").textContent = action + " reply from " + name + (editing ? "" : "?");
  const field = editing ? buildTextField({multiline:true, label:"Reply"}) : null;
  if (field) {
    field.value = initial;
    dialog.firstElementChild.append(field);
  }
  const {row, cancel, confirm:ok} = buildDialogActions("Cancel", editing ? "Save" : action, {surface:"message"});
  dialog.firstElementChild.append(row);
  cancel.onclick = () => dialog.close();
  ok.onclick = () => { if (!editing || field.value.trim()) dialog.close("accepted"); };
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.onclose = () => {dialog.remove();resolve(dialog.returnValue === "accepted" ? (editing ? field.value : true) : null);};
    dialog.showModal();
  });
}

async function regenerate(db,source) {
  const {row,section,path,index,chat} = source;
  if (generating) throw Error("A reply is already being regenerated.");
  const promptIndex = path.slice(0,index).findLastIndex(m => m.role === "user");
  const target = path.slice(promptIndex+1,index+1).find(m => m.role === "assistant");
  if (promptIndex < 0 || !target) throw Error("The original prompt is unavailable.");
  let completion;
  generating = {chatId:chat.id,turn:{personaIds:[section.id],observeReply:result=>{completion=result;},
    discussion:path[promptIndex].extra?.some?.(e => e.type === "mira-discussion") || false,
    previousReplies:row.content.slice(0,section.start).trim()}};
  let attemptLeaf;
  try {
    if (db.active()?.id !== chat.id || db.active()?.currNode !== chat.currNode || db.busy(chat.id)) throw Error("The conversation changed. Please try again.");
    await db.regen(target.id);
    const current = await db.chat(chat.id);
    const rows = new Map((await db.rows(chat.id)).map(m=>[m.id,m]));
    const originalIds = new Set(path.map(m=>m.id));
    const attempt = [];
    for (let m = rows.get(current.currNode); m && m.id !== target.parent && !originalIds.has(m.id); m=rows.get(m.parent)) attempt.unshift(m);
    if (!attempt.length || attempt[0].parent !== target.parent) throw Error("The reply could not be regenerated.");
    attemptLeaf = current.currNode;
    if (!(await completion)?.finished) throw Error("Regeneration stopped before the reply was complete.");
    const parts = [];
    for (const m of attempt.filter(m=>m.role === "assistant")) {
      const blocks = replySections(m.content);
      if (blocks.some(b=>b.id !== section.id)) throw Error("Another speaker was returned. Please try again.");
      for (const b of blocks) parts.push(m.content.slice(b.body,b.end).trim());
    }
    const body = parts.filter(Boolean).join("\n\n");
    if (!body || /This persona could not respond|conversation could not be completed/i.test(body)) throw Error("This speaker could not complete the reply.");
    await revise(db,source,replaceBody(source,body),attemptLeaf);
    attemptLeaf = null;
  } finally {
    generating = null;
    if (attemptLeaf) {
      await db.transaction(async()=>{if ((await db.chat(chat.id)).currNode === attemptLeaf) await db.select(chat.id,chat.currNode);});
      if (db.active()?.id === chat.id) await db.reload(chat.id);
    }
  }
}

async function act(action,args) {
  const db = globalThis.__miraReplyHistory;
  const source = await readReply(db,...args);
  const {row,section,chat} = source;
  if (action === "Regenerate") return regenerate(db,source);
  if (action === "Branch") {
    const projects = settings.projectIds(chat.id);
    const project = settings.currentProject();
    const roster = settings.personas.activeIds(project);
    const fork = await db.transaction(async()=>{
      const fork = await db.fork(chat.id,row.id,chat.name + " — " + section.name);
      await db.write(fork.currNode,{content:row.content.slice(0,section.end).trimEnd()});
      return fork;
    });
    try {
      // Like a menu selection, persist the draft now and commit it on first Send.
      if (roster.length) settings.personas.stageSelection(fork.id, project, roster);
      if (projects.length) await settings.assign(fork.id,projects);
    } catch(error) {
      try { await db.remove(fork.id); }
      finally { if (roster.length) settings.personas.discardSelectionDraft(fork.id, project); }
      throw error;
    }
    return db.open(fork.id);
  }
  const answer = await ask(action,row.content.slice(section.body,section.end).trim(),section.name);
  if (answer !== null) await revise(db,source,replaceBody(source,action === "Delete" ? null : answer));
}

const icons = {Edit:"square-pen,pencil",Regenerate:"refresh-cw,rotate-ccw",Branch:"git-branch,git-fork",Delete:"trash-2,trash"};
export function attachReplyActions(row,heading,args) {
  if (!args[0] || !settings) return;
  for (const [action,glyphs] of Object.entries(icons)) {
    if (heading.querySelector('[data-reply-action="'+action+'"]')) continue;
    const selector = glyphs.split(",").map(g=>"button:not([data-reply-action]):has(svg.lucide-"+g+")").join(",");
    const original = row.querySelector(selector);
    if (!original) continue;
    const button = original.cloneNode(true);
    button.removeAttribute("id");
    button.classList.add("local-ui-copy-speaker");
    button.dataset.replyAction = action;
    button.dataset.localUiTooltip = action + " this reply";
    button.setAttribute("aria-label",button.dataset.localUiTooltip);
    button.onclick = event => {event.stopPropagation();void act(action,args).catch(error=>settings.error(error.message));};
    heading.append(button);
  }
}
