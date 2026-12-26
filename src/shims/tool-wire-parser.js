/* Nonvisual S-UI-HOST contribution. Install before tool-wire-adapter.js. */
(() => {
  'use strict';
  const encoder = new TextEncoder();
  const bytes = value => encoder.encode(value).byteLength;
  const fail = () => { throw new Error('Invalid or oversized assistant tool group'); };
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const limits = Object.freeze({ envelope: 33554432, arguments: 1048576, groupArguments: 16777216, calls: 128, id: 512, depth: 64 });
  function jsonValue(value, depth = 0) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
    if (typeof value === 'number') { if (!Number.isFinite(value)) fail(); return; }
    if (!object(value) && !Array.isArray(value)) fail();
    if (depth >= limits.depth) fail();
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) { if (!Object.hasOwn(value, i)) fail(); jsonValue(value[i], depth + 1); }
    } else {
      if (Object.getPrototypeOf(value) !== Object.prototype) fail();
      for (const key of Object.keys(value)) jsonValue(value[key], depth + 1);
    }
  }
  function canonical(value) {
    jsonValue(value);
    const encode = item => item === null || typeof item !== 'object' ? JSON.stringify(item)
      : Array.isArray(item) ? `[${item.map(encode).join(',')}]`
        : `{${Object.keys(item).sort().map(key => `${JSON.stringify(key)}:${encode(item[key])}`).join(',')}}`;
    return encode(value);
  }
  function parseJson(text, maximum = limits.envelope) {
    if (typeof text !== 'string' || bytes(text) > maximum) fail();
    let value; try { value = JSON.parse(text); } catch { fail(); }
    jsonValue(value); return value;
  }
  function normalizeCall(call) {
    if (!object(call) || typeof call.id !== 'string' || !call.id || bytes(call.id) > limits.id
      || !object(call.function) || typeof call.function.name !== 'string' || !call.function.name
      || bytes(call.function.name) > limits.id || (call.type !== undefined && call.type !== 'function')) fail();
    const args = typeof call.function.arguments === 'string'
      ? parseJson(call.function.arguments, limits.arguments) : call.function.arguments === undefined ? {} : call.function.arguments;
    if (!object(args) || bytes(canonical(args)) > limits.arguments) fail();
    return { id: call.id, name: call.function.name, args, effect: false };
  }
  function complete(calls) {
    if (!Array.isArray(calls) || calls.length > limits.calls) fail();
    const result = calls.map(normalizeCall), ids = new Set(); let argumentBytes = 0;
    for (const call of result) {
      if (ids.has(call.id)) fail(); ids.add(call.id);
      argumentBytes += bytes(canonical(call.args));
      if (argumentBytes > limits.groupArguments) fail();
    }
    return result;
  }
  function createReader(contentType, onProgress, onProviderFailure) {
    const sse = String(contentType).toLowerCase().includes('text/event-stream');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const merged = new Map(); let pending = '', scanFrom = 0, pendingBytes = 0, eventData = [], eventBytes = 0, plain = '', plainBytes = 0, ended = false, done = false, terminalSeen = false, toolFinish = false, rawArguments = 0, terminalReason = null;
    function payload(text) {
      if (done) fail();
      if (text.trim() === '[DONE]') { done = true; return; }
      const value = parseJson(text);
      const failure = value?.mira_provider_failure;
      if (!terminalSeen && value?.choices?.length === 0 && object(failure) && typeof failure.message === "string" &&
          failure.message.length <= 1200 && typeof failure.target === "string" && (failure.personaId === null || typeof failure.personaId === "string")) onProviderFailure?.(failure);
      const progress = value?.mira_generation_progress;
      const retry = progress?.phase === "retrying";
      const prefill = progress?.phase === "prefill";
      const validPrefill = !prefill || (Number.isInteger(progress.percent) && progress.percent >= 0 && progress.percent <= 100 &&
          progress.tokens === 0 && progress.estimated === false);
      const validAttempt = !retry || (Number.isSafeInteger(progress.attempt) && Number.isSafeInteger(progress.maxAttempts) &&
        progress.attempt >= 1 && progress.attempt <= progress.maxAttempts);
      const keys = object(progress) ? Object.keys(progress).filter(k => prefill ? k !== "percent" : !retry || (k !== "attempt" && k !== "maxAttempts")).sort().join(",") : "";
      if (!terminalSeen && Array.isArray(value?.choices) && value.choices.length === 0 && object(progress) && validPrefill && validAttempt
          && (keys === 'estimated,phase,tokens,v' ||
            keys === 'estimated,phase,position,speaker,tokens,total,v' && typeof progress.speaker === 'string' && progress.speaker.length <= 160 && Number.isInteger(progress.position) && Number.isInteger(progress.total) && progress.position >= 1 && progress.position <= progress.total && progress.total <= 16) && progress.v === 1
          && Number.isSafeInteger(progress.tokens) && progress.tokens >= 0 && typeof progress.estimated === 'boolean'
          && ['prefill', 'generating', 'compacting', 'retrying', 'retry-ended'].includes(progress.phase)) {
        try { onProgress?.(progress); } catch { /* Presentation cannot change tool validation. */ }
      }
      if (!Array.isArray(value?.choices) || !value.choices.length) return;
      const choice = value.choices[0];
      if (!object(choice) || (choice.index !== undefined && choice.index !== 0)) fail();
      const wasFinished = terminalSeen;
      if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
        terminalSeen = true;
        if (terminalReason === null) terminalReason = choice.finish_reason;
        if (choice.finish_reason !== 'tool_calls' && merged.size) fail();
        if (choice.finish_reason === 'tool_calls') toolFinish = true;
      }
      const calls = choice.delta?.tool_calls;
      if (calls === undefined) return;
      if (!Array.isArray(calls) || calls.length > limits.calls || (wasFinished && calls.length)) fail();
      for (const call of calls) {
        if (!object(call) || !Number.isInteger(call.index) || call.index < 0 || call.index >= limits.calls
          || (call.type !== undefined && call.type !== 'function')) fail();
        let stored = merged.get(call.index);
        if (!stored) { stored = { id: '', function: { name: '', arguments: '' }, argumentBytes: 0 }; merged.set(call.index, stored); }
        if (call.id !== undefined) {
          if (typeof call.id !== 'string' || !call.id || bytes(call.id) > limits.id || (stored.id && stored.id !== call.id)) fail();
          stored.id = call.id;
        }
        if (call.function !== undefined && !object(call.function)) fail();
        if (call.function?.name !== undefined) {
          if (typeof call.function.name !== 'string') fail();
          stored.function.name += call.function.name;
          if (bytes(stored.function.name) > limits.id) fail();
        }
        if (call.function?.arguments !== undefined) {
          if (typeof call.function.arguments !== 'string') fail();
          const size = bytes(call.function.arguments);
          stored.argumentBytes += size; rawArguments += size;
          if (stored.argumentBytes > limits.arguments || rawArguments > limits.groupArguments) fail();
          stored.function.arguments += call.function.arguments;
        }
      }
      if (merged.size && choice.finish_reason != null && choice.finish_reason !== 'tool_calls') fail();
    }
    function line(text, newlineBytes = 0) {
      eventBytes += bytes(text) + newlineBytes;
      if (eventBytes > limits.envelope) fail();
      if (!text.length) {
        if (eventData.length) payload(eventData.join('\n'));
        eventData = []; eventBytes = 0; return;
      }
      if (text.startsWith('data:')) eventData.push(text.slice(5).replace(/^ /, ''));
    }
    function accept(text, final = false) {
      if (!sse) { plain += text; if (plainBytes > limits.envelope) fail(); return; }
      pending += text; pendingBytes += bytes(text);
      let start = 0;
      for (let i = scanFrom; i < pending.length; i++) {
        if (pending[i] !== '\n' && pending[i] !== '\r') continue;
        if (pending[i] === '\r' && i + 1 === pending.length && !final) break;
        const textLine = pending.slice(start, i);
        const newlineBytes = pending[i] === '\r' && pending[i + 1] === '\n' ? 2 : 1;
        line(textLine, newlineBytes); pendingBytes -= bytes(textLine) + newlineBytes;
        if (newlineBytes === 2) i++;
        start = i + 1;
      }
      pending = pending.slice(start);
      scanFrom = pending.length - (pending.endsWith('\r') ? 1 : 0);
      if (pendingBytes + eventBytes > limits.envelope) fail();
    }
    return Object.freeze({
      // C-R6: readonly completion marker; no pending event data.
      isComplete() { return sse && terminalSeen && done && eventData.length === 0; },
      // C-R7: the actual validated terminal finish_reason, if any.
      getTerminalReason() { return terminalReason; },
      push(chunk) {
        if (ended || !(chunk instanceof Uint8Array)) fail();
        if (!sse) { plainBytes += chunk.byteLength; if (plainBytes > limits.envelope) fail(); }
        accept(decoder.decode(chunk, { stream: true }));
      },
      end() {
        if (ended) fail(); ended = true;
        accept(decoder.decode(), true);
        if (!sse) {
          const value = parseJson(plain);
          if (!Array.isArray(value?.choices)) fail();
          if (!value.choices.length) return [];
          const choice = value.choices[0];
          if (!object(choice) || (choice.index !== undefined && choice.index !== 0) || !object(choice.message)) fail();
          const calls = choice.message.tool_calls ?? [];
          if (calls.length && choice.finish_reason !== 'tool_calls') fail();
          return complete(calls);
        }
        if (pending.length) line(pending);
        line('');
        const ordered = [...merged.entries()].sort((a, b) => a[0] - b[0]);
        if ((ordered.length && !toolFinish) || ordered.some(([index], ordinal) => index !== ordinal)) fail();
        // C-R6: a clean truncation without a tool group is never complete;
        // a validated tool_calls terminal group is complete with or without [DONE].
        if (!ordered.length && (!terminalSeen || !done)) fail();
        return complete(ordered.map(([,call]) => call));
      },
    });
  }
  function timing(headers, now) {
    const rawValue = headers.get('x-stock-mcp-timeout-ms');
    const value = rawValue === null ? 300000 : Number(rawValue);
    if (!Number.isSafeInteger(value) || value <= 0 || !Number.isSafeInteger(now() + value + 60000)) throw new Error('Invalid tool timeout');
    return value;
  }
  async function boundedText(stream) {
    if (!stream) return '';
    const reader = stream.getReader(), chunks = []; let size = 0;
    try {
      while (true) {
        const part = await reader.read(); if (part.done) break;
        size += part.value.byteLength;
        if (size > limits.envelope) throw new Error('Tool wire body too large');
        chunks.push(part.value);
      }
      const bytes = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } finally { try { await reader.cancel(); } catch {} reader.releaseLock(); }
  }
  async function bodyOf(input, init) {
    if (typeof init?.body === 'string') return parseJson(init.body);
    if (init?.body !== undefined && init.body !== null) throw new Error('Tool wire requires JSON');
    if (input instanceof Request) return parseJson(await boundedText(input.clone().body));
    return null;
  }
  globalThis.__miraToolWireParser = Object.freeze({ boundedText, bodyOf, timing, limits, canonical, parseJson, normalizeCall, complete, createReader });
})();
