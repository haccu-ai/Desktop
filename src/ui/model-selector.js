import { generationStopButton } from "./response-view.js";
import { createModelReview } from "./model-review.js";
import { catalogueChoices, modelPickerStatus, connectModelCatalogue } from "./conference-models.js";
import { createModelLoadingDialog } from "./model-loading.js";
import { createModelMenu } from "./model-menu.js";
function qualifiedTarget(identity) {
  if (typeof identity !== "string" || identity.length > 1024 || !identity.startsWith("mt1.")) return false;
  const payload = identity.slice(4);
  if (!/^[A-Za-z0-9_-]+$/.test(payload) || payload.length % 4 === 1) return false;
  try {
    const padded = payload.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - payload.length % 4) % 4);
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(padded), (character) => character.charCodeAt(0)));
    const record = JSON.parse(decoded);
    const hosted = record && typeof record === "object" && !Array.isArray(record) && Object.keys(record).join(",") === "v,k,p,m"
      && record.v === 1 && record.k === "h" && [record.p, record.m].every((value) => typeof value === "string" && value === value.normalize("NFKC").trim() && value.length > 0 && [...value].length <= 256 && !value.includes("\0"));
    const local = record && typeof record === "object" && !Array.isArray(record) && Object.keys(record).join(",") === "v,k,d"
      && record.v === 1 && record.k === "l" && /^[0-9a-f]{64}$/.test(record.d);
    if (!hosted && !local) return false;
    const canonical = JSON.stringify(hosted ? { v: 1, k: "h", p: record.p, m: record.m } : { v: 1, k: "l", d: record.d });
    const bytes = new TextEncoder().encode(canonical);
    let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte);
    return `mt1.${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")}` === identity ? record : null;
  } catch { return false; }
}

const isCanonicalQualifiedIdentity = identity => Boolean(qualifiedTarget(identity));
const isLocalIdentity = identity => isCanonicalQualifiedIdentity(identity) && JSON.parse(atob(identity.slice(4).replace(/-/g, "+").replace(/_/g, "/"))).k === "l";

export function resolveLocalExecutionBinding(identity, { bindings, file, selectableByIdentity }) {
  if (!isLocalIdentity(identity) || typeof file !== "string") return null;
  const rebound = bindings.get(identity);
  if (rebound?.file !== file || !isLocalIdentity(rebound.identity)) return null;
  const row = selectableByIdentity.get(rebound.identity);
  return row?.identity === rebound.identity && row.target?.provider === "local-runtime" ? row : null;
}

export function resolveThreadModel({ activeId, messages, mountedExplicitIdentity, selectableByIdentity, draftDefaultIdentity, rebind }) {
  const selectable = selectableByIdentity instanceof Map ? selectableByIdentity : new Map();
  const unavailable = (reason) => ({ state: "unconfigured", identity: null, target: null, metadata: null, reason });
  const ready = (identity) => {
    const record = selectable.get(identity);
    return record ? { state: "ready", identity, target: record.target, metadata: record.metadata } : null;
  };
  const fallback = reason => ready(draftDefaultIdentity) || unavailable(reason);
  if (mountedExplicitIdentity && selectable.has(mountedExplicitIdentity)) return ready(mountedExplicitIdentity);
  if (!activeId) return ready(draftDefaultIdentity) || unavailable("absent");
  for (const message of Array.isArray(messages) ? [...messages].reverse() : []) {
    if (message?.role !== "assistant" || !message.model) continue;
    const identity = String(message.model);
    if (!identity.startsWith("mt1.")) return fallback("plain");
    if (!isCanonicalQualifiedIdentity(identity)) return fallback("malformed");
    return ready(identity) || ready(rebind?.(identity)) || fallback("unavailable");
  }
  return Array.isArray(messages) ? fallback("absent") : unavailable("absent");
}

