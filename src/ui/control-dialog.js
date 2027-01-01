export function buildDialog({ id, label, surface = "application", size = "standard" } = {}) {
  const dialog = document.createElement("dialog");
  if (id) dialog.id = id;
  if (label) dialog.setAttribute("aria-label", label);
  dialog.className = surface === "provider" ? "mira-dialog mira-dialog--provider" : "mira-dialog mira-dialog--application";
  if (surface !== "provider") setDialogSize(dialog, size);
  return dialog;
}

// For panels where the heading and actions must remain available while content scrolls.
export function buildScrollingBody() {
  const body = document.createElement("div"), holder = document.createElement("div");
  body.className = "mira-dialog__body mira-dialog__body--scroll";
  holder.className = "mira-dialog__viewport";
  return { body, holder };
}

export function buildOptionalActions(action, next, explanation = "") {
  const group = document.createElement("div"), pair = document.createElement("div"), help = document.createElement("span");
  group.className = "mira-dialog__optional-actions";
  pair.className = "mira-dialog__optional";
  help.className = "mira-status__help";
  help.textContent = explanation;
  pair.append(help, action);
  group.append(pair, next);
  return group;
}

export function buildDialogSummary(...lines) {
  const summary = document.createElement("div");
  summary.className = "mira-dialog__summary";
  summary.append(...lines);
  return summary;
}

const sizes = ["compact", "setup", "standard", "large", "wide", "palette", "loading"];

// D15: the large dialog at the narrower width, for the import dialog's short panels only.
export function setDialogNarrow(dialog, narrow) {
  dialog.classList.toggle("mira-dialog--short", narrow === "short");
  dialog.classList.toggle("mira-dialog--narrow", Boolean(narrow) && dialog.classList.contains("mira-dialog--large"));
}

export function setDialogSize(dialog, size) {
  if (!sizes.includes(size)) throw new TypeError("Unknown dialog size");
  for (const option of sizes) dialog.classList.toggle("mira-dialog--" + option, option === size);
}

// A completed operation replaces its own dialog, not the user's next one.
export function showDialogConfirmation(dialog, message, finish) {
  const children = [...dialog.childNodes], classes = dialog.className;
  setDialogNarrow(dialog, false);
  setDialogSize(dialog, "compact");
  const panel = document.createElement("div");
  panel.className = "mira-dialog__body mira-dialog__body--message";
  panel.append(message);
  dialog.replaceChildren(panel);
  dialog.classList.add("mira-dialog--exported");
  const timer = setTimeout(finish, 3000);
  return () => {
    clearTimeout(timer);
    dialog.className = classes;
    dialog.replaceChildren(...children);
  };
}

// The asynchronous close event can fire after the old dialog has been
// removed from the document. Listen to the owning element, not document.
export function dialogGate(resume) {
  let owner;
  function cancel() {
    owner?.removeEventListener("close",resume);
    owner = null;
  }
  function busy() {
    cancel();
    owner = document.querySelector("dialog[open]");
    owner?.addEventListener("close",resume,{once:true});
    return Boolean(owner);
  }
  return {busy,cancel};
}
