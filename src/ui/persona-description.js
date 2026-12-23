import { buildHeading } from "./control-heading.js";
import { buildForm, buildStatus, buildButton, buildChoice, buildDialogActions, buildTextField } from "./style-central.js";
import { createAppModal } from "./dialogs.js";

export const BULLET = "•";
export const SUBJECT_LIMIT = 100;
const SCOPE_KEYS = {portfolio: ["category", "plan", "other"], project: ["topic", "task", "other"]};

export function guideFlow(kind, ui) {
  const g = path => ui(`descriptionGuide.${path}`);
  const set = (name, {from = 0, lists = [2], labelled = true} = {}) => [0, 1, 2].slice(from).map(i =>
    ({ask: g(`${name}.${i}`), label: labelled ? g(`labels.${name}.${i}`) : "", list: lists.includes(i), links: name === "project" && i === 2}));
  if (kind === "persona") return {branches: {main: set("persona", {lists: [0, 1, 2]})}};
  if (kind === "library") return {branches: {main: set("library", {labelled: false, lists: []})}};
  const [plain, alt] = kind === "portfolio" ? ["portfolio", "portfolioPlan"] : ["project", "projectTask"];
  const keys = SCOPE_KEYS[kind];
  return {
    scope: {ask: g(`scope.${kind}.ask`), options: [0, 1, 2].map(i => g(`scope.${kind}.options.${i}`)), placeholder: g(`scope.${kind}.otherPlaceholder`), keys},
    branches: {[keys[0]]: set(plain), [keys[1]]: set(alt, {lists: [1, 2]}), other: set(plain, {from: 1})}
  };
}

const meaningful = (text, list) => list
  ? text.split("\n").map(line => line.trim()).filter(line => line && line !== BULLET).join("\n")
  : text.trim();

