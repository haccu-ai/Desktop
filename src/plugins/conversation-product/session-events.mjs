import { emptyAnswer } from "./provider-failure.mjs";
import { isContextOverflow, isRecoverableLength } from "@earendil-works/pi-ai";
import { applyCompactionPressure } from "./submission-context-budget.mjs";
import { publishGenerationProgress } from "./generation-progress.mjs";

// Stateless event composition within conversation-product. The refreshed binding
// context retains lifecycle/records; each existing owner keeps its own policy.
export function handleSessionEvent(context, event, { contextPolicy, continuity, handoff }) {
  const { record, aggregate } = context;
  if (event.type === "message_start") record.terminalProviderReply = null;
  if (event.type === "message_end" && event.message?.role === "assistant") record.terminalProviderReply = ["error","length"].includes(event.message.stopReason) || emptyAnswer(event.message, record.hasTools) ? event.message : null;
  if (event.type === "message_end" && event.message?.role === "assistant" && (
    (event.message.stopReason === "error" && isContextOverflow(event.message)) ||
    (event.message.stopReason === "length" && record.preferences?.automatic &&
      isRecoverableLength(event.message, record.route?.target?.model?.maxTokens)))) {
    // Pi omits a truncated attempt before preparing recovery. Set recovery
    // retention only: Pi alone decides whether to compact and retry.
    applyCompactionPressure(record, record.route.target, contextPolicy, true, event.message.stopReason === "length");
  } else if (event.type === "compaction_end") {
    applyCompactionPressure(record, record.route.target, contextPolicy, false);
  }
  publishGenerationProgress(aggregate, record, event, continuity);
  record.bridge?.onMessageEnd(event);
  handoff.onSessionEvent?.(record, event);
}
