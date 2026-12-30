import { randomUUID } from "node:crypto";
import { profileError } from "./profile-schema.mjs";

const conflict = () => profileError("PROVIDER_LOGIN_CONFLICT", 409);
const text = (value, max = 4096) => {
  if (typeof value !== "string" || Buffer.byteLength(value) > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value)) throw conflict();
  return value;
};
function vendorUrl(value, path) {
  text(value, 16384);
  const url = new URL(value);
  if (url.origin !== "https://auth.openai.com" || url.pathname !== path || url.username || url.password || url.hash) throw conflict();
  if (path === "/api/accounts/authorize" && (url.searchParams.get("resource") !== "https://api.openai.com/v1" ||
      !url.searchParams.get("scope")?.split(" ").includes("chatgpt.tokens.use.direct"))) throw conflict();
  return value;
}
function authorizePath(providerId) {
  return providerId === "openai-chatgpt" ? "/api/accounts/authorize" : "/oauth/authorize";
}
function safeEvent(event, providerId) {
  if (event?.type === "auth_url") return Object.freeze({ type: event.type,
    url: vendorUrl(event.url, authorizePath(providerId)), instructions: text(event.instructions || "") });
  if (event?.type === "device_code" && providerId === "openai-codex") {
    if (![event.intervalSeconds, event.expiresInSeconds].every(n => Number.isSafeInteger(n) && n > 0)) throw conflict();
    return Object.freeze({ type: event.type, userCode: text(event.userCode, 256),
      verificationUri: vendorUrl(event.verificationUri, "/codex/device"),
      intervalSeconds: event.intervalSeconds, expiresInSeconds: event.expiresInSeconds });
  }
  if (event?.type === "progress") return Object.freeze({ type: event.type, message: text(event.message) });
  throw conflict();
}

