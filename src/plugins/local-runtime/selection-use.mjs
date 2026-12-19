import { modelId } from "./remembered-models.mjs";
import { basename } from "node:path";
import { targetKeyFor, targetOnlyExecution } from "./selection-intent.mjs";
import { portableModelKey, conversationSelectionIdentity } from "./selection-state.mjs";

const fail = (code) => { throw new Error(code); };
const emptyTargets = (model) => ({ modelTargets: { items: [], draftDefaultIdentity: null }, model });

// Read-only projections of the owner's committed ready selection. `view` must
// return the owner's live state on every call; nothing here loads, writes or
// acquires.
export function createSelectionUse({ view, exactPi, getPi, capacity, visibleModel, setBlocked }) {
  return {
    captureTargetUse(expected) {
      const { retiring, blocked, active, admission, ready, model, qualificationGate } = view();
      if (retiring || blocked || active || admission || !ready || model.state !== "ready" || qualificationGate || !expected || Object.keys(expected).sort().join(",") !== "identity") fail("MIRA_LOCAL_TARGET_UNAVAILABLE");
      const projected = exactPi(ready.candidate);
      const identity = conversationSelectionIdentity(ready.candidate);
      if (expected.identity !== identity) fail("MIRA_LOCAL_TARGET_UNAVAILABLE");
      const captured = ready, capturedGeneration = view().targetGeneration;
      const assertCurrent = () => {
        const now = view();
        if (now.retiring || now.blocked || now.active || now.admission || now.ready !== captured || now.targetGeneration !== capturedGeneration || now.model.state !== "ready" || conversationSelectionIdentity(captured.candidate) !== identity || exactPi(captured.candidate) !== projected) fail("MIRA_LOCAL_TARGET_UNAVAILABLE");
      };
      assertCurrent();
      return Object.freeze({ identity, selectionDigest: captured.candidate.qualifiedSelectionDigest, displayName: basename(captured.candidate.file), generation: capturedGeneration, candidate: captured.candidate, aliasHandle: captured.handle, model: projected, assertCurrent });
    },
    captureAccelerationState() {
      const { retiring, blocked, active, admission, ready, model, targetGeneration } = view();
      if (retiring || blocked || !ready || model.state !== "ready") return null;
      const candidate = ready.candidate, execution = candidate.execution ?? targetOnlyExecution(null);
      return Object.freeze({ targetKey: targetKeyFor(candidate.fileFactDigest), selectionDigest: candidate.qualifiedSelectionDigest, generation: targetGeneration, candidate, execution, idle: !active && !admission && Boolean(capacity.isIdle?.()), blocked });
    },
    projectTarget(identity) {
      const { retiring, blocked, active, admission, ready, model } = view();
      if (retiring || blocked || active || admission || !ready || model.state !== "ready" || typeof identity !== "string" || !identity) return null;
      const expected = conversationSelectionIdentity(ready.candidate);
      if (identity !== expected) return null;
      let projected;
      try { projected = exactPi(ready.candidate); } catch { return null; }
      const qualified = ready.reasoning?.state === "controllable";
      const captured = ready, capturedGeneration = view().targetGeneration;
      const assertCurrent = () => {
        const now = view();
        if (now.retiring || now.blocked || now.active || now.admission || now.ready !== captured || now.targetGeneration !== capturedGeneration || now.model.state !== "ready"
          || conversationSelectionIdentity(captured.candidate) !== identity || exactPi(captured.candidate) !== projected
          || (captured.reasoning?.state === "controllable") !== qualified) fail("MIRA_LOCAL_TARGET_STALE");
      };
      assertCurrent();
      return Object.freeze({ identity, kind: "local", model: projected, selectionDigest: captured.candidate.qualifiedSelectionDigest, generation: capturedGeneration, qualified, assertCurrent });
    },
    modelTargets() {
      const { retiring, blocked, active, admission, ready, model } = view();
      if (!ready || retiring || blocked || active || admission || capacity.isReconfiguring?.() || model.state !== "ready" || !getPi()?.ready) return emptyTargets(visibleModel());
      let projected;
      try { projected = exactPi(ready.candidate); } catch (error) { setBlocked(error); return emptyTargets(visibleModel()); }
      const identity = conversationSelectionIdentity(ready.candidate);
      const metadata = { rememberedId:modelId(ready.candidate.file), id: projected.id, name: basename(ready.candidate.file), portableModelKey: portableModelKey(ready.facts), provider: projected.provider, contextWindow: projected.contextWindow, input: [...projected.input] };
      return { modelTargets: { items: [{ identity, target: { provider: "local-runtime", model: ready.candidate.routerId }, metadata }], draftDefaultIdentity: identity }, model: visibleModel() };
    },
  };
}
