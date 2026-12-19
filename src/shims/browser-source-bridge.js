/* Nonvisual transport adapter, installed before the pinned stock module. */
(() => {
  'use strict';
  const key = '__miraBrowserSourceBridge';
  if (Object.hasOwn(globalThis,key)) throw new Error('Browser source bridge installed twice');
  const identities = new WeakMap();
  const outcomes = new WeakMap();
  const imageContents = new WeakMap();
  // Older releases registered Workbox at this app's root. Their navigation
  // handler already fetches the installed HTML, which names its hashed bundle.
  async function retireInterfaceWorker() {
    if (!globalThis.navigator?.serviceWorker) return;
    const root = new URL("/", location.href);
    const registration = await navigator.serviceWorker.getRegistration(root.href);
    if (registration?.scope !== root.href) return;
    const workers = [registration.installing, registration.waiting, registration.active].filter(Boolean);
    if (workers.length && workers.every(worker => worker.scriptURL === new URL("sw.js", root).href))
      await registration.unregister();
  }
  void retireInterfaceWorker().catch(error => console.error("Could not retire the interface cache", error));
  let discussionSender;
  function installDiscussionSender(send) {
    if (discussionSender || typeof send !== "function") invalid();
    discussionSender = send;
  }
  function startDiscussion(chat, label) { return discussionSender(chat, label); }
  let settingsUpdater = null;
  let composerReadiness = () => false;
  const composerListeners = new Set();
  let notifiedReadiness = null;
  const invalid = () => { throw new Error('Browser source identity invalid'); };
  const validId = id => typeof id === 'string' && id.length > 0 && new TextEncoder().encode(id).length <= 510 ||
    typeof id === 'number' && Number.isSafeInteger(id);
  function remember(source,result) {
    if (!source || !result || typeof source !== 'object' || typeof result !== 'object') invalid();
    let identity = identities.get(source);
    if ('id' in source && 'convId' in source && 'timestamp' in source) {
      if (!validId(source.id) || typeof source.convId !== 'string' || !source.convId) invalid();
      identity = Object.freeze({id:source.id,conversationId:source.convId});
    }
    if (identity) identities.set(result,identity);
    // Retain the exact vendor-normalized image parts before its primary-only
    // vision filter. The existing media owner may instead use a specialist.
    const images = imageContents.get(source) ?? (result.role === 'user' && Array.isArray(result.content) &&
      result.content.some(part => part.type === 'image_url') ? JSON.parse(JSON.stringify(result.content)) : null);
    if (images) imageContents.set(result,images);
    if (outcomes.has(source)) outcomes.set(result,outcomes.get(source));
    return result;
  }
  function rememberToolOutcome(source,rawResult,success) {
    if (!source || source.role !== 'tool' || typeof source.tool_call_id !== 'string' || !source.tool_call_id ||
      typeof rawResult !== 'string' || typeof success !== 'boolean' || new TextEncoder().encode(rawResult).length > 32*1024*1024) invalid();
    outcomes.set(source,Object.freeze({toolCallId:source.tool_call_id,rawResult,isError:!success}));
    return source;
  }
  function stamp(body,normalized,excludeReasoning = false) {
    if (!body || !Array.isArray(body.messages) || !Array.isArray(normalized) || body.messages.length !== normalized.length ||
      Object.hasOwn(body,'__mira_stock_source_message_ids_v1') || Object.hasOwn(body,'__mira_history_tool_turn_v1') ||
      Object.hasOwn(body,'__mira_context_presentation_v1') || Object.hasOwn(body,'__mira_stock_tool_outcomes_v1') || typeof excludeReasoning!=='boolean') invalid();
    const ids = normalized.map(message => identities.get(message));
    const conversations = new Set(ids.filter(Boolean).map(identity => identity.conversationId));
    if (conversations.size > 1 || normalized.some((message,index) => message.role !== body.messages[index]?.role)) invalid();
    normalized.forEach((message,index) => {
      const original = imageContents.get(message);
      if (!original || JSON.stringify(body.messages[index].content) === JSON.stringify(original)) return;
      const parts = original.filter(part => part.type !== 'image_url');
      const filtered = parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts;
      if (JSON.stringify(body.messages[index].content) !== JSON.stringify(filtered)) invalid();
      body.messages[index].content = JSON.parse(JSON.stringify(original));
    });
    body.__mira_context_presentation_v1 = {excludeReasoning};
    body.__mira_stock_tool_outcomes_v1 = normalized.map(message=>outcomes.get(message)??null);
    body.__mira_stock_source_message_ids_v1 = ids.map(identity => identity?.id ?? null);
    // Persisted history starts a NEW action; generated live tool results have no ID.
    // The empty request-only marker makes the unchanged frozen bootstrap build its
    // normal snapshot. Backend validates it, then excludes it from model context.
    if (body.messages.at(-1)?.role === 'tool' && ids.at(-1) &&
      normalized.every((message,index) => message.role === 'system' || ids[index])) {
      body.__mira_history_tool_turn_v1 = 1;
      body.messages.push({role:'system',content:'',__mira_transport:'historical-tool-next-turn-v1'});
      body.__mira_stock_source_message_ids_v1.push(null);
      body.__mira_stock_tool_outcomes_v1.push(null);
    }
  }
  function installSettingsUpdater(update) {
    if (settingsUpdater || typeof update !== 'function') invalid();
    settingsUpdater = update;
  }
  function updateSetting(name,value) {
    if (!settingsUpdater || typeof name !== 'string' || !name ||
        !['string','boolean','number'].includes(typeof value) || typeof value === 'number' && !Number.isFinite(value)) invalid();
    settingsUpdater(name,value);
  }
  function setComposerReadiness(read) {
    if (typeof read !== 'function') invalid();
    composerReadiness = read;
  }
  function subscribeComposer(read) {
    if (typeof read !== "function") invalid();
    composerListeners.add(read);
    return () => composerListeners.delete(read);
  }
  function notifyComposer() {
    const ready = composerReady();
    if (ready === notifiedReadiness) return;
    notifiedReadiness = ready;
    for (const read of composerListeners) read();
  }
  function composerReady() {
    try { return composerReadiness() === true; } catch { return false; }
  }
  Object.defineProperty(globalThis,key,{value:Object.freeze({installDiscussionSender,startDiscussion,remember,rememberToolOutcome,stamp,installSettingsUpdater,updateSetting,setComposerReadiness,composerReady,subscribeComposer,notifyComposer}),writable:false,configurable:false});
})();
