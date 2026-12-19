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
