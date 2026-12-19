(() => {
  "use strict";
  if (Object.hasOwn(globalThis, "__miraMediaCapabilities")) throw new Error("MIRA_MEDIA_BRIDGE_DUPLICATE");
  const empty = Object.freeze({ vision: false, audio: false, video: false });
  const reasons = new Set([null, "dependency_missing", "qualification_missing", "provider_unavailable",
    "resource_busy", "target_unsupported", "operation_failed"]);
  const listeners = new Set(), encoder = new TextEncoder();
  let api, configured = false, identity = null, stockIds = [], generation = 0, pending, projection = empty;
  const bounded = value => typeof value === "string" && value.length > 0 && encoder.encode(value).length <= 8192;
  const invalid = () => { throw new Error("MIRA_MEDIA_CAPABILITY_INVALID"); };
  function notify() {
    for (const callback of [...listeners]) {
      try { callback(); } catch { console.error("MIRA_MEDIA_CAPABILITY_LISTENER_FAILED"); }
    }
  }
  function publish(value, targetChanged = false) {
    const changed = projection.vision !== value.vision || projection.audio !== value.audio;
    projection = value;
    if (changed || targetChanged) notify();
  }
  function fence() { ++generation; pending?.abort(); pending = undefined; }
  function recorderAvailable() {
    try {
      return typeof globalThis.navigator?.mediaDevices?.getUserMedia === "function" &&
        typeof globalThis.MediaRecorder === "function" &&
        typeof globalThis.MediaRecorder.isTypeSupported === "function" &&
        (globalThis.MediaRecorder.isTypeSupported("audio/wav") ||
          globalThis.MediaRecorder.isTypeSupported("audio/webm;codecs=opus"));
    } catch { return false; }
  }
  function decode(value, expected) {
    const keys = ["version", "identity", "vision", "audio", "visionPath", "audioPath", "reason"];
    if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key)) ||
      value.version !== 1 || value.identity !== expected || typeof value.vision !== "boolean" ||
      typeof value.audio !== "boolean" || ![null, "primary", "specialist"].includes(value.visionPath) ||
      ![null, "primary", "specialist"].includes(value.audioPath) || !reasons.has(value.reason) ||
      value.vision !== (value.visionPath !== null) || value.audio !== (value.audioPath !== null)) invalid();
    return Object.freeze({ vision: value.vision, audio: value.audio && recorderAvailable(), video: false });
  }
  async function refresh() {
    if (!configured) invalid();
    fence();
    const expected = identity, version = generation;
    if (expected === null) { publish(empty); return; }
    const controller = new AbortController(); pending = controller;
    try {
      const value = await api(`/_runtime/media-capabilities?model=${encodeURIComponent(expected)}`,
        { method: "GET", signal: controller.signal });
      if (generation !== version || identity !== expected || controller.signal.aborted) return;
      publish(decode(value, expected));
    } catch {
      if (generation === version && identity === expected && !controller.signal.aborted) publish(empty);
    } finally { if (pending === controller) pending = undefined; }
  }
  function setTarget(value) {
    if (!configured || !value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== 2 || !Object.hasOwn(value, "identity") || !Object.hasOwn(value, "stockIds") ||
      !(value.identity === null || bounded(value.identity)) || !Array.isArray(value.stockIds) ||
      value.stockIds.length > 8 || value.stockIds.some(id => !bounded(id)) ||
      new Set(value.stockIds).size !== value.stockIds.length || value.identity === null && value.stockIds.length) invalid();
    const nextIds = [...value.stockIds].sort();
    if (identity === value.identity && nextIds.length === stockIds.length && nextIds.every((id, i) => id === stockIds[i])) return;
    fence(); identity = value.identity; stockIds = nextIds;
    publish(empty, true);
    if (identity !== null) void refresh();
  }
  function invalidate() {
    if (!configured) invalid();
    fence(); publish(empty);
    return refresh();
  }
  const bridge = Object.freeze({
    configure(value) {
      if (configured || !value || Object.keys(value).length !== 1 || typeof value.api !== "function") invalid();
      configured = true; api = value.api;
    },
    setTarget, refresh, invalidate,
    forModel(id) { return stockIds.includes(id) ? projection : empty; },
    current() { return projection; },
    subscribe(callback) {
      if (typeof callback !== "function") invalid();
      listeners.add(callback); let removed = false;
      return () => { if (!removed) { removed = true; listeners.delete(callback); } };
    },
  });
  globalThis.addEventListener("pagehide", event => {
    fence(); publish(empty);
    if (!event.persisted) listeners.clear();
  });
  globalThis.addEventListener("pageshow", event => { if (event.persisted && configured) void invalidate(); });
  Object.defineProperty(globalThis, "__miraMediaCapabilities", { value: bridge, enumerable: false });
})();
