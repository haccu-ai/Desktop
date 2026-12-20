import { styleFieldGroup } from "./control-field.js";
import { headingMarkup } from "./control-heading.js";
import { buildForm, buildButton, buildDialogActions, buildTextField, dropdownField } from "./style-central.js";
import { createAppModal } from "./dialogs.js";
import { palette } from "./persona-replies.js";

export function createColourPicker(ui, onChange) {
  const {control,trigger,label,dot} = dropdownField("colour");
  label.textContent = ui("persona.colour");
  trigger.setAttribute("aria-label",ui("persona.colour"));
  trigger.setAttribute("aria-haspopup","dialog");
  control.dataset.localUiTooltip = ui("persona.colourHelp");
  const input = document.createElement("input");
  input.type = "hidden"; input.name = "colour"; input.value = palette[0];
  control.append(input,trigger);
  function set(next) { input.value = next; dot.style.backgroundColor = next; }
  set(input.value);
  trigger.onclick = () => {
    const dialog = createAppModal("local-ui-colour-picker", {size:"palette"});
    dialog.setAttribute("aria-label",ui("persona.colour"));
    const form = buildForm();
    form.classList.add("mira-dialog__body", "local-ui-model-panel");
    form.innerHTML = `${headingMarkup("panel")}<div class="mira-choice-palette local-ui-swatch-grid"></div>`;
    const heading = form.querySelector("h2"), grid = form.querySelector(".local-ui-swatch-grid");
    heading.textContent = ui("persona.colour");
    const preview = document.createElement("span");
    preview.className = "mira-choice__sample"; heading.append(preview);
    const {row:footer, cancel, confirm} = buildDialogActions(ui("common.cancel"), ui("common.ok"), {submit:true});
    footer.classList.add("mira-dialog-actions--end");
    form.append(footer);
    cancel.onclick = () => dialog.close();
    const channels = [];
    function update() {
      const valid = channels.every(({number}) => number.validity.valid);
      confirm.disabled = !valid;
      if (!valid) return;
      const hex = "#" + channels.map(({number}) => number.valueAsNumber.toString(16).padStart(2,"0")).join("");
      preview.style.backgroundColor = hex;
      preview.dataset.colour = hex;
      for (const square of grid.children) square.setAttribute("aria-pressed",String(square.value === hex));
    }
    function load(hex) {
      channels.forEach(({range,number},i) => { number.value = range.value = String(parseInt(hex.slice(1+i*2,3+i*2),16)); });
      update();
    }
    const names = ui("persona.palette").split("|");
    [...palette,"#ffffff","#dddddd","#ababab","#777777","#444444","#222222",
      "#df7373","#e4a264","#e9cc66","#85bd79","#61b9b1","#689fd4",
      "#aa5067","#cd8054","#c1a451","#56906b","#467f99","#7863ac"].forEach((hex,i) => {
      const square = buildButton("", {variant:"swatch"}); square.value = hex; square.style.backgroundColor = hex;
      square.setAttribute("aria-label",names[i] || hex);
      square.onclick = () => load(hex); grid.append(square);
    });
    for (const name of ["Red","Green","Blue"]) {
      const label = document.createElement("label");
      label.textContent = name;
      const range = document.createElement("input");
      const number = buildTextField({type:"number", label:name});
      range.type = "range"; number.required = true;
      for (const input of [range,number]) { input.min = "0"; input.max = "255"; input.step = "1"; }
      range.setAttribute("aria-label",name+" slider");
      range.oninput = () => { number.value = range.value; update(); };
      number.oninput = () => { if (number.validity.valid) range.value = number.value; update(); };
      const row = document.createElement("div"); styleFieldGroup(row, "range");
      number.id = "local-ui-colour-"+name; label.htmlFor = number.id;
      row.append(label,range,number); footer.before(row); channels.push({number,range});
    }
    form.onsubmit = event => { event.preventDefault(); set(preview.dataset.colour); onChange(); dialog.close(); };
    dialog.addEventListener("close",() => { dialog.remove(); trigger.focus(); },{once:true});
    load(input.value); dialog.append(form); document.body.append(dialog); dialog.showModal();
  };
  return {control,set,get value() { return input.value; }};
}
