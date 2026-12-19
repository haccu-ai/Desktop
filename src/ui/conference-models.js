// Page-scoped readers. Persona selection and the model catalogue remain owned
// by their existing controllers; a Send reads both from this page's live state.
let readTurn = chatDefault => ({ modelIdentity: chatDefault, personaTargets: null });
let readChoices = () => [];

export function connectPersonaSelection(reader) { readTurn = reader; }
export function connectModelCatalogue(reader) { readChoices = reader; }
export function modelChoices() { return readChoices(); }
export function conferenceTurn(chatDefault, initialConversationId, submittedMessage) { return readTurn(chatDefault, initialConversationId, submittedMessage); }

let readPeople = () => [];
export function connectTurnRoster(reader) { readPeople = reader; }
export function turnRoster() { return readPeople(); }

export function catalogueChoices(targets, labels, localLabel) {
  return Array.from(targets, ({identity, target, metadata}) => ({
    identity, provider:target.provider, model:target.model, connection: target.provider === "local-runtime" ? localLabel : labels[target.provider] || metadata.connectionName || target.provider,
    revision:metadata.connectionRevision, name:metadata.name || target.model,
  }));
}

export function renderRosterModels(menu, trigger, identity, item, usePrimary) {
  if (trigger.dataset.localUiModelPicker !== "true") return false;
  const people = turnRoster();
  if (!people.length) return false;
  const choices = modelChoices();
  menu.replaceChildren(item("Primary conversation model", null, usePrimary), ...people.map(person => {
    const choice = choices.find(row => row.identity === (person.modelBinding || identity));
    const button = item(person.title + " · " + (choice ? choice.connection + " / " + choice.name : "Model unavailable"), null, () => menu.hidePopover());
    return button;
  }));
  return true;
}

export function modelPickerStatus(resolution, runtime, configured) {
  if (resolution.target?.provider && resolution.target.provider !== "local-runtime") return "ready";
  if (!runtime?.modelTargets) return "unconfigured";
  if (resolution.target?.provider === "local-runtime") {
    if (runtime.model?.state === "loading") return "loading";
    if (runtime.model?.state === "error") return "unavailable";
  }
  if (resolution.reason === "unavailable") return "unavailable";
  return configured ? "ready" : "unconfigured";
}
