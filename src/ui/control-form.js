export function styleForm(form, {columns = 1} = {}) {
  form.classList.add("mira-form");
  form.classList.toggle("mira-form--two-column", columns === 2);
  for (const group of form.querySelectorAll("fieldset")) group.classList.add("mira-form__group");
  return form;
}

export function buildForm(options) {
  return styleForm(document.createElement("form"), options);
}
