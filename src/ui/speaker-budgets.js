import { buildDropdown } from "./style-central.js";

const responses = [["Quick", "800"], ["Medium", "1000"], ["Detailed", "2000"]];

export function createSpeakerBudgets(scope) {
  const overrides = new Map();
  function field(createHouseSelect, person, values, change) {
    const picker = buildDropdown(createHouseSelect, {label:person.title + " response", options:responses});
    picker.control.classList.add("local-ui-token-budget");
    picker.select.value = String(values[person.id] ?? 1000);
    picker.select.onchange = () => change(person.id, Number(picker.select.value));
    picker.sync();
    return picker.control;
  }
  const values = () => ({...overrides.get(scope())});
  function save(next) { overrides.set(scope(),{...next}); }
  function capture(turn, initialId) {
    const key = scope();
    const draft = scope("");
    if (initialId && key === scope(initialId) && !overrides.has(key) && overrides.has(draft)) {
      overrides.set(key,overrides.get(draft)); overrides.delete(draft);
    }
    if (!turn.discussion) return turn;
    const saved = overrides.get(key);
    return {...turn, speakerBudgets:Object.fromEntries(turn.personaIds.filter(id => saved?.[id] !== undefined).map(id => [id,saved[id]])),
      acceptTurn() { if (overrides.get(key) === saved) overrides.delete(key); turn.acceptTurn?.(); }};
  }
  return {field,values,save,capture};
}
