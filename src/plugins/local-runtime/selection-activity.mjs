// Journal checkpoints outlive the work and committed startup restores do
// not traverse the forward journal. Expose only the current awaited work.
export async function during(operation, activity, work) {
  operation.activity = activity;
  try { return await work(); }
  finally { operation.activity = undefined; }
}

export const onPreviousUnload = operation => running => {
  operation.activity = running ? "UNLOADING" : undefined;
};
