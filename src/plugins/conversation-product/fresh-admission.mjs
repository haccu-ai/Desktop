// Transfer ownership only after access capture. A disconnect during capture
// must release the bounded reservation even if capture has not settled yet.
export async function admitFresh(submissions, request, signal, capture) {
  signal.throwIfAborted();
  const intake = submissions.validateFresh(request);
  let reserved = true;
  const discard = () => {
    if (!reserved) return;
    reserved = false;
    submissions.discardFresh(intake);
  };
  signal.addEventListener("abort", discard, { once: true });
  try {
    const access = await capture(Object.freeze({
      conversationId: intake.conversationId, requestedMode: request.body.access_mode,
    }));
    signal.throwIfAborted();
    reserved = false;
    return submissions.submit(intake, access, signal);
  } finally {
    signal.removeEventListener("abort", discard);
    discard();
  }
}
