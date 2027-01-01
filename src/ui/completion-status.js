const PREFLIGHT_INTERVAL_MS = 2000;
const compacting = new Map();
globalThis.__miraPreflightCompacting = conversationId => [...compacting.values()].includes(conversationId);

// signal must abort once the response headers arrive or the request fails.
export function watchPreflight({ fetch, wireId, conversationId, signal }) {
  if (signal.aborted) return;
  let timer;
  const publish = active => {
    if (active === compacting.has(signal)) return;
    if (active) compacting.set(signal, conversationId);
    else compacting.delete(signal);
    window.dispatchEvent(new CustomEvent("mira-preflight-status"));
  };
  const check = async () => {
    let active = false;
    try {
      const response = await fetch("/_runtime/turns/preflight-status", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversation_id: wireId, browser_conversation_id: conversationId }), signal });
      active = response.ok && (await response.json()).compacting === true;
    } catch {}
    if (signal.aborted) return;
    publish(active);
    if (!signal.aborted) timer = setTimeout(check, PREFLIGHT_INTERVAL_MS);
  };
  signal.addEventListener("abort", () => { clearTimeout(timer); publish(false); }, { once: true });
  timer = setTimeout(check, PREFLIGHT_INTERVAL_MS);
}

export async function completionFinished(response, submittedIdentity) {
    try {
      const text = await response.text();
      let modelMatched = false;
      if ((response.headers.get("content-type") || "").includes("text/event-stream")) {
        for (const line of text.split(/\r?\n/)) {
          if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
          try { if (JSON.parse(line.slice(6))?.model === submittedIdentity) modelMatched = true; } catch { return { finished: false, modelMatched: false, preModelFailure: true }; }
        }
        return { finished: [...text.matchAll(/"finish_reason"\s*:\s*"([^"]+)"/g)].at(-1)?.[1] === "stop", modelMatched, preModelFailure: response.status >= 400 };
      }
      const parsed = JSON.parse(text);
      modelMatched = parsed?.model === submittedIdentity;
      return { finished: parsed?.choices?.[0]?.finish_reason === "stop", modelMatched, preModelFailure: response.status >= 400 };
    } catch {
      return { finished: false, modelMatched: false, preModelFailure: true };
    }
  }