export function createModelSelector({
  api, ui, uiHtml, productName, createHouseSelect, createAppModal, configureMenuSurface,
  clearPersonaSelection, chooseHostedModel, fixedProviderMenuLabels, openModelProvidersSettings,
  showModelSetupRequiredMessage, showAppMessage, onModelStateChanged, onLocalSelectionReady, onModelReady, onBootstrapProgress = () => {}
}) {
  let activeModelFullName = "";
  let activeModelContext = 0;
  let modelGenerationDefaults = {};
  let modelModalities = { vision: false, audio: false, video: false };
  const responseModelNames = new Set();
  let runtimeInfo = null;
  let selectableByIdentity = new Map(), capabilityKey = "";
  let draftDefaultIdentity = null;
  const draftPreferenceKey = "mira.draftModelIdentity.v1";
  let draftPreference;
  function readDraftPreference() {
    try { return localStorage.getItem(draftPreferenceKey) ?? draftPreference; } catch { return draftPreference; }
  }
  function saveDraftPreference(value) {
    draftPreference = value;
    try {
      if (value) localStorage.setItem(draftPreferenceKey, value);
      else localStorage.removeItem(draftPreferenceKey);
    } catch { /* Keep the preference for this session. */ }
  }
  function rememberDraftDefault(identity) {
    draftDefaultIdentity = identity;
    saveDraftPreference(identity);
  }
  let draftModelLease = null;
  let mountedExplicitIdentity = null;
  const pendingModelKey = id => "mira.pendingChatModel." + id;
  // An imported thread has no qualified reply yet. Keep the user's choice
  // across browser restarts until a reply records it in the transcript.
  function pendingThreadChoice(id, value) {
    const key = pendingModelKey(id);
    try {
      if (value === undefined) return localStorage.getItem(key);
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch { return null; } // In-memory selection still works without storage.
  }
  function rememberMountedChoice(identity) {
    mountedExplicitIdentity = identity;
    if (resolvedActiveId) pendingThreadChoice(resolvedActiveId, identity);
  }
  // UI remount receipts only: preferences and executable authority stay with
  // their server owners. Keep exact known transitions across Settings navigation.
  const executionBindingsKey = "mira.localExecutionBindings.v1";
  let executionBindings = new Map();
  try {
    const stored = JSON.parse(sessionStorage.getItem(executionBindingsKey) || "null");
    if (stored?.v === 1 && Array.isArray(stored.bindings) && stored.bindings.length <= 64)
      executionBindings = new Map(stored.bindings.filter(row => Array.isArray(row) && row.length === 2 && isLocalIdentity(row[0]) && isLocalIdentity(row[1]?.identity) && typeof row[1]?.file === "string"));
  } catch { /* Invalid UI receipts cannot create a selectable target. */ }
  function rememberExecutionBinding(identity, nextIdentity, file) {
    for (const [key, value] of executionBindings) if (value.file === file && value.identity === identity) {
      if (key === nextIdentity) executionBindings.delete(key);
      else executionBindings.set(key, { identity: nextIdentity, file });
    }
    executionBindings.set(identity, { identity: nextIdentity, file });
    while (executionBindings.size > 64) executionBindings.delete(executionBindings.keys().next().value);
    try { sessionStorage.setItem(executionBindingsKey, JSON.stringify({ v: 1, bindings: [...executionBindings] })); } catch { /* Current mounted binding remains usable. */ }
  }
  let pendingLocalChoice = null;
  let resolved = { state: "unconfigured", identity: null, target: null, metadata: null, reason: "absent" };
  let resolvedActiveId = "";

  const { modelMenu, modelSubmenu, openModelMenu, openModelProvidersPage, trigger: modelMenuTriggerElement } = createModelMenu({
    ui, configureMenuSurface, clearPersonaSelection, fixedProviderMenuLabels, openModelProvidersSettings,
    refreshTargets, selectableRecords: () => selectableByIdentity.values(), currentResolution: () => resolved,
    runtimeInfo: () => runtimeInfo, activeConversationId: () => resolvedActiveId,
    chooseTarget, compactModelName, browseForModel, usePrimaryModel
  });
  const { modelDialog, describe } = createModelReview({ createAppModal, ui, uiHtml, createHouseSelect, formatGiB });
  const { modelLoading, hideLoadingDialog, showLoadingDialog, renderModelLoading, monitorModelLoad } = createModelLoadingDialog({
    api, ui, uiHtml, createAppModal, modelFullName, activeModelName: () => activeModelFullName,
    onLoadReady: async (current) => {
      if (current.error && pendingLocalChoice?.persona) pendingLocalChoice = null;
      setActiveModel({ modelId: current.file || activeModelFullName, contextWindow: current.context }, { notify: false });
      await completeLocalSelection();
    }
  });

  function formatGiB(bytes) { return `${(Number(bytes || 0) / 1073741824).toFixed(1)} GiB`; }
  function modelFullName(value) { return String(value || ui("model.generic")).split(/[\\/]/).pop().replace(/\.gguf$/i, "").trim() || ui("model.generic"); }
  function compactModelName(value) {
    const readable = modelFullName(value).replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
    const familyMatch = readable.match(/\b(Qwen)\s*([0-9]+(?:\.[0-9]+)?)/i);
    const sizes = [...readable.matchAll(/\b(A?\d+(?:\.\d+)?B)\b/gi)].map((match) => match[1].toUpperCase());
    if (familyMatch && sizes.length) {
      const total = sizes.find((size) => !size.startsWith("A"));
      const active = sizes.find((size) => size.startsWith("A"));
      return `${familyMatch[1][0].toUpperCase()}${familyMatch[1].slice(1).toLowerCase()} ${familyMatch[2]}${total ? ` ${total}` : ""}${active ? `-${active}` : ""}`;
    }
    return readable.split(/\s+(?=Q\d|IQ\d|F\d|uncensored|abliterated|aggressive)/i)[0].slice(0, 34) || ui("model.generic");
  }
  const pickerStatus = () => modelPickerStatus(resolved, runtimeInfo, hasConfiguredModel());
  function hasConfiguredModel() { return resolved.state === "ready" && (resolved.target?.provider !== "local-runtime" || runtimeInfo?.model?.state === "ready"); }
  function unresolved(reason) { return { state: "unconfigured", identity: null, target: null, metadata: null, reason }; }
  function ready(identity) {
    const record = selectableByIdentity.get(identity);
    return record ? { state: "ready", identity, target: record.target, metadata: record.metadata } : null;
  }
  function armDraftModelLease(identity = draftDefaultIdentity) {
    if (resolvedActiveId) { draftModelLease = null; return null; }
    // Argless (default) calls must not clobber an existing valid lease (e.g. a hosted selection).
    if (identity === draftDefaultIdentity && draftModelLease && ready(draftModelLease.identity)) return draftModelLease;
    if (!ready(identity)) { draftModelLease = null; return null; }
    draftModelLease = { identity, boundConversationId: null };
    return draftModelLease;
  }
  function updateDraftModelLease(identity) {
    if (!draftModelLease) return null;
    if (!ready(identity)) {
      draftModelLease = null;
      return null;
    }
    draftModelLease = { identity, boundConversationId: draftModelLease.boundConversationId };
    return draftModelLease;
  }
  function clearDraftModelLease() { draftModelLease = null; }
  function resolveComposerModel(activeConversationId, messages) {
    const activeId = String(activeConversationId || "");
    if (mountedExplicitIdentity && selectableByIdentity.has(mountedExplicitIdentity)) return ready(mountedExplicitIdentity);
    // A pending local choice is not consent to use the hosted default.
    if (activeId && activeId === resolvedActiveId && isLocalIdentity(mountedExplicitIdentity)) {
      const binding = resolveLocalExecutionBinding(mountedExplicitIdentity, {
        bindings:executionBindings, file:runtimeInfo?.model?.file, selectableByIdentity
      });
      if (!binding) return {state:"unconfigured", identity:null, target:null, metadata:null, reason:"unavailable"};
      rememberMountedChoice(binding.identity);
      return ready(binding.identity);
    }
    if (activeId && Array.isArray(messages) && messages.length) {
      // Only a selected conversational model or the runtime default may
      // replace unavailable history, never an inferred first cloud entry.
      const preferred = readDraftPreference();
      const fallback = preferred === draftDefaultIdentity ? preferred : runtimeInfo?.modelTargets?.draftDefaultIdentity;
      const result = resolveThreadModel({
        activeId, messages, selectableByIdentity, draftDefaultIdentity:fallback,
        rebind: identity => resolveLocalExecutionBinding(identity, {
          bindings:executionBindings, file:runtimeInfo?.model?.file, selectableByIdentity
        })?.identity
      });
      if (draftModelLease?.boundConversationId === activeId) clearDraftModelLease();
      return result;
    }
    const leased = ready(draftModelLease?.identity);
    if (draftModelLease && !leased) clearDraftModelLease();
    if (leased) {
      if (!activeId) return leased;
      if (draftModelLease.boundConversationId === null) {
        draftModelLease = { ...draftModelLease, boundConversationId: activeId };
        return leased;
      }
      if (draftModelLease.boundConversationId === activeId) return leased;
    }
    if (!activeId) {
      const defaultModel = ready(draftDefaultIdentity);
      if (defaultModel) {
        armDraftModelLease(draftDefaultIdentity);
        return defaultModel;
      }
    }
    if (activeId && Array.isArray(messages) && !messages.length) {
      const preferred = ready(draftDefaultIdentity);
      if (preferred && (preferred.target.provider !== "local-runtime" || runtimeInfo?.model?.state === "ready")) return preferred;
    }
    return unresolved("absent");
  }
  async function refreshTargets(connectedProvider) {
    const catalogue = await api("/_runtime/models");
    const next = new Map();
    for (const record of catalogue?.modelTargets?.items || []) {
      if (!record || !isCanonicalQualifiedIdentity(record.identity) || next.has(record.identity)) throw new Error("Invalid model target catalogue");
      if (typeof record.target?.provider !== "string" || typeof record.target?.model !== "string" || !record.metadata || typeof record.metadata.id !== "string") throw new Error("Invalid model target catalogue");
      next.set(record.identity, record);
    }
    capabilityKey = JSON.stringify([catalogue?.modelTargets?.connectionRevisions,
      [...next.values()].map(row=>[row.identity,row.metadata.connectionRevision,row.metadata.input,row.audio])]);
    selectableByIdentity = next;
    draftDefaultIdentity = next.has(catalogue?.modelTargets?.draftDefaultIdentity) ? catalogue.modelTargets.draftDefaultIdentity : null;
    const hosted = [...next.values()].filter(row => row.target.provider !== "local-runtime");
    if (connectedProvider && hosted.some(row => row.target.provider === connectedProvider) && ready(readDraftPreference())?.target.provider !== connectedProvider)
      saveDraftPreference(`provider:${connectedProvider}`);
    const preferred = readDraftPreference();
    const pendingProvider = preferred?.startsWith("provider:") ? preferred.slice(9) : null;
    const connected = pendingProvider && hosted.find(row => row.target.provider === pendingProvider);
    if (connected) {
      applyProviderChoice(connected.identity);
    } else if (!pendingProvider) {
      const soleProvider = hosted.every(row => row.target.provider === hosted[0].target.provider);
      draftDefaultIdentity = next.get(preferred)?.identity ?? draftDefaultIdentity ?? (soleProvider ? hosted[0]?.identity : null) ?? null;
    }
    runtimeInfo = catalogue;
    return catalogue;
  }
  function reconcile({ activeId = "", messages = null } = {}) {
    const activeChanged = activeId !== resolvedActiveId;
    if (activeChanged) { resolvedActiveId = activeId; mountedExplicitIdentity = activeId ? pendingThreadChoice(activeId) : null; }
    if (mountedExplicitIdentity || messages !== null || activeChanged || !activeId) resolved = resolveComposerModel(activeId, messages);
    // Once history has resolved, a stale pending choice must not force the
    // next layout to discard that result while it has no message snapshot.
    if (Array.isArray(messages) && resolved.state === "ready" && mountedExplicitIdentity && !selectableByIdentity.has(mountedExplicitIdentity)) clearMountedIdentity();
    if (resolved.state === "ready") {
      const modelId = resolved.target?.provider === "local-runtime"
        ? runtimeInfo?.status?.file || runtimeInfo?.model?.file || resolved.metadata.name || resolved.metadata.id
        : resolved.target?.model || resolved.metadata.name || resolved.metadata.id;
      setActiveModel({ modelId, contextWindow: resolved.metadata.contextWindow }, { notify: false });
    }
    else { activeModelFullName = ""; activeModelContext = 0; }
    onModelStateChanged();
    return resolved;
  }
  // Execution-only changes create a fresh canonical target. Rebind only the
  // same explicitly selected local file; never substitute another model/provider.
  function prepareLocalExecutionChange() {
    const before = resolved, file = runtimeInfo?.model?.file, activeId = resolvedActiveId;
    if (before.state !== "ready" || before.target?.provider !== "local-runtime" || !file) return async () => {};
    return async () => {
      const catalogue = await refreshTargets();
      if (resolvedActiveId !== activeId || catalogue?.model?.file !== file || catalogue.model.state !== "ready") return;
      if (resolved.state === "ready" && resolved.identity !== before.identity) return;
      const local = [...selectableByIdentity.values()].filter(row => row.target.provider === "local-runtime");
      if (local.length !== 1 || local[0].identity === before.identity) return;
      rememberExecutionBinding(before.identity, local[0].identity, file);
      if (activeId) {
        if (pendingThreadChoice(activeId) === before.identity) rememberMountedChoice(local[0].identity);
        else mountedExplicitIdentity = local[0].identity;
      }
      else if (draftModelLease) updateDraftModelLease(local[0].identity);
      else armDraftModelLease(local[0].identity);
      reconcile({ activeId });
    };
  }
  async function refreshLocalExecutionBinding() { await prepareLocalExecutionChange()(); }
  async function chooseTarget(profileId, modelId) {
    const identity = [...selectableByIdentity.values()].find((record) => record.target.provider === profileId && record.target.model === modelId)?.identity;
    if (resolvedActiveId) {
      if (!identity) throw new Error("The selected model is unavailable.");
      rememberMountedChoice(identity);
      if (modelMenuTriggerElement()?.closest("[data-local-ui-role-manager]")) rememberDraftDefault(identity);
      reconcile({ activeId: resolvedActiveId, messages: null });
      return;
    }
    if (profileId === "local-runtime") {
      if (!identity) throw new Error("The selected model is unavailable.");
      await refreshTargets();
      if (!ready(identity)) throw new Error("The selected model is unavailable.");
    } else {
      await chooseHostedModel(profileId, modelId);
      await refreshTargets();
    }
    rememberDraftDefault(identity);
    if (draftModelLease) updateDraftModelLease(identity);
    else armDraftModelLease(identity);
    reconcile();
  }
  // Only a verified same-file execution change can stand for the submitted choice.
  const sameChoice = (value, identity) => value === identity ||
    Boolean(value) && executionBindings.get(identity)?.identity === value;
  function holdsChoice(identity) { return sameChoice(mountedExplicitIdentity, identity); }
  function clearMountedIdentity(identity = null, id = resolvedActiveId) {
    if (id && (!identity || sameChoice(pendingThreadChoice(id), identity))) pendingThreadChoice(id, null);
    if (id === resolvedActiveId && (!identity || holdsChoice(identity))) mountedExplicitIdentity = null;
  }
  function mountedIdentity() { return mountedExplicitIdentity; }
  function choiceChat() {
    return (location.hash.startsWith("#/settings") && sessionStorage.getItem("mira.settingsChat")) || resolvedActiveId;
  }
  function applyProviderChoice(identity, chatId = choiceChat()) {
    pendingLocalChoice = null;
    rememberDraftDefault(identity);
    if (chatId) pendingThreadChoice(chatId, identity);
    if (chatId && chatId === resolvedActiveId) mountedExplicitIdentity = identity;
    if (draftModelLease) updateDraftModelLease(identity);
    else armDraftModelLease(identity);
    reconcile({activeId:resolvedActiveId});
  }
  function bindingInfo(identity, profiles) {
    const record = qualifiedTarget(identity);
    const provider = record?.k === "l" ? "local-runtime" : record?.p;
    const source = bindingInfoForProvider(provider, profiles) || provider;
    const model = record?.m || selectableByIdentity.get(identity)?.metadata?.name;
    return { provider, model:record?.m, label:[source, model].filter(Boolean).join(" / ") };
  }
  // Missing compatible targets are absent from the selectable catalogue.
  // Share one read per batch; update only the text node created for this render.
  let pendingProfiles, pendingRemembered;
  function describeBinding(element, identity) {
    const {provider,label} = bindingInfo(identity);
    const caption = document.createTextNode(label);
    element.replaceChildren(caption);
    if (provider === "local-runtime") {
      pendingRemembered ??= api("/_runtime/models/remembered").catch(() => []).finally(() => { pendingRemembered = null; });
      pendingRemembered.then(rows => {
        const match = rows.find(row => row.identity === identity);
        if (match && caption.parentNode === element) caption.data = bindingInfoForProvider(provider) + " / " + match.name;
      });
      return;
    }
    if (!provider?.startsWith("mira-compatible-")) return;
    pendingProfiles ??= api("/_runtime/models/providers").then(state => state.compatible)
      .catch(() => []).finally(() => { pendingProfiles = null; });
    pendingProfiles.then(profiles => {
      if (caption.parentNode === element) caption.data = bindingInfo(identity, profiles).label;
    });
  }
  function bindingInfoForProvider(provider, profiles = []) {
    if (provider?.startsWith("mira-compatible-")) {
      const name = profiles.find(row => row.id === provider)?.name;
      const key = provider.slice("mira-compatible-".length);
      if (!name) return ui("modelProviders.compatible") + " · " + key;
      const same = profiles.filter(row => row.name.toLowerCase() === name.toLowerCase());
      if (same.length === 1) return name;
      const prefix = key.slice(0, 8);
      const ambiguous = same.some(row => row.id !== provider && row.id.startsWith("mira-compatible-" + prefix));
      return name + " · " + (ambiguous ? key : prefix);
    }
    const labels = fixedProviderMenuLabels();
    const key = Object.hasOwn(labels,provider) ? labels[provider] : provider === "local-runtime" ? "modelProviders.local" : null;
    return key ? ui(key.replace(/Menu$/, "")) : "";
  }
  async function completeLocalSelection() {
    await refreshTargets();
    const local = [...selectableByIdentity.values()].filter((record) => record.target.provider === "local-runtime");
    if (pendingLocalChoice?.persona && local.length === 1 && runtimeInfo.model?.file === pendingLocalChoice.file)
      pendingLocalChoice.persona.choice = {identity:local[0].identity};
    else if (pendingLocalChoice && !pendingLocalChoice.persona && local.length === 1 && runtimeInfo.model?.file === pendingLocalChoice.file)
      applyProviderChoice(local[0].identity,pendingLocalChoice.chatId);
    pendingLocalChoice = null;
    onLocalSelectionReady?.();
    onModelReady();
  }
  function needsInitialModel() {
    return runtimeInfo?.model?.state === "unconfigured" && selectableByIdentity.size === 0;
  }
  async function showModelSetupRequired() {
    try { await refreshTargets(); }
    catch { renderModelLoading({state:"error",error:ui("model.statusUnavailable")}); return; }
    if (runtimeInfo?.model?.state === "loading") {
      renderModelLoading(runtimeInfo.model);
      void monitorModelLoad({onUnconfigured: model => {
        runtimeInfo = {...runtimeInfo, model};
        if (!hasConfiguredModel()) void showModelSetupRequiredMessage();
      }});
      return;
    }
    const trigger = [...document.querySelectorAll('form.conversation-chat-form [data-local-ui-model-picker="true"]')]
      .find(button => button.getClientRects().length > 0);
    if (selectableByIdentity.size && trigger) return openModelMenu(trigger);
    if (runtimeInfo?.model?.state === "error" || selectableByIdentity.size) {
      renderModelLoading({state:"error",error:ui("model.statusUnavailable")}); return;
    }
    return showModelSetupRequiredMessage();
  }
  function setActiveModel({ modelId, contextWindow } = {}, { notify = true } = {}) {
    activeModelFullName = modelFullName(modelId || activeModelFullName);
    if (activeModelFullName) responseModelNames.add(activeModelFullName);
    activeModelContext = Number(contextWindow || activeModelContext || 0);
    if (notify) onModelStateChanged();
  }
  let startupRestore;
  async function needsRestoreChoice(graphicsDecision) {
    const failed = await startupRestore;
    const deferred = graphicsDecision === "deferred" && runtimeInfo?.model?.state === "unconfigured";
    if ((!deferred && failed !== "restore-failed") || hasConfiguredModel()) return false;
    const preferred = ready(draftDefaultIdentity);
    return !preferred || preferred.target.provider === "local-runtime";
  }
  async function hydrate() {
    try { runtimeInfo = await api("/_runtime/health"); }
    catch (error) { console.warn(`${productName} runtime status unavailable`, error); }
    finally { onBootstrapProgress("runtime-health"); }
    try {
      const props = await api("/props");
      modelModalities = { ...modelModalities, ...(props.modalities || {}) };
      modelGenerationDefaults = { ...(props.default_generation_settings?.params || {}) };
      if (props.model_alias) responseModelNames.add(String(props.model_alias));
      if (props.model_path) responseModelNames.add(String(props.model_path).split(/[\\/]/).pop());
      const hostedModel = runtimeInfo?.activeModel?.effective?.kind === "hosted";
      const localModelReady = runtimeInfo?.model?.state === "ready";
      if (hostedModel) setActiveModel({ modelId: runtimeInfo.activeModel.effective.modelId, contextWindow: runtimeInfo?.activeModel?.metadata?.contextWindow }, { notify: false });
      else if (localModelReady) setActiveModel({ modelId: runtimeInfo?.model?.file || props.model_path || props.model_alias, contextWindow: runtimeInfo?.model?.context }, { notify: false });
    } catch {}
    finally { onBootstrapProgress("runtime-props"); }
    // D4 (E19) — capture the health state before refreshTargets replaces runtimeInfo with the target catalogue.
    const hydratedActiveModel = runtimeInfo?.activeModel ?? null;
    try { await refreshTargets(); } catch {}
    finally { onBootstrapProgress("model-targets"); }
    // D4 (E19) — the incarnation-scoped hosted selection survives a reload: re-arm the composer resolution from the runtime state.
    try { const effective = hydratedActiveModel?.effective; if (effective?.kind === "hosted" && effective.profileId && effective.modelId) { const record = [...selectableByIdentity.values()].find((row) => row.target?.provider === effective.profileId && row.target?.model === effective.modelId); if (record?.identity) { if (resolvedActiveId) mountedExplicitIdentity ||= record.identity; else if (draftModelLease) updateDraftModelLease(record.identity); else armDraftModelLease(record.identity); } } } catch {}
    const preferred = selectableByIdentity.get(draftDefaultIdentity);
    if (runtimeInfo?.model?.state === "loading" && hydratedActiveModel?.effective?.kind !== "hosted" &&
        (runtimeInfo.model.startup || !preferred || preferred.target.provider === "local-runtime")) {
      renderModelLoading(runtimeInfo.model);
      startupRestore = monitorModelLoad({startup:true});
    } else if (runtimeInfo?.model?.state === "error" && hydratedActiveModel?.effective?.kind !== "hosted") {
      startupRestore = "restore-failed";
    }
    return runtimeInfo;
  }

  let pendingModel = null;
  const modelContext = modelDialog.querySelector(".local-ui-model-context");
  const modelUse = modelDialog.querySelector(".local-ui-model-use");
  const selectedProfileForAuto = profiles => profiles.find(p => p.id === "long" && !p.limitedReply && p.available) ?? profiles.filter(p => !p.limitedReply && p.available).sort((a,b) => b.context - a.context)[0];
  function selectedProfile() {
    const profiles = pendingModel?.profiles.filter(item => !item.limitedReply) || [];
    if (modelContext.value !== "auto") return profiles.find(item => item.id === modelContext.value && item.available);
    return selectedProfileForAuto(profiles);
  }
  function updateModelAssessment() {
    const profile = selectedProfile();
    modelUse.disabled = modelUse.hasAttribute("aria-busy") || !profile?.available;
    modelDialog.querySelector(".local-ui-model-context-note").textContent = !profile && pendingModel?.profiles.some(item => item.limitedReply) ? ui("model.limitedReply") : "";
    if (pendingModel) describe(pendingModel, profile?.context, compactModelName(pendingModel.name || pendingModel.file));
  }
  function configureLocalModel(model) {
    pendingModel = model;
    if (!pendingModel || pendingModel.error) throw new Error(pendingModel?.error || `${productName} could not inspect that GGUF model.`);
    // Preserve the original profile ids for selection leases, but show each
    // distinct context once. A fractional K must not round up to a larger offer.
    const choices = new Map();
    for (const profile of pendingModel.profiles) {
      if (profile.id === "long" || !profile.available || profile.limitedReply) continue;
      const prior = choices.get(profile.context);
      if (!prior) choices.set(profile.context, profile);
    }
    const ceiling = selectedProfileForAuto(pendingModel.profiles);
    modelContext.replaceChildren(new Option(ui("model.autoContext") + (ceiling ? ` (${ceiling.context.toLocaleString()})` : ""), "auto"), ...[...choices.values()].sort((a,b) => b.context - a.context).map(profile => {
      const option = new Option(`${profile.context / 1024}K`, profile.id);
      option.disabled = !profile.available;
      return option;
    }));
    modelContext.value = "auto";
    modelDialog.querySelector(".local-ui-model-error").textContent = "";
    updateModelAssessment(); modelDialog.showModal(); modelContext.localUiHouseSelectAdapter?.sync();
  }
  let personaBrowse = null;
  async function choosePersonaLocal(trigger, id) {
    if (personaBrowse || modelDialog.open || modelLoading.open) return null;
    const request = {};
    personaBrowse = request;
    try {
      await browseForModel(trigger,id);
      while (modelDialog.open) {
        await new Promise(resolve => modelDialog.addEventListener("close",resolve,{once:true}));
        await request.admission;
      }
      await request.loading;
      if (modelLoading.open) await new Promise(resolve => modelLoading.addEventListener("close",resolve,{once:true}));
      return request.choice || null;
    } finally { personaBrowse = null; }
  }
  let setupReview = false;
  async function browseForModel(trigger, rememberedId) {
    const setup = !trigger && !rememberedId && !personaBrowse && !hasConfiguredModel();
    if (trigger) trigger.disabled = true;
    try {
      // Local pipes cover submission; the host still owns detached replies after reload.
      if (generationStopButton() || globalThis.__miraReplyHistory?.generating() || (await api("/_runtime/health")).replyActive) return showAppMessage(ui("model.finishResponse"));
      const headers = rememberedId ? {"x-mira-remembered-model": rememberedId} : {};
      if(!personaBrowse && (trigger || !rememberedId)) headers["x-mira-gpu-review"]="1";
      const result = await api("/_runtime/models/browse", { method:"POST", headers });
      if (result.cancelled) return setup && !hasConfiguredModel() ? openModelProvidersPage() : undefined;
      if (result.rememberedProfile) await loadLocalModel(result.file, result.rememberedProfile);
      else {
        configureLocalModel(result.catalogue.models.find(item => item.file === result.file));
        setupReview = setup;
        if (Object.hasOwn(result, "rememberedProfile")) modelDialog.querySelector(".local-ui-model-error").textContent = ui("model.reviewContext");
      }
    }
    catch (error) {
      // Persona reconnect already owns its local picker and provider list.
      if (!personaBrowse && ["LOCAL_MODEL_MEMORY_INSUFFICIENT","LOCAL_MODEL_TOO_LARGE"].includes(error.code)) await showModelSetupRequiredMessage(error.code);
      else await showAppMessage(error.message);
    }
    finally { if (trigger) trigger.disabled = false; }
  }
  modelContext.addEventListener("change", updateModelAssessment);
  const submittingPersona = () => personaBrowse && modelUse.hasAttribute("aria-busy");
  function cancelReview() {
    if (submittingPersona()) return;
    modelDialog.close();
    if (setupReview && !personaBrowse && !hasConfiguredModel() && !modelUse.hasAttribute("aria-busy")) openModelProvidersPage();
  }
  modelDialog.addEventListener("cancel", event => { event.preventDefault(); cancelReview(); });
  for (const button of modelDialog.querySelectorAll(".local-ui-model-close,.local-ui-model-cancel"))
    button.addEventListener("click", cancelReview);
  async function loadLocalModel(file, profile) {
    const chatId = choiceChat(), request = personaBrowse;
    const result = await api("/_runtime/models/select", {
      method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({file, profile})
    });
    pendingLocalChoice = {chatId, persona:request, file:result.selection.local?.file || result.selection.file};
    if (!request && modelDialog.open) modelDialog.close();
    setActiveModel({modelId: result.selection.local?.file || result.selection.file});
    if (result.loadRequired) renderModelLoading(result.model);
    const loading = result.loadRequired ? monitorModelLoad() : completeLocalSelection();
    if (request) {
      request.loading = loading;
      if (modelDialog.open) modelDialog.close();
    }
    if (!result.loadRequired) { hideLoadingDialog(); await loading; }
  }
  modelUse.addEventListener("click", async () => {
    const profile = selectedProfile();
    if (!profile || modelUse.disabled) return;
    modelContext.disabled = modelUse.disabled = true;
    modelContext.localUiHouseSelectAdapter?.sync();
    modelUse.setAttribute("aria-busy","true");
    modelDialog.close();
    renderModelLoading({state:"loading",file:pendingModel.file});
    const error = modelDialog.querySelector(".local-ui-model-error");
    error.textContent = "";
    const admission = loadLocalModel(pendingModel.file, profile.id).catch(reason => {
      hideLoadingDialog();
      error.textContent = reason.message;
      if (!modelDialog.open) modelDialog.showModal();
    });
    if (personaBrowse) personaBrowse.admission = admission;
    try { await admission; }
    finally {
      modelUse.removeAttribute("aria-busy");
      modelContext.disabled = false;
      modelContext.localUiHouseSelectAdapter?.sync();
      updateModelAssessment();
    }
  });
  // D4 (E19) — hosted selection from the providers pane arms the canonical identity for composer resolution (no re-POST; the pane already admitted it).
  async function onHostedSelectionChanged({ profileId, modelId, connectedProvider, disconnectedProvider, catalogueChanged } = {}) {
    if (connectedProvider || disconnectedProvider || catalogueChanged) {
      if (disconnectedProvider && readDraftPreference() === `provider:${disconnectedProvider}`) saveDraftPreference(null);
      await refreshTargets(connectedProvider);
      if (connectedProvider && ready(draftDefaultIdentity)?.target.provider === connectedProvider) {
        applyProviderChoice(draftDefaultIdentity);
      } else if (!resolvedActiveId) {
        reconcile();
      }
      onModelReady();
      return;
    }
    if (!profileId || !modelId) return;
    await refreshTargets();
    const identity = [...selectableByIdentity.values()].find((record) => record.target?.provider === profileId && record.target?.model === modelId)?.identity;
    if (!identity) throw new Error("The selected model is unavailable.");
    applyProviderChoice(identity);
  }
  function personaChoices() {
    const names = Object.fromEntries(Object.entries(fixedProviderMenuLabels()).map(([id, key]) => [id, ui(key)]));
    return catalogueChoices(selectableByIdentity.values(), names, ui("model.firstRunLocal"));
  }
  function usePrimaryModel(id) {
    clearDraftModelLease();
    if (id) pendingThreadChoice(id, draftDefaultIdentity || null);
    mountedExplicitIdentity = draftDefaultIdentity;
    reconcile({activeId:id, messages:[]});
  }
  function replaceChatModel(id, identity) {
    if (!id || !ready(identity)) throw new Error("The selected model is unavailable.");
    pendingThreadChoice(id, identity);
    if (id === resolvedActiveId) { rememberMountedChoice(identity); reconcile({activeId:id}); }
  }
  connectModelCatalogue(personaChoices);
  return { showModelSetupRequiredMessage, capabilityKey: () => capabilityKey, currentCatalogue: () => runtimeInfo, bindingInfo, bindingInfoForProvider, describeBinding, choosePersonaLocal, primaryIdentity: () => draftDefaultIdentity, usePrimaryModel, replaceChatModel, modelMenu, modelSubmenu, modelDialog, modelLoading, showLoadingDialog, pickerStatus, hydrate, refreshTargets, refreshLocalExecutionBinding, prepareLocalExecutionChange, reconcile, resolveComposerModel, armDraftModelLease, updateDraftModelLease, clearDraftModelLease, currentResolution: () => resolved, clearMountedIdentity, holdsChoice, mountedIdentity, hasConfiguredModel, modalities: () => resolved.metadata?.input?.includes("image") ? { vision: true, audio: false, video: false } : modelModalities, generationDefaults: () => modelGenerationDefaults, activeContext: () => resolved.metadata?.contextWindow || activeModelContext, activeModelName: () => activeModelFullName, responseModelNames: () => responseModelNames, modelFullName, compactModelName, openModelMenu, openModelProvidersPage, showModelSetupRequired, needsInitialModel, needsRestoreChoice, browseForModel, onHostedSelectionChanged };
}
