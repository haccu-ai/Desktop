export async function projectCompatibleProfile(profile, { runtime, available, signal }) {
  const check = await runtime.checkAuth(profile.id, { signal });
  signal.throwIfAborted();
  const configured = check !== undefined;
  return Object.freeze({ id: profile.id, name: profile.name, baseUrl: profile.baseUrl, authMode: profile.authMode,
    revision: profile.revision, available: available && !profile.disconnected,
    auth: Object.freeze({ configured, ...(configured && check.source === "stored credential" ? { source: "stored" } : {}) }),
    models: Object.freeze(profile.models.map((row) => Object.freeze({ id: row.id, name: row.id,
      contextWindow: row.contextWindow, maxTokens: row.maxTokens, reasoning: row.reasoning,
      ...(row.generation ? {generation:true} : {}), ...(row.transcription ? {transcription:true} : {}), input: Object.freeze([...row.input]), origin: row.origin }))),
  });
}

// Discovery can omit an inaccessible account. Provider settings and writes
// remain strict; cancellation, retirement and revision conflicts always win.
export async function settledValues(promises, mediaOnly = false, signal) {
  const results = await Promise.allSettled(promises);
  signal?.throwIfAborted();
  const failure = results.find(({status,reason}) => status === "rejected" &&
    (!mediaOnly || reason?.status === 409 || reason?.name === "AbortError"));
  if (failure) throw failure.reason;
  return results.filter(result => result.status === "fulfilled").map(result => result.value);
}
