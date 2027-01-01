import { assistanceEnabled } from "./local-assistance.js";
import { readShieldMode } from "./access.js";

export function bindTurnObservers({
  earlyBridge, seams, threadsUi, projectsUi, personasUi, model, reasoning, access,
  getApi, requestReconcile, enterProjectConversation
}) {
  earlyBridge?.setModelPreparationObserver(async () => { await model()?.refreshLocalExecutionBinding(); });
  earlyBridge?.setTurnContextProvider(() => {
    const modelResolution = model()?.currentResolution?.() || null;
    return {
      reasoningProfile: reasoning()?.currentMode() || "medium",
      activeProjectId: projectsUi.currentId(),
      rosterIds: personasUi.activeIds(projectsUi.currentId()),
      accessMode: access()?.currentMode() || readShieldMode(),
      existingProjectIds: projectsUi.list().map((project) => project.id),
      modelIdentity: modelResolution?.state === "ready" ? modelResolution.identity : null
    };
  });
  earlyBridge?.setTurnContextObserver(async ({ conversationId, context, signal }) => {
    if (!conversationId || !context) return;
    context.localAssistance = assistanceEnabled("chats");
    context.seam = await seams.turn(conversationId,signal);
    // Stock Enter can dispatch a turn directly without a form submit event.
    enterProjectConversation?.(context.activeProjectId);
    await projectsUi.ensureSubmissionMembership(conversationId, context.activeProjectId, getApi(), signal);
    await personasUi.ensureSubmissionSelection(conversationId, context.activeProjectId, context.rosterIds || [], getApi(), signal);
  });
  earlyBridge?.setHistoryChangedObserver(async (conversationId) => {
    for (const delay of [25, 50, 100, 200, 400, 800, 1000]) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (threadsUi.activeId() !== conversationId) return;
      const messages = await threadsUi.readConversationMessages(conversationId);
      const resolution = model().reconcile({ activeId: conversationId, messages });
      if (resolution.state === "ready") { requestReconcile(); return; }
    }
  });
  earlyBridge?.setModelCompletionObserver(async ({ conversationId, submittedIdentity, finished, modelMatched, preModelFailure }) => {
    if (!submittedIdentity) return;
    if (threadsUi.activeId() !== conversationId) {
      if (finished && modelMatched) model()?.clearMountedIdentity(submittedIdentity, conversationId);
      return;
    }
    if (finished) await model()?.refreshLocalExecutionBinding();
    // Admission failures never ran the selected model, so a retry still needs it.
    if (preModelFailure) { requestReconcile(); return; }
    if (finished && !modelMatched) {
      model()?.clearMountedIdentity(submittedIdentity, conversationId);
      requestReconcile();
      return;
    }
    for (const delay of [25, 50, 100, 200, 400, 800, 1000]) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (threadsUi.activeId() !== conversationId) {
        if (finished && modelMatched) model()?.clearMountedIdentity(submittedIdentity, conversationId);
        return;
      }
      if (!model()?.holdsChoice(submittedIdentity)) return;
      const messages = await threadsUi.readConversationMessages(conversationId);
      if (messages.some((message) => message?.role === "assistant" && message?.model === submittedIdentity)) {
        model().clearMountedIdentity(submittedIdentity, conversationId);
        requestReconcile();
        return;
      }
    }
  });
}