// This is product operation state, never an OAuth implementation or credential store.
export function createOAuthLogin({ providers, openVendorUrl, restoreFocus }) {
  if (!providers?.operations || typeof openVendorUrl !== "function" ||
    (restoreFocus !== undefined && typeof restoreFocus !== "function")) throw new TypeError("PROVIDER_LOGIN_DEPENDENCY_INVALID");
  const operations = providers.operations;
  let current = null;
  const dto = op => Object.freeze({ id: op.id, providerId: op.providerId, status: op.status, ...(op.revocationPending ? {revocationPending:true} : {}),
    events: Object.freeze([...op.events]), prompt: op.prompt?.public || null });
  function requireOperation(id, running, providerId) {
    operations.assertCurrent();
    if (!current || current.id !== id || current.providerId !== providerId || (running && current.status !== "running")) throw conflict();
    return current;
  }
  function stop(op) { op.controller.abort(); op.prompt?.reject(conflict()); }
  function notify(op, event) {
    if (current !== op || op.status !== "running" || op.signal.aborted) return;
    try {
      const safe = safeEvent(event, op.providerId);
      // Keep only the latest progress and latest URL of each vendor event type.
      op.events = op.events.filter(old => old.type !== safe.type);
      op.events.push(safe);
      if (op.events.length > 64) throw conflict();
    } catch { op.invalid = true; stop(op); }
    // Do not throw from notify: the pinned browser vendor emits before its try/finally.
  }
  function prompt(op, input) {
    try {
      operations.assertCurrent(); op.signal.throwIfAborted();
      if (current !== op || op.status !== "running" || op.prompt) throw conflict();
      const manual = input?.type === "manual_code";
      if (manual ? op.method !== "browser" : input?.type !== "select" || op.method !== null) throw conflict();
      const publicPrompt = { id: randomUUID(), type: input.type, message: text(input.message) };
      if (!manual) {
        if (!Array.isArray(input.options) || input.options.length !== 2 ||
          new Set(input.options.map(option => option.id)).size !== 2 ||
          input.options.some(option => !["browser", "device_code"].includes(option.id))) throw conflict();
        publicPrompt.options = Object.freeze(input.options.map(option => Object.freeze({ id: option.id, label: text(option.label, 256) })));
      }
      if (input.placeholder !== undefined) publicPrompt.placeholder = text(input.placeholder);
      const signal = AbortSignal.any([op.signal, ...(input.signal ? [input.signal] : [])]);
      return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, value) => {
          if (settled) return; settled = true; signal.removeEventListener("abort", abort);
          if (op.prompt === record) op.prompt = null;
          fn(value);
        };
        const abort = () => finish(reject, conflict());
        const record = { public: Object.freeze(publicPrompt), resolve: value => finish(resolve, value), reject: value => finish(reject, value) };
        op.prompt = record;
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
    } catch { op.invalid = true; stop(op); return Promise.reject(conflict()); }
  }
  function start(providerId = "openai-codex") {
    if (!["openai-chatgpt", "openai-codex"].includes(providerId)) throw conflict();
    operations.assertCurrent();
    if (current?.status === "running" || current?.opening) throw profileError("PROVIDER_OPERATION_BUSY", 409);
    const previous = current, controller = new AbortController();
    const op = { id: randomUUID(), handoff: new AbortController(), providerId, controller, signal: AbortSignal.any([controller.signal, operations.signal]),
      status: "running", events: [], prompt: null, method: providerId === "openai-chatgpt" ? "browser" : null, invalid: false, opening: null };
    op.browserSignal = AbortSignal.any([op.signal, op.handoff.signal]);
    current = op;
    let task;
    try {
      // withOAuthLogin synchronously reserves the existing provider writer before202.
      const interaction = signal => ({
        signal, notify: event => notify(op, event), prompt: input => prompt(op, input),
      });
      task = providerId === "openai-chatgpt"
        ? providers.loginDirect(op.signal, interaction)
        : providers.withOAuthLogin(op.signal, (runtime, signal) => runtime.login("openai-codex", "oauth", interaction(signal)));
    } catch (error) { current = previous; controller.abort(); throw error; }
    previous?.focus?.abort();
    if (previous?.status === "complete") previous.controller.abort();
    const timer = setTimeout(() => stop(op), 15 * 60 * 1000); timer.unref?.();
    const finish = async status => {
      // Do not let a late Cancel change the result after provider commit.
      const settled = op.invalid ? "failed" : op.signal.aborted ? "cancelled" : status;
      clearTimeout(timer); op.prompt?.reject(conflict());
      // Tell the native callback lease the verified outcome before aborting
      // the launcher. A cancel, timeout or replacement is never a success.
      const attempt = Object.freeze({ loginId: op.loginId, complete: settled === "complete" });
      try {
        let released;
        try { released = op.releaseBrowser?.(attempt.complete); }
        finally { op.handoff.abort(); }
        if (released) await released;
      } catch {
        // A lost desktop connection cannot undo a committed sign-in or leave it running.
      }
      op.status = settled;
      // A settled attempt hands control back to the app, regardless of the
      // browser launcher. Cancellation ends login, not the desktop handoff.
      if (restoreFocus && current === op && !operations.signal.aborted) {
        op.focus = new AbortController();
        const signal = AbortSignal.any([operations.signal, op.focus.signal]);
        const reclaim = () => {
          if (current === op && !signal.aborted) return restoreFocus(signal, attempt);
        };
        const first = operations.track(Promise.resolve().then(reclaim).catch(() => {}));
        // A launcher still pending at completion can raise its window after
        // the first request. Correct that handoff once, never in parallel.
        if (op.opening) operations.track(Promise.all([first, op.opening]).then(reclaim).catch(() => {}));
      }
    };
    op.task = operations.track(Promise.resolve(task).then(() => finish("complete"), error => { op.revocationPending = error?.code === "PROVIDER_REVOCATION_PENDING"; return finish("failed"); }));
    return Object.freeze({ id: op.id });
  }
  return Object.freeze({
    start,
    openKeyPage(signal) {
      operations.assertCurrent(); signal?.throwIfAborted();
      const lifetime = signal ? AbortSignal.any([operations.signal, signal]) : operations.signal;
      return operations.track(Promise.resolve().then(async () => {
        operations.assertCurrent(); lifetime.throwIfAborted();
        await openVendorUrl("https://platform.openai.com/api-keys", { signal: lifetime });
        operations.assertCurrent(); lifetime.throwIfAborted(); return Object.freeze({ opened: true });
      }));
    },
    latest(providerId = "openai-codex") { operations.assertCurrent(); return Object.freeze({ operation: current?.providerId === providerId && current.status === "running" ? dto(current) : null }); },
    get(id, providerId = "openai-codex") { return dto(requireOperation(id, false, providerId)); },
    respond(id, value, providerId = "openai-codex") {
      const op = requireOperation(id, true, providerId); op.signal.throwIfAborted();
      if (providerId === "openai-chatgpt" && op.prompt?.public.type === "manual_code") {
        const callback = text(value, 8192);
        if (!callback.trim()) throw conflict();
        op.prompt.resolve(callback);
        return Object.freeze({ accepted: true });
      }
      if (!["browser", "device_code"].includes(value) || op.method !== null || op.prompt?.public.type !== "select") throw conflict();
      op.method = value; op.prompt.resolve(value); return Object.freeze({ accepted: true });
    },
    async cancel(id, providerId = "openai-codex") {
      const op = requireOperation(id, false, providerId);
      if (op.status === "running" && !op.handoff.signal.aborted) stop(op);
      await op.task;
      if (op.opening) await Promise.allSettled([op.opening]);
      operations.assertCurrent(); return dto(op);
    },
    open(id, providerId = "openai-codex") {
      const op = requireOperation(id, true, providerId); op.signal.throwIfAborted();
      if (op.opening) return op.opening;
      const event = op.events.findLast(event => event.type === "auth_url" || event.type === "device_code");
      if (!event) throw conflict();
      const url = event.type === "auth_url" ? vendorUrl(event.url, authorizePath(providerId)) : vendorUrl(event.verificationUri, "/codex/device");
      const task = Promise.resolve().then(async () => {
        operations.assertCurrent(); op.signal.throwIfAborted();
        op.browserSignal.throwIfAborted();
        op.loginId = op.id;
        await openVendorUrl(url, { loginId: op.loginId, signal: op.browserSignal, onRetire: release => {
          op.releaseBrowser = release;
          // Only the current, still waiting surface can report a user dismissal.
          return () => {
            if (current !== op || op.releaseBrowser !== release || op.browserSignal.aborted) return;
            // Pi removes its manual callback prompt or emits exchange progress
            // when it has the code. Closing the success page must not abort that exchange.
            if (op.prompt?.public.type === "manual_code" && !op.events.some(event => event.type === "progress")) stop(op);
          };
        } });
        operations.assertCurrent(); op.signal.throwIfAborted(); return Object.freeze({ opened: true });
      });
      const tracked = task.finally(() => { if (op.opening === tracked) op.opening = null; });
      op.opening = operations.track(tracked); return op.opening;
    },
  });
}
