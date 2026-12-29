const stale = () =>
  Object.assign(new Error("MIRA_ACCESS_STALE"), { code: "MIRA_ACCESS_STALE", status: 409 });
const incomplete = (cause) =>
  Object.assign(new Error("HOST_REVOCATION_INCOMPLETE"), {
    code: "HOST_REVOCATION_INCOMPLETE",
    cause,
    status: 503,
  });
const modes = new Set(["chat", "ask", "full"]);

export function createAccessOwner({
  assertIncarnation = () => {},
  assertUiAction = () => {},
  cancelEffects,
  joinEffects,
} = {}) {
  if (typeof cancelEffects !== "function" || typeof joinEffects !== "function")
    throw new TypeError("HOST_ACCESS_DEPENDENCY_INVALID");
  const records = new Map();
  // The single shield preference once published; null until the UI sets it
  // (after a restart) so a first capture can still seed it from the request.
  let global = null;
  let retiring = false;
  const get = (conversationId) =>
    Object.freeze({ ...(records.get(conversationId) ?? { mode: "chat", epoch: 0 }) });
  const current = () => {
    assertIncarnation();
    if (retiring) throw stale();
  };
  async function set(actionRef, subject = {}) {
    const { conversationId, mode } = subject;
    current();
    if (typeof conversationId !== "string" || !conversationId || !modes.has(mode)) throw stale();
    assertUiAction(actionRef, "access_set", subject);
    if (global !== null && mode !== global) throw stale();
    const previous = get(conversationId);
    if (previous.mode === mode) {
      const debts = cancelEffects(
        (_lease, entry) => entry.conversationId === conversationId && entry.debt,
      );
      try {
        await joinEffects(debts);
      } catch (error) {
        throw incomplete(error);
      }
      return previous;
    }
    const next = Object.freeze({ mode, epoch: previous.epoch + 1 });
    // Publish denial before cancellation/reporting; it is never rolled back on debt.
    records.set(conversationId, next);
    const affected = cancelEffects(
      (lease, entry) => entry.conversationId === conversationId && entry.epoch !== next.epoch,
      stale(),
    );
    try {
      await joinEffects(affected);
    } catch (error) {
      throw incomplete(error);
    }
    return next;
  }
  // One preference for every chat: publish the mode (and its denial) to all
  // known records before cancelling any effect that held an older epoch.
  async function setAll(actionRef, subject = {}) {
    const { mode } = subject;
    current();
    if (!modes.has(mode)) throw stale();
    assertUiAction(actionRef, "access_set_all", subject);
    global = mode;
    for (const [conversationId, record] of records)
      if (record.mode !== mode)
        records.set(conversationId, Object.freeze({ mode, epoch: record.epoch + 1 }));
    const affected = cancelEffects(
      (lease, entry) => entry.debt || records.get(entry.conversationId)?.epoch !== entry.epoch,
      stale(),
    );
    try {
      await joinEffects(affected);
    } catch (error) {
      throw incomplete(error);
    }
    return Object.freeze({ mode });
  }
  function capture(actionRef, subject = {}) {
    const { conversationId, requestedMode } = subject;
    current();
    if (typeof conversationId !== "string" || !conversationId || !modes.has(requestedMode))
      throw stale();
    assertUiAction(actionRef, "access_capture", subject);
    if (global !== null && requestedMode !== global) throw stale();
    const existing = records.get(conversationId);
    if (existing && existing.mode !== requestedMode) throw stale();
    const value = existing ?? Object.freeze({ mode: requestedMode, epoch: 0 });
    records.set(conversationId, value);
    return Object.freeze({ conversationId, ...value });
  }
  // A bound editor may open before the first conversation capture. Register
  // only a published grant so normal epoch revocation covers this lease too.
  function registerEditor(conversationId) {
    current();
    if (typeof conversationId !== "string" || !conversationId) throw stale();
    if (global === "full" && !records.has(conversationId))
      records.set(conversationId, Object.freeze({mode:global,epoch:0}));
  }
  function beginRetire() {
    retiring = true;
  }
  return Object.freeze({ get, set, setAll, capture, registerEditor, beginRetire });
}
