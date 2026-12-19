// Only the prompt picker asks for acknowledgement. The shared dialog persists
// its checkbox on OK, never on dismissal or replacement by another dialog.
const warningKey = "mira-discussion-warning-dismissed";
export function confirmDiscussion(openMessageDialog) {
  if (localStorage.getItem(warningKey) === "true") return true;
  const message = document.createElement("p");
  message.textContent = "You have enabled open-ended discussions between the personas selected. Please note that this may consume more tokens.";
  return openMessageDialog({content:[message], rememberRemoval:warningKey, variant:"discussion-warning"});
}

// Use the same roster as Send, after applying this turn's muted speakers.
// No synthetic prompt, duplicate send or change to single-speaker replies.
export function discussionTurn(turn) {
  return turn.personaIds.length > 1 ? {...turn, discussion:true} : turn;
}
