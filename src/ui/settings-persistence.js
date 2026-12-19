export function persistStockControl(control) {
  const route = location.hash.match(/^#\/settings\/([^/?#]+)/)?.[1];
  if (!route || ["tools", "import-export"].includes(route)) return;
  if (!control || control.closest?.('dialog[data-local-ui-provider-editor],#local-ui-context-budget-settings,[data-local-ui-settings-preference="true"],#local-ui-hover-tip-settings')) return;
  const key = control.id;
  let value;
  if (!key || key.startsWith("bits-")) return;
  if (control.matches?.('[role="checkbox"]')) value = control.getAttribute("aria-checked") === "true";
  else if (control.matches?.('input[type="checkbox"]')) value = control.checked;
  else if (control.matches?.('input[type="number"]')) {
    if (control.value === "") value = "";
    else {
      value = Number(control.value);
      if (!Number.isFinite(value)) return;
      if (control.step === "1") value = Math.max(Number(control.min) || 1, Math.round(value));
    }
  } else if ("value" in control) value = control.value;
  else return;
  globalThis.__miraBrowserSourceBridge.updateSetting(key, value);
}
