import { markSettingsTooltip } from "./control-tooltip.js";
import { capabilityChoices } from "./capability-choices.js";
import { dropdownCaption, dropdownTrigger, buildDropdown, buildLineItemCard, buildStatus, cardActionColumn } from "./style-central.js";
const features = {
  "image-understanding": ["imageHelper", "imageHint"],
  "transcription-asr": ["speechHelper", "speechHint"],
  "image-generation": ["imageMaker", "generationHint"],
  "speculative-acceleration": ["speed", "speedHint"]
};
// Product §5 named addition. Projections only; canonical owners remain server-side.
export function createRoleManagerUi({ createHouseSelect, api, ui, createRightPaneElement,
  createRightPaneAction, refreshButton, onChoosePrimary, requestLayout, getPrimaryIdentity, onLocalExecutionChanged }) {
  if (typeof getPrimaryIdentity !== "function") throw new TypeError("MIRA_ROLE_TARGET_CALLBACK_INVALID");
  const element = createRightPaneElement("section", { tag: "section", className: "mira-stack" });
  element.dataset.localUiRoleManager = "true";
  const content = document.createElement("div");
  content.className = "mira-stack";
  const status = buildStatus({collapse:true});
  let version = 0, snapshot = null, saving = false, targetIdentity = null, pending = null;
  const button = (text, action) => {
    const node = createRightPaneAction(text, {surface:"text"});
    node.addEventListener("click", () => { Promise.resolve().then(() => action(node)).catch(showFailure); });
    return node;
  };
  const showFailure = error => { status.textContent = error?.message || ui("roleManager.unavailable"); };
  const helpers = capabilityChoices({ui,api,createRightPaneElement,createHouseSelect,features,
    current:getPrimaryIdentity,refresh:manual=>refresh(null,manual)});
  let catalogue, timer;
  element.append(content, status);
  async function save(path, body, focusId) {
    if (saving || !element.isConnected) return;
    saving = true; ++version; pending?.abort(); status.textContent = ui("roleManager.saving");
    for (const node of content.querySelectorAll("button,select")) node.disabled = true;
    refreshButton.disabled = true;
    let error;
    try { const finishExecutionChange = path === "/_runtime/acceleration" ? await onLocalExecutionChanged?.() : null; await api(path, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); await finishExecutionChange?.(); await globalThis.__miraMediaCapabilities?.invalidate(); }
    catch (failure) { error = failure; }
    finally { saving = false; refreshButton.disabled = false; }
    await refresh(focusId);
    if (error) showFailure(error);
  }
  function renderRow(row, current, modelIdentity) {
    const section = createRightPaneElement("section", { tag: "section", className: "mira-stack" });
    section.dataset.localUiRole = row.id;
    const primary = row.id === "primary-conversation";
    const label = document.createElement("strong");
    label.className = "mira-card__label local-ui-pane-list-item-label";
    label.textContent = primary ? ui("roleManager.chatModel") : ui("roleManager." + features[row.id][0]);
    label.title = ui("roleManager." + (primary ? "chatScope" : features[row.id][1]));
    const { heading, actions } = buildLineItemCard(createRightPaneElement, label);
    section.append(heading);
    const detail = createRightPaneElement("empty-state", { tag: "p" });
    function note(text) {
      detail.textContent = text;
      if (text) section.append(detail); else detail.remove();
    }
    if (primary) {
      const choose = dropdownTrigger({ menu: "local-ui-model-menu" });
      choose.append(dropdownCaption(row.primary.label || ui("roleManager.noChatModel")));
      markSettingsTooltip(choose, ui("modelProviders.switchHint"));
      choose.addEventListener("click", () => onChoosePrimary(choose));
      actions.append(choose);
    } else if (row.id === "speculative-acceleration") {
      if (!row.acceleration.targetKey || !row.acceleration.selectionDigest) {
        actions.append(createRightPaneElement("meta", {tag:"span", text:ui(row.acceleration.state === "provider_managed" ? "roleManager.byProvider" : "roleManager.needsLocal")}));
        return section;
      }
      if (["automatic_requested","pending","applying","failed","target_only_fallback","unavailable"].includes(row.acceleration.state)) {
        if (row.acceleration.appliedEnabled && row.acceleration.state === "automatic_requested") {
          const active = buildLineItemCard(createRightPaneElement, createRightPaneElement("meta", {tag:"span", text:ui("roleManager.state.engaged")}));
          active.actions.append(createRightPaneElement("meta", {tag:"span", text:current.rows[0].primary.label}));
          section.append(active.heading);
        } else note(ui("roleManager.state." + row.acceleration.state));
      }
      const picker = buildDropdown(createHouseSelect, {label: ui("roleManager.accelerationPolicy")});
      const select = picker.select;
      select.append(new Option([ui("roleManager.automatic"), current.rows[0].primary.label].filter(Boolean).join(" · "), "automatic"), new Option(ui("roleManager.off"), "off"));
      select.value = row.acceleration.requestedEnabled ? "automatic" : "off";
      const retry = row.acceleration.state === "failed" || row.acceleration.state === "target_only_fallback";
      const apply = button(ui("modelProviders.login"), () => {
        const a = row.acceleration;
        return save("/_runtime/acceleration", { targetKey: a.targetKey, expectedSelectionDigest: a.selectionDigest,
          expectedGeneration: a.generation, expectedRevision: a.revision, enabled: select.value === "automatic" }, row.id);
      });
      const changed = () => {
        const enable = select.value === "automatic";
        apply.hidden = enable === row.acceleration.requestedEnabled && !(enable && retry);
        apply.disabled = apply.hidden;
        apply.textContent = ui(enable && retry ? "roleManager.retry" : enable ? "modelProviders.login" : "modelProviders.logout");
      };
      select.addEventListener("change", changed); changed();
      picker.sync();
      actions.append(picker.control, cardActionColumn(apply));
    } else {
      const picker = buildDropdown(createHouseSelect, {label: label.textContent});
      markSettingsTooltip(picker.trigger, ui("modelProviders.switchHint"));
      const select = picker.select;
      if (row.selectedOptionId === null) {
        const unavailable = new Option(ui("roleManager.currentUnavailable"), "");
        unavailable.disabled = true; unavailable.selected = true; select.append(unavailable);
      }
      const automatic = row.id === "transcription-asr" && !row.automaticLabel && row.options.length > 1
        ? ui("roleManager.choose")
        : [ui("roleManager.automatic"), row.automaticLabel || ui("roleManager.noneAvailable")].join(" · ");
      for (const option of row.options) select.append(new Option(option.id === "unassigned" ? automatic : option.label, option.id));
      if (row.selectedOptionId !== null) select.value = row.selectedOptionId;

      const disconnecting = () => select.value === row.selectedOptionId && select.value !== "unassigned" || select.value === "";
      const apply = button(ui("modelProviders.login"), () => {
        if (modelIdentity !== getPrimaryIdentity()) return refresh(row.id);
        const optionId = disconnecting() ? "unassigned" : select.value;
        const review = [current.proposal,...(current.additionalProposals ?? [])].find(item =>
          item?.changed && item.gaps.some(gap=>gap.role === row.id && gap.choices[0].id === optionId));
        if (review) return helpers.offer({...current,proposal:review,additionalProposals:[]},true);
        return save(`/_runtime/roles/${row.id}`,{expectedRevision:current.revision,optionId,
          ...(modelIdentity ? {modelIdentity} : {})},row.id);
      });
      const changed = () => {
        const choice = row.options.find(option => option.id === select.value);
        apply.textContent = ui(disconnecting() || select.value === "unassigned" ? "modelProviders.logout" : "modelProviders.login");
        apply.hidden = select.value === "unassigned" && !row.binding;
        apply.disabled = apply.hidden;
        note(choice?.downloadBytes > 0 && !disconnecting() && !apply.disabled
          ? ui("roleManager.download", { megabytes: Math.ceil(choice.downloadBytes / 1048576) }) : row.binding && row.reason ? ui("roleManager.reason." + row.reason) : "");
      };
      select.addEventListener("change", changed); changed();
      picker.sync();
      actions.append(picker.control, cardActionColumn(apply));
    }
    if (row.id === "image-generation" && current.imagePreferences?.recovery) {
      const invalid = current.imagePreferences.recovery === "invalid";
      const notice = createRightPaneElement("empty-state", {tag:"p", text:ui(invalid ? "roleManager.imageSettingsInvalid" : "roleManager.imageSettingsUnreadable")});
      section.append(notice);
      if (invalid) section.append(button(ui("roleManager.resetImageSettings"), () =>
        save("/_runtime/roles/image-options", {aspectRatio:null, size:null}, row.id)));
    } else if (row.id === "image-generation" && current.imagePreferences && row.status === "ready") {
      const { choices, selected } = current.imagePreferences;
      for (const [key, caption] of [["aspectRatio", "Aspect ratio"], ["size", "Image size"]]) {
        const { heading: card, actions: cell } = buildLineItemCard(createRightPaneElement, caption);
        const field = buildDropdown(createHouseSelect, {label:caption});
        field.select.append(new Option("Model default", ""), ...choices[key].map(value => new Option(value, value)));
        field.select.value = selected[key] || "";
        field.select.addEventListener("change", () => save("/_runtime/roles/image-options",
          {aspectRatio:null, size:null, ...selected, [key]:field.select.value || null}, row.id));
        field.sync(); cell.append(field.control); section.append(card);
      }
    }
    return section;
  }
  async function refresh(focusId, manual = false) {
    clearTimeout(timer);
    if (saving) return;
    const request = ++version, expected = getPrimaryIdentity();
    targetIdentity = expected; pending?.abort();
    const controller = new AbortController(); pending = controller;
    status.textContent = ui("common.loading");
    try {
      const path = expected === null ? "/_runtime/roles" : `/_runtime/roles?model=${encodeURIComponent(expected)}`;
      const value = await api(path, { signal: controller.signal });
      if (request !== version || expected !== getPrimaryIdentity() || controller.signal.aborted) return;
      const ids = ["primary-conversation", "image-understanding", "transcription-asr", "image-generation", "speculative-acceleration"];
      if (value.version !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
          !Array.isArray(value.rows) || value.rows.length !== ids.length || value.rows.some((row, i) => row.id !== ids[i])) {
        throw new Error(ui("roleManager.unavailable"));
      }
      snapshot = value;
      const sections = snapshot.rows.map(row => renderRow(row, snapshot, expected));
      content.replaceChildren(createRightPaneElement("subheading", {text:ui("roleManager.heading")}), ...sections);
      if (snapshot.proposal) content.append(button(ui("roleManager.helpers"), () => refresh(null,true)));
      status.textContent = "";
      if (!focusId) helpers.offer(snapshot,manual);
      if (focusId) [...content.children].find(node => node.dataset.localUiRole === focusId)?.querySelector("button:not(:disabled),select")?.focus();
      requestLayout();
    } catch (error) {
      if (request !== version || expected !== getPrimaryIdentity() || controller.signal.aborted) return;
      snapshot = null; content.replaceChildren(); showFailure(error);
    } finally { if (pending === controller) pending = null; }
  }
  function targetChanged(key) {
    const next = getPrimaryIdentity();
    if (next === targetIdentity && key === catalogue) return;
    const changed = catalogue !== undefined && key !== catalogue;
    catalogue = key;
    clearTimeout(timer);
    if (!changed && next === targetIdentity && pending) return;
    targetIdentity = next; ++version; pending?.abort();
    helpers.forget();
    snapshot = null; content.replaceChildren();
    if (!saving && (next || element.closest("details[open]"))) timer = setTimeout(() => void refresh(),150);
  }
  return Object.freeze({ element, refresh, targetChanged });
}
