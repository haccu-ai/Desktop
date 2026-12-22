// Pending-edit bookkeeping for the editable report preview. The caller owns
// the committed text and the per-brief draft; this only tracks the live edit.
export function previewState({text = "", dirty = false, onEdit, onSave, onUndo} = {}) {
  let value = String(text);
  let pending = Boolean(dirty);
  let failed = false;
  return {
    get text() { return value; },
    get dirty() { return pending; },
    get failed() { return failed; },
    edit(next) {
      value = String(next);
      pending = Boolean(onEdit?.(value));
      failed = false;
      return pending;
    },
    save() {
      const saved = typeof onSave === "function" && Boolean(onSave(value));
      failed = !saved;
      if (saved) pending = false;
      return saved;
    },
    undo() {
      const restored = onUndo?.();
      if (typeof restored === "string") value = restored;
      pending = false;
      failed = false;
      return value;
    },
    reset(next, flag = false) {
      value = String(next);
      pending = Boolean(flag);
      failed = false;
    }
  };
}
