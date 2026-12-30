import { turnRoster } from "./conference-models.js";
import { dropdownItem } from "./style-central.js";

export function createReasoningSelector({ api, ui, showAppMessage, menu, trigger, configureMenuSurface, wirePromptPopover, hasConfiguredModel }) {
  const reasoningStorageKey = "local-ui-reasoning-by-model-v1";
  const legacyReasoningStorageKey = "local-ui-reasoning-mode";
  const vendorLevels = Object.freeze({ off: 1, minimal: 1, low: 1, medium: 1, high: 1, xhigh: 1, max: 1 });
  let mode = "medium";
  let personaModels = false;
  let capability = { status: "checking", levels: [], defaultLevel: null, preference: null };
  let capabilityRequest = 0;
  let modelResolution = null;
  let migrationSettledFor = null;
  let migrationInFlight = false;
  let retryTimer = null;
  const reasoningLabels = {
    off: ui("reasoning.fast"), minimal: ui("reasoning.minimal"), low: ui("reasoning.low"),
    medium: ui("reasoning.medium"), high: ui("reasoning.high"), xhigh: ui("reasoning.extraHigh"), max: ui("reasoning.maximum")
  };

  // Legacy residue read. The conversion is the single legacy "fast" ->
  // "off"; anything else is accepted only when it is already a valid vendor
  // token. Residue never rewrites: it is consumed one-way after a committed
  // migration.
  const isVendorLevel = (value) => typeof value === "string" && Object.hasOwn(vendorLevels, value);
  const normalizeLegacy = (value) => (value === "fast" ? "off" : value);
  function v1Map() {
    try {
      const parsed = JSON.parse(localStorage.getItem(reasoningStorageKey) || "");
      if (parsed?.version === 1 && parsed.levels && typeof parsed.levels === "object" && !Array.isArray(parsed.levels)) return parsed.levels;
    } catch {}
    return {};
  }
  function saveV1Map(levels) { localStorage.setItem(reasoningStorageKey, JSON.stringify({ version: 1, levels })); }
  function preferenceKey() {
    const target = modelResolution?.target;
    return target?.provider && target?.model ? `${encodeURIComponent(target.provider)}::${encodeURIComponent(target.model)}` : null;
  }
  const decodeKey = (key) => {
    try {
      const index = key.indexOf("::");
      if (index <= 0) return null;
      const provider = decodeURIComponent(key.slice(0, index));
      const modelId = decodeURIComponent(key.slice(index + 2));
      return provider && modelId ? { provider, modelId } : null;
    } catch { return null; }
  };
  // Residue applicable to the concrete current target: its v1 entry and/or
  // the legacy single. A single with no concrete target waits; residue for
  // other targets never blocks and never fabricates a target.
  function applicableResidue() {
    if (modelResolution?.state !== "ready") return null;
    const target = modelResolution.target;
    if (!target?.provider || !target?.model) return null;
    const key = preferenceKey();
    const levels = v1Map();
    const entry = Object.hasOwn(levels, key) ? normalizeLegacy(String(levels[key])) : null;
    const rawSingle = localStorage.getItem(legacyReasoningStorageKey);
    const single = rawSingle === null ? null : normalizeLegacy(rawSingle);
    if (!isVendorLevel(entry) && !isVendorLevel(single)) return null;
    return Object.freeze({ key, mapEntry: isVendorLevel(entry) ? entry : null, single: isVendorLevel(single) ? single : null });
  }
  function consumeResidue(residue) {
    const levels = v1Map();
    if (residue.key && Object.hasOwn(levels, residue.key)) {
      delete levels[residue.key];
      saveV1Map(levels);
    }
    if (localStorage.getItem(legacyReasoningStorageKey) !== null) localStorage.removeItem(legacyReasoningStorageKey);
  }
  function migrationPending() {
    return Boolean(applicableResidue()) && migrationSettledFor !== modelResolution?.identity;
  }
  async function readCapability(request, confirming = false, retryable = false) {
    if (!modelResolution || modelResolution.state !== "ready") {
      capability = { status: "checking", levels: [], defaultLevel: null, preference: null };
      refreshReasoningControl();
      return;
    }
    let next = null;
    try {
      next = await api(`/_runtime/reasoning-capabilities?model=${encodeURIComponent(modelResolution.identity)}`);
    } catch {
      // A failed confirmation is not a new capability. Keep the last known
      // selection for this target while checking the write once more.
      if (confirming) return false;
    }
    if (request !== capabilityRequest) return;
    if (confirming && (!next || (retryable && next.status !== "ready"))) return false;
    if (next?.status === "ready" && Array.isArray(next.levels) && next.levels.length) {
      const levels = next.levels.filter((level) => isVendorLevel(level));
      if (levels.length) {
        const defaultLevel = isVendorLevel(next.defaultLevel) && levels.includes(next.defaultLevel) ? next.defaultLevel : levels[0];
        capability = { status: "ready", levels, defaultLevel, toggle: next.toggle === true, preference: isVendorLevel(next.preference) ? next.preference : null };
        applyMode();
      } else {
        capability = { status: "checking", levels: [], defaultLevel: null, preference: null };
      }
    } else {
      capability = { status: "checking", levels: [], defaultLevel: null, preference: null };
    }
    refreshReasoningControl();
  }
  // The committed server preference is authority for the display mode; an
  // inert intent outside the available levels falls back to the default law.
  function applyMode() {
    const available = new Set(capability.levels);
    mode = isVendorLevel(capability.preference) && available.has(capability.preference)
      ? capability.preference
      : available.has("medium") ? "medium" : capability.defaultLevel;
  }

  // One migration per (target, residue) observation: the whole valid v1 map
  // plus the legacy single for the concrete target. On success the source is
  // consumed one-way; on failure it is retained and re-read, never re-guessed.
  async function runMigration(request) {
    const residue = applicableResidue();
    if (!residue || migrationSettledFor === modelResolution.identity || migrationInFlight) return;
    migrationInFlight = true;
    try {
      const entries = [];
      const seen = new Set();
      for (const [key, raw] of Object.entries(v1Map())) {
        const decoded = decodeKey(key);
        const level = normalizeLegacy(typeof raw === "string" ? raw : "");
        if (!decoded || !isVendorLevel(level)) continue;
        const id = `${decoded.provider}::${decoded.modelId}`;
        if (seen.has(id)) continue;
        seen.add(id);
        entries.push({ provider: decoded.provider, modelId: decoded.modelId, level });
      }
      const target = modelResolution.target;
      if (!seen.has(`${target.provider}::${target.model}`) && residue.single) {
        entries.push({ provider: target.provider, modelId: target.model, level: residue.single });
      }
      await api(`/_runtime/reasoning-capabilities/migrate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ entries }),
      });
      consumeResidue(residue);
      migrationSettledFor = modelResolution.identity;
    } catch (error) {
      if (request === capabilityRequest) await readCapability(request);
      if (request === capabilityRequest) scheduleRetry();
      return;
    } finally {
      migrationInFlight = false;
    }
    if (request === capabilityRequest) await readCapability(request);
  }
  function scheduleRetry(run = refresh) {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { retryTimer = null; void run(); }, 2000);
  }

  async function refresh() {
    const request = ++capabilityRequest;
    clearTimeout(retryTimer);
    retryTimer = null;
    if (!modelResolution || modelResolution.state !== "ready") {
      capability = { status: "checking", levels: [], defaultLevel: null, preference: null };
      refreshReasoningControl();
      return;
    }
    await readCapability(request);
    if (request !== capabilityRequest) return;
    if (capability.status === "ready" && applicableResidue()) await runMigration(request);
    if (request === capabilityRequest) refreshReasoningControl();
  }

  function refreshReasoningControl() {
    applyControl();
  }
  function levelLabel(level) {
    return capability.toggle && level === "medium" ? ui("reasoning.thinking") : reasoningLabels[level];
  }
  // Match the prompt model picker, including one-turn speaker overrides.
  // The main model's preference and in-flight capability reads stay intact.
  function syncRoster() {
    if (personaModels !== (turnRoster().length > 0)) applyControl();
  }
  function applyControl() {
    personaModels = turnRoster().length > 0;
    if (personaModels) {
      // Keep the last enabled label's intrinsic width even during capability
      // updates. A restored persona chat may not have shown a label yet.
      trigger.dataset.miraPickerReserve ??= trigger.textContent || levelLabel(mode);
      trigger.disabled = true;
      trigger.textContent = "";
      delete trigger.parentElement.dataset.localUiTooltip;
      if (menu.matches(":popover-open")) menu.hidePopover();
      menu.replaceChildren();
      return;
    }
    const available = new Set(capability.levels || []);
    const pending = capability.status === "ready" && migrationPending();
    const modelConfigured = hasConfiguredModel();
    if (capability.status === "ready" && !pending && !available.has(mode)) applyMode();
    trigger.disabled = !modelConfigured || pending || capability.status !== "ready";
    trigger.textContent = !modelConfigured ? "…" : capability.status === "ready" && !pending ? levelLabel(mode) : ui("reasoning.checking");
    if (!trigger.disabled) trigger.dataset.miraPickerReserve = trigger.textContent;
    trigger.parentElement.dataset.localUiTooltip = !modelConfigured ? ui("reasoning.unavailable") : ui("reasoning.change");
    menu.replaceChildren(...((capability.status === "ready" && !pending) ? capability.levels : []).map((level) => {
      const button = dropdownItem(levelLabel(level), { variant: "radio", selected: level === mode, action: () => setReasoningMode(level) });
      button.dataset.reasoning = level;
      return button;
    }));
    configureMenuSurface(menu);
  }
  function positionReasoningMenu() {
    if (!menu.matches(":popover-open")) return;
    const anchor = trigger.getBoundingClientRect();
    const popup = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(innerWidth - popup.width - 8, anchor.left));
    const above = anchor.top - popup.height - 7;
    const top = above >= 8 ? above : Math.min(innerHeight - popup.height - 8, anchor.bottom + 7);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(Math.max(8, top))}px`;
  }
  async function setReasoningMode(next) {
    if (trigger.disabled || capability.status !== "ready" || !capability.levels.includes(next) || (next === capability.preference && !capability.unconfirmed)) return;
    if (menu.matches(":popover-open")) menu.hidePopover();
    const request = ++capabilityRequest;
    capability = { ...capability, unconfirmed: true };
    async function confirm(retry) {
      if (request !== capabilityRequest) return;
      const failed = await readCapability(request, true, retry) === false;
      if (request !== capabilityRequest) return;
      if (failed && retry) return scheduleRetry(() => confirm(false));
      if (failed || capability.preference !== next) await showAppMessage?.(ui("startup.saveFailure"));
    }
    try {
      const response = await api(`/_runtime/reasoning-capabilities?model=${encodeURIComponent(modelResolution.identity)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ level: next }),
      });
      if (request !== capabilityRequest) return;
      if (response?.preference !== next) return confirm(true);
      capability = { ...capability, unconfirmed: false, preference: next };
      applyMode();
    } catch {
      // Read back the exact committed preference, never repeat a write.
      return confirm(true);
    }
    refreshReasoningControl();
  }

  // The prompt popover opens on a timer; a roster change can beat it.
  menu.addEventListener("beforetoggle", event => {
    if (event.newState === "open" && trigger.disabled) event.preventDefault();
  });
  menu.addEventListener("toggle", () => {
    const open = menu.matches(":popover-open");
    trigger.setAttribute("aria-expanded", String(open));
    if (open) positionReasoningMenu();
  });
  wirePromptPopover(trigger, menu, { position: positionReasoningMenu });
  window.addEventListener("resize", positionReasoningMenu);
  refreshReasoningControl();
  function setResolution(next) {
    // A refreshed account catalogue can change efforts without changing the model slug.
    if (modelResolution?.identity === next?.identity && modelResolution?.state === next?.state &&
        modelResolution?.metadata?.connectionRevision === next?.metadata?.connectionRevision) return syncRoster();
    modelResolution = next || null;
    migrationSettledFor = null;
    // Never reveal the previous model's effort while resolving a new target.
    capability = { status: "checking", levels: [], defaultLevel: null, preference: null };
    applyControl();
    void refresh();
  }
  return { refresh, setResolution, syncRoster, currentMode: () => {
    if (migrationPending()) {
      const error = new Error("MIRA_REASONING_MIGRATION_PENDING");
      error.code = "MIRA_REASONING_MIGRATION_PENDING";
      throw error;
    }
    return mode;
  } };
}
