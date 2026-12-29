// Pi 1.11 abort() already cancels retries, compaction and branch summaries,
// then joins waitForIdle(). Its separate bash process is not part of abort().
export async function abortPiSession(session) {
  session.abortBash();
  await session.abort();
}

// A completion event alone is not a disposal fence. Keep the retirement
// postconditions for concurrent summary, retry and shell work.
export function piSessionBusy(session) {
  return !session.isIdle || session.isRetrying || session.isCompacting || session.isBashRunning;
}
