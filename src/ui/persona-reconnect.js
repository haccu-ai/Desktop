import { buildDialog } from "./control-dialog.js";
import { buildHeading } from "./control-heading.js";
import { buildButton } from "./control-button.js";
import { buildProgressStatus, buildStatus } from "./control-status.js";
import { modelChoices } from "./conference-models.js";

function panel(title) {
  const dialog = buildDialog({label:title,size:"setup"});
  const body = document.createElement("div");
  body.className = "mira-dialog__body";
  const heading = buildHeading("panel");
  heading.textContent = title;
  body.append(heading);
  dialog.append(body);
  document.body.append(dialog);
  return {dialog,body};
}

function action(text, run) {
  const button = buildButton(text, {variant:"action"});
  button.onclick = run;
  return button;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const available = target => modelChoices().some(choice => choice.identity === target);

// The stored binding is an opaque qualified identity. Never guess a replacement
// from a model label or silently move a speaker to another billing connection.
export async function checkPersonaModels({ids, state, selector, providers, api, ui, current}) {
  if (!ids.length) return true;
  const people = () => ids.map(id => state.find(id));
  const identity = person => person.modelBinding || selector.currentResolution()?.identity;
  const missing = () => people().filter(person => !available(identity(person)));
  await selector.refreshTargets();
  if (!current() || people().some(person => !person)) return false;
  if (!missing().length) return true;
  const {dialog,body} = panel(ui("persona.reconnectNeeded"));
  const list = document.createElement("div");
  list.className = "mira-dialog__connections";
  const status = buildStatus({tone:"error",collapse:true});
  const cancel = action(ui("common.cancel"), () => dialog.close());
  body.append(list,status,cancel);
  let pending = false;
  dialog.oncancel = event => { if (pending) event.preventDefault(); };
  const closed = new Promise(resolve => {
    dialog.onclose = () => { dialog.remove(); resolve(dialog.returnValue === "ready"); };
  });
  function draw() {
    if (!current() || people().some(person => !person)) return dialog.close();
    const rows = missing();
    if (!rows.length) return dialog.close("ready");
    list.replaceChildren();
    for (const person of rows) {
      const row = document.createElement("div");
      row.className = "mira-dialog__connection";
      const label = document.createElement("span");
      label.textContent = person.title;
      const model = document.createElement("span");
      selector.describeBinding(model,identity(person));
      const connect = action(ui("persona.connect"), () => connectPerson(person));
      connect.setAttribute("aria-label", ui("persona.connect") + " " + person.title);
      row.append(label,model,connect);
      list.append(row);
    }
  }
  async function connectPerson(person) {
    if (pending) return;
    pending = cancel.disabled = true;
    status.textContent = "";
    const original = identity(person);
    const name = person.title;
    const overlay = panel(ui("persona.reconnecting",{name}));
    const busy = buildStatus({className:"mira-pulse--during-load"});
    busy.textContent = ui("persona.reconnecting",{name});
    overlay.body.replaceChildren(buildProgressStatus(busy));
    overlay.dialog.dataset.state = "loading";
    overlay.dialog.oncancel = event => event.preventDefault();
    overlay.dialog.showModal();
    try {
      await selector.refreshTargets();
      let next = original;
      if (!available(original)) {
        overlay.dialog.close();
        const answer = await providers.reconnect({original,selector, current});
        if (!answer || !current()) return;
        await selector.refreshTargets();
        if (answer !== true || !available(original)) {
          next = answer.identity || modelChoices().find(row => row.provider === answer.provider && row.model === answer.model)?.identity;
          if (!next) throw new Error(ui("model.unavailable"));
        }
        if (!current() || state.find(person.id)?.revision !== person.revision) return dialog.close();
        overlay.dialog.showModal();
        if (!available(next)) throw new Error(ui("model.unavailable"));
        if (next !== original) {
          const result = await api("/_runtime/personas/" + encodeURIComponent(person.id), {
            method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({modelBinding:next})
          });
          if (result.persona?.id !== person.id || result.persona.modelBinding !== next) throw new Error(ui("model.unavailable"));
          state.updateRecord(result.persona);
          await selector.refreshTargets();
        }
      }
      if (!current() || !state.find(person.id) || identity(state.find(person.id)) !== next || !available(next)) return;
      overlay.dialog.dataset.state = "ready";
      busy.textContent = ui("persona.connected",{name});
      overlay.body.replaceChildren(busy);
      overlay.dialog.classList.add("mira-dialog--connected");
      await wait(1450);
    } catch (error) { status.textContent = error.message; }
    finally {
      overlay.dialog.remove();
      pending = cancel.disabled = false;
      if (dialog.open) draw();
    }
  }
  dialog.showModal();
  draw();
  return closed;
}
