export function styleForm(form, {columns = 1} = {}) {
  form.classList.add("mira-form");
  form.classList.toggle("mira-form--two-column", columns === 2);
  for (const group of form.querySelectorAll("fieldset")) group.classList.add("mira-form__group");
  return form;
}

export function buildForm(options) {
  return styleForm(document.createElement("form"), options);
}

// Creation only: saved records can predate mandatory descriptions.
export function creationFields(form, ui) {
  const errors = new Map();
  function clear(field) {
    const message = errors.get(field);
    if (!message) return;
    message.previousElementSibling.classList.remove("mira-field__required--missing");
    message.remove();
    field.removeAttribute("aria-invalid");
    field.removeAttribute("aria-errormessage");
    errors.delete(field);
  }
  const reset = () => { for (const field of errors.keys()) clear(field); };
  form.addEventListener("reset", reset);
  form.addEventListener("input", ({target}) => {
    if (errors.has(target) && target.value.trim()) clear(target);
  });
  function validate() {
    reset();
    for (const field of form.querySelectorAll("[required]")) {
      if (!field.willValidate || field.value.trim()) continue;
      const mark = field.labels[0].querySelector(".mira-field__required");
      const message = document.createElement("span");
      message.id = form.querySelector("textarea").id + "-" + field.name + "-error";
      message.className = "mira-field__required--missing";
      message.textContent = " " + ui("common.requiredField");
      mark.classList.add(message.className);
      mark.after(message);
      field.setAttribute("aria-invalid", "true");
      field.setAttribute("aria-errormessage", message.id);
      errors.set(field, message);
    }
    errors.keys().next().value?.focus();
    return errors.size === 0;
  }
  return { reset, validate };
}
