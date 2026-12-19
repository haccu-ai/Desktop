import { buildHeading } from "./control-heading.js";
import { buildForm, buildButton, buildDialogActions, buildTextField } from "./style-central.js";
import { createAppModal } from "./dialogs.js";

const questions = Object.freeze({
  persona: ["persona.responsibility", "persona.focus", "persona.decisions"],
  portfolio: [0, 1, 2].map(index => `descriptionGuide.portfolio.${index}`),
  project: [0, 1, 2].map(index => `descriptionGuide.project.${index}`),
  library: [0, 1, 2].map(index => `descriptionGuide.library.${index}`)
});

// kind may be a function when one description box serves several record kinds.
export function addDescriptionGuide(description, ui, kind) {
  const trigger = buildButton(ui("persona.descriptionHelp"), {variant:"action"});
  description.closest(".mira-form__field").querySelector(".mira-heading--with-meta").append(trigger);
  trigger.onclick = () => {
    const dialog = createAppModal("local-ui-description-guide", {size:"large"});
    dialog.setAttribute("aria-label", trigger.textContent);
    const form = buildForm();
    form.classList.add("mira-form--guide", "mira-dialog__body", "local-ui-model-panel", "mira-stack");
    const heading = buildHeading("panel");
    heading.textContent = trigger.textContent;
    form.append(heading);
    const fields = questions[typeof kind === "function" ? kind() : kind].map(key => {
      const label = document.createElement("label");
      const input = buildTextField({variant:"framed", multiline:true});
      input.rows = 3;
      label.append(ui(key),input);
      form.append(label);
      return input;
    });
    const {row:actions, cancel, confirm:apply} = buildDialogActions(ui("common.cancel"), ui("persona.addDescription"), {submit:true});
    actions.classList.add("mira-dialog-actions--end");
    cancel.onclick = () => dialog.close();
    const additions = () => fields.map(field => field.value.trim()).filter(Boolean);
    apply.disabled = true;
    form.oninput = () => { apply.disabled = !additions().length; };
    form.onsubmit = event => {
      event.preventDefault();
      if (!additions().length) return;
      description.value = [description.value,...additions()].filter(Boolean).join("\n\n");
      description.dispatchEvent(new Event("input",{bubbles:true}));
      dialog.close();
    };
    form.append(actions);
    dialog.append(form);
    dialog.addEventListener("close",() => { dialog.remove(); trigger.focus(); },{once:true});
    document.body.append(dialog);
    dialog.showModal();
  };
}