function invalidLinkRange(text) {
  let start = 0;
  for (const line of text.split("\n")) {
    const link = line.trim().replace(/^•\s*/, "");
    if (link && (!/^https?:\/\/[^/?#\\\s][^\\\s]*$/i.test(link) || !URL.canParse(link))) {
      return [start, start + line.length];
    }
    start += line.length + 1;
  }
  return null;
}

export function composeBrief(questions, answers, {subject = "", subjectLabel = ""} = {}) {
  const lines = [];
  if (subject.trim()) lines.push(`${subjectLabel}: ${subject.trim()}`);
  questions.forEach((question, index) => {
    const text = meaningful(answers[index] ?? "", question.list);
    if (!text) return;
    if (!question.label) lines.push(text);
    else lines.push(text.includes("\n") ? `${question.label}:\n${text}` : `${question.label}: ${question.list ? text.replace(/^•\s*/, "") : text}`);
  });
  return lines.join("\n");
}

export function fitBrief(existing, brief, max) {
  if (!brief) return null;
  const separator = existing ? "\n\n" : "";
  if (!(max > 0)) return existing + separator + brief;
  const room = max - existing.length - separator.length;
  return brief.length <= room ? existing + separator + brief : null;
}

export function seedBullet(field) {
  if (!field.value) field.value = BULLET + " ";
}

export function continueBullet(field, event) {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  const {value, selectionStart, selectionEnd} = field;
  const start = value.lastIndexOf("\n", selectionStart - 1) + 1;
  const line = value.slice(start, selectionStart);
  if (!line.startsWith(BULLET)) return;
  event.preventDefault();
  if (line.trim() === BULLET) field.setRangeText("", start, selectionEnd, "end");
  else field.setRangeText(`\n${BULLET} `, selectionStart, selectionEnd, "end");
  field.dispatchEvent(new Event("input", {bubbles: true}));
}

// kind may be a function when one description box serves several record kinds.
export function addDescriptionGuide(description, ui, kind) {
  const trigger = buildButton(ui("persona.descriptionHelp"), {variant: "action"});
  description.closest(".mira-form__field").querySelector(".mira-heading--with-meta").append(trigger);
  trigger.onclick = () => {
    const flow = guideFlow(typeof kind === "function" ? kind() : kind, ui);
    const state = {step: flow.scope ? "scope" : "questions", branch: flow.scope ? null : "main", subject: "", answers: {}};
    const dialog = createAppModal("local-ui-description-guide", {size: "large"});
    dialog.setAttribute("aria-label", trigger.textContent);
    const form = buildForm();
    form.classList.add("mira-form--guide", "mira-dialog__body", "local-ui-model-panel", "mira-stack");
    const heading = buildHeading("panel");
    heading.textContent = trigger.textContent;
    const body = document.createElement("div");
    body.className = "mira-stack";
    const {row: actions, cancel, confirm} = buildDialogActions(ui("common.cancel"), ui("descriptionGuide.next"), {submit: true});
    actions.classList.add("mira-dialog-actions--end");
    const back = buildButton(ui("descriptionGuide.back"), {variant: "action"});
    cancel.after(back);
    const brief = () => composeBrief(flow.branches[state.branch], state.answers[state.branch] ?? [],
      state.branch === "other" ? {subject: state.subject, subjectLabel: ui("descriptionGuide.labels.other")} : {});
    const limit = buildStatus({tone:"error", collapse:true});
    const refresh = () => {
      const asking = state.step === "scope";
      back.hidden = !flow.scope || asking;
      confirm.textContent = asking ? ui("descriptionGuide.next") : ui("common.ok");
      const draft = asking ? "" : brief();
      const fits = fitBrief(description.value, draft, description.maxLength) !== null;
      limit.textContent = draft && !fits ? (description.value.length + (description.value ? 2 : 0) + draft.length) + " / " + description.maxLength : "";
      confirm.disabled = asking
        ? !state.branch || (state.branch === "other" && !state.subject.trim())
        : !fits;
    };
    const renderScope = () => {
      body.replaceChildren();
      const group = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = flow.scope.ask;
      group.append(legend);
      const subject = buildTextField({variant: "framed", placeholder: flow.scope.placeholder});
      subject.maxLength = SUBJECT_LIMIT;
      subject.setAttribute("aria-label", flow.scope.placeholder);
      subject.value = state.subject;
      subject.hidden = state.branch !== "other";
      subject.required = !subject.hidden;
      subject.oninput = () => { state.subject = subject.value; refresh(); };
      flow.scope.options.forEach((text, index) => {
        const key = flow.scope.keys[index];
        const row = buildChoice({type: "radio", row: true, attributes: {name: "description-scope", value: key}});
        const input = row.querySelector("input");
        input.checked = state.branch === key;
        input.onchange = () => {
          state.branch = key;
          subject.hidden = key !== "other";
          subject.required = !subject.hidden;
          if (!subject.hidden) subject.focus();
          refresh();
        };
        row.append(text);
        group.append(row);
      });
      group.append(subject);
      body.append(group);
    };
    const renderQuestions = () => {
      body.replaceChildren();
      const saved = state.answers[state.branch] ??= [];
      flow.branches[state.branch].forEach((question, index) => {
        const label = document.createElement("label");
        const input = buildTextField({variant: "framed", multiline: true});
        input.rows = 3;
        input.value = saved[index] ?? "";
        if (question.links) input.dataset.projectLinks = "";
        if (question.list) {
          input.addEventListener("focus", () => seedBullet(input));
          input.addEventListener("keydown", event => continueBullet(input, event));
        }
        input.addEventListener("input", () => { saved[index] = input.value; refresh(); });
        label.append(question.ask, input);
        body.append(label);
      });
    };
    const show = () => { (state.step === "scope" ? renderScope : renderQuestions)(); refresh(); };
    back.onclick = () => { state.step = "scope"; show(); };
    cancel.onclick = () => dialog.close();
    form.onsubmit = event => {
      event.preventDefault();
      if (confirm.disabled) return;
      if (state.step === "scope") { state.step = "questions"; show(); return; }
      const links = body.querySelector("[data-project-links]");
      const invalid = links && invalidLinkRange(links.value);
      if (invalid) {
        limit.textContent = ui("descriptionGuide.invalidLink");
        links.focus();
        links.setSelectionRange(...invalid);
        return;
      }
      description.value = fitBrief(description.value, brief(), description.maxLength);
      description.dispatchEvent(new Event("input", {bubbles: true}));
      dialog.close();
    };
    form.append(heading, body, limit, actions);
    dialog.append(form);
    dialog.addEventListener("close", () => { dialog.remove(); trigger.focus(); }, {once: true});
    document.body.append(dialog);
    show();
    dialog.showModal();
  };
}
