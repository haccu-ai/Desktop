export async function projectCompatibleProfile(profile, { runtime, available, signal }) {
  const check = await runtime.checkAuth(profile.id, { signal });
  signal.throwIfAborted();
  const configured = check !== undefined;
  return Object.freeze({ id: profile.id, name: profile.name, baseUrl: profile.baseUrl, authMode: profile.authMode,
    revision: profile.revision, available: available && !profile.disconnected,
    auth: Object.freeze({ configured, ...(configured && check.source === "stored credential" ? { source: "stored" } : {}) }),
    models: Object.freeze(profile.models.map((row) => Object.freeze({ id: row.id, name: row.id,
      contextWindow: row.contextWindow, maxTokens: row.maxTokens, reasoning: row.reasoning,
      ...(row.transcription ? {transcription:true} : {}), input: Object.freeze([...row.input]), origin: row.origin }))),
  });
}
