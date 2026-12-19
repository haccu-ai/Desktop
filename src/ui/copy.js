export function createCopy(uiText) {
  function ui(key, variables = {}) {
    let value = uiText;
    for (const segment of key.split(".")) value = value?.[segment];
    if (typeof value !== "string" || !value) throw new Error(`Missing UI text constant: ${key}`);
    return value.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (token, name) => Object.hasOwn(variables, name) ? String(variables[name]) : token);
  }
  function uiHtml(key, variables = {}) {
    return ui(key, variables).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
  }
  return Object.freeze({ ui, uiHtml });
}
