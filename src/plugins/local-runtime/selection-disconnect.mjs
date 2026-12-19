// Retain the durable selection until both the vendor router and Pi confirm
// release. Startup recovery can restore it if the process exits earlier.
export async function disconnectSelection({ context, previous, selectionBytes, forget }) {
  const state = await context.readState();
  if (state.journalSnapshot.kind !== "absent") throw new Error("LOCAL_MODEL_TRANSACTION_BUSY");
  await context.verifySelection(selectionBytes);
  const owned = [previous.candidate];
  await context.ensureUnloaded(previous.candidate, previous.handle);
  await context.stageEmpty();
  await context.reloadEmpty(owned);
  await context.refreshPi();
  context.assertNoProjection(owned);
  await context.verifySelection(selectionBytes);
  await context.removeAbandoned();
  await forget();
  context.setUnconfigured();
}
