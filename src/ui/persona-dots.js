import { stylePickerGroup } from "./control-dropdown.js";
import { buildButton } from "./style-central.js";
import { personaColour } from "./persona-replies.js";

export function speakerDotGroup(label) {
  const group = document.createElement("span");
  group.className = "mira-dot-group";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  return group;
}

export function speakerDot(person, label, pressed, toggle) {
  const button = buildButton("", {variant:"speakerDot"});
  button.dataset.localUiTooltip = label;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(pressed));
  if (person) button.style.setProperty("--mira-speaker-colour", personaColour(person));
  else button.classList.add("mira-button--collective");
  button.onclick = () => toggle(button);
  return button;
}

// Both collective dots show the action that the next click will take. Partial
// selection always offers Select all, never inversion.
export function createCollectiveDot(ui, toggle) {
  let all = false;
  const button = speakerDot(null, ui("persona.selectAll"), false, () => toggle(!all));
  return {button, sync(selected) {
    if (all === selected) return;
    all = selected;
    const label = ui(all ? "persona.deselectAll" : "persona.selectAll");
    button.dataset.localUiTooltip = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(all));
  }};
}

// Each override is a draft for a single Send. The saved meeting roster remains
// the authority for membership and priority.
export function createPersonaDots({ trigger, ui, scope, roster, changed }) {
  const group = speakerDotGroup(ui("persona.turnSpeakers"));
  trigger.after(group);
  const muted = new Map();
  const render = () => {
    const people = roster();
    const key = scope();
    trigger.textContent = people.length ? "" : ui("persona.default");
    stylePickerGroup(trigger.parentElement, Boolean(people.length));
    const collective = people.length > 1 && createCollectiveDot(ui, select => {
      update(select ? new Set() : new Set(people.map(person => person.id)));
    });
    const dots = people.map(person => speakerDot(person, person.title, false, () => {
      const next = new Set(muted.get(key));
      if (next.has(person.id)) next.delete(person.id);
      else next.add(person.id);
      update(next);
    }));
    function sync(omitted) {
      if (collective) collective.sync(people.every(person => !omitted?.has(person.id)));
      people.forEach((person, index) => {
        const selected = !omitted?.has(person.id);
        dots[index].setAttribute("aria-pressed", String(selected));
        dots[index].dataset.localUiTooltip = ui(selected ? "persona.deselectSpeaker" : "persona.selectSpeaker", {name:person.title});
      });
    }
    function update(next) {
      if (next.size) muted.set(key, next);
      else muted.delete(key);
      sync(next);
      changed();
    }
    sync(muted.get(key));
    group.replaceChildren(...(collective ? [collective.button, ...dots] : dots));
  };
  return {
    render,
    retain(ids) {
      const key = scope();
      const previous = muted.get(key);
      if (!previous) return;
      const kept = new Set(ids.filter(id => previous.has(id)));
      if (kept.size) muted.set(key, kept);
      else muted.delete(key);
    },
    capture(ids, initialConversationId) {
      const key = scope();
      // The stock composer gives a new chat its ID before the first request.
      const draft = scope("");
      if (initialConversationId && key === scope(initialConversationId) && key !== draft && muted.has(draft) && !muted.has(key)) {
        muted.set(key, muted.get(draft));
        muted.delete(draft);
      }
      const mask = muted.get(key);
      return {
        personaIds: ids.filter(id => !mask?.has(id)),
        acceptTurn() {
          if (!mask || muted.get(key) !== mask) return;
          muted.delete(key);
          if (scope() === key) render();
          changed();
        }
      };
    }
  };
}
