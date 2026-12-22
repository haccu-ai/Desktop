import {buildButton, buildHeading, buildStatus, buildTextField} from "./style-central.js";
import {buildPopoverMenu} from "./review-tag-menu.js";

export const fold = value => (value || "").trim().toLocaleLowerCase();
export const sameTag = (a, b) => fold(a) === fold(b);

function dialogActions(...buttons) {
  const actions = document.createElement("div");
  actions.className = "mira-dialog-actions local-ui-dialog-actions";
  actions.append(...buttons);
  return actions;
}

// env: {signal, confirmHost, annotations, knownTags, readAnnotation, writeAnnotation, showAppMessage,
//       membersFor(tag,notes), taggedParts(members,tag), done(status, update?), applied(terms,count),
//       displayName(item), displayKind(item)}
export function createTagCommands(env) {
  const {signal, confirmHost, annotations, knownTags, readAnnotation, writeAnnotation, showAppMessage} = env;

  async function writeTags(rows, next) {
    await Promise.all(rows.map(async item => {
      signal.throwIfAborted();
      // Send the operation, not a pane snapshot, through the per-item queue.
      await writeAnnotation(item, {tags: next});
      annotations.set(item.id, await readAnnotation(item));
    }));
  }

  function tagMenu(tag, expanded) {
    return buildPopoverMenu("Manage " + tag, [
      ["Rename", () => renameTag(tag, expanded)],
      ["Delete", () => confirmDeleteTag(tag, env.membersFor(tag, true))]
    ]);
  }

  function renameTag(tag, expanded) {
    const field = buildTextField({variant: "framed", label: "Tag name", placeholder: "Tag name"});
    field.value = tag;
    field.oninput = () => field.setCustomValidity("");
    const title = buildHeading("section"); title.textContent = "Rename tag";
    const cancel = buildButton("Cancel", {type: null, variant: "action"});
    const save = buildButton("Save", {type: null, variant: "primary"});
    save.onclick = async () => {
      const value = field.value.trim();
      if (!value || value.includes(",") || knownTags().some(known => !sameTag(known, tag) && sameTag(known, value))) {
        field.setCustomValidity("Use a unique tag without commas."); field.reportValidity(); return;
      }
      save.disabled = true;
      try {
        await writeTags(env.taggedParts(env.membersFor(tag, true), tag), tags => tags.map(t => sameTag(t, tag) ? value : t));
        env.done("Renamed “" + tag + "” to “" + value + "”.", () => { if (expanded.delete(tag)) expanded.add(value); });
      } catch { await showAppMessage("This tag could not be renamed on this device."); }
      finally { save.disabled = false; }
    };
    cancel.onclick = () => confirmHost.replaceChildren();
    confirmHost.replaceChildren(title, field, dialogActions(cancel, save));
    field.focus(); field.select();
  }

  function confirmDeleteTag(tag, members) {
    const title = buildHeading("section"); title.textContent = "Delete tag";
    const note = document.createElement("p");
    note.textContent = "Remove “" + tag + "” from " + members.length + " " + (members.length === 1 ? "item" : "items") + "? Notes and passages will stay.";
    const cancel = buildButton("Cancel", {type: null, variant: "action"});
    const remove = buildButton("Delete", {type: null, variant: "primary"});
    remove.onclick = async () => {
      remove.disabled = true;
      try {
        await writeTags(env.taggedParts(members, tag), tags => tags.filter(t => !sameTag(t, tag)));
        env.done("Removed “" + tag + "”.", () => env.forget(tag));
      } catch { await showAppMessage("This tag could not be removed on this device."); }
      finally { remove.disabled = false; }
    };
    cancel.onclick = () => confirmHost.replaceChildren();
    confirmHost.replaceChildren(title, note, dialogActions(cancel, remove));
  }

  // `chosen` are the raw rows the terms are written to, never the grouped parents.
  function confirmApply(chosen, terms) {
    const title = buildHeading("section"); title.textContent = "Apply tags permanently?";
    const summary = document.createElement("p");
    summary.textContent = "Add " + terms.map(term => "“" + term + "”").join(", ") + " to these items?";
    const names = chosen.map(item => {
      const line = buildStatus({tone: "muted", collapse: true});
      line.textContent = env.displayKind(item) + " · " + env.displayName(item);
      return line;
    });
    const cancel = buildButton("Cancel", {type: null, variant: "action"});
    const confirm = buildButton("Apply tags", {type: null, variant: "primary"});
    confirm.onclick = async () => {
      confirm.disabled = true;
      try {
        await writeTags(chosen, tags => {
          const merged = [...tags];
          for (const term of terms) if (!merged.some(t => sameTag(t, term))) merged.push(term);
          return merged;
        });
        env.applied(terms, chosen.length);
      } catch { await showAppMessage("These tags could not be saved on this device."); }
      finally { confirm.disabled = false; }
    };
    cancel.onclick = () => confirmHost.replaceChildren();
    confirmHost.replaceChildren(title, summary, ...names, dialogActions(cancel, confirm));
  }

  return {tagMenu, confirmApply};
}
