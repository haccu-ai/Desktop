import {liveTokens} from "./reply-tokens.mjs";
import { estimateTokens } from "@earendil-works/pi-coding-agent";

// Presentation only. Pi owns the stream, token estimator, history and retries.
// No polling, second iterator, model request or durable transcript mutation.
export function publishGenerationProgress(aggregate, record, event, continuity) {
  const sse = aggregate?.sse;
  if (!sse || sse.terminal || aggregate.cancelling) return;
  try {
    let phase = "generating", tokens = 0, estimated = true;
    const now = performance.now();
    let retry, percent;
    if (aggregate.records && !aggregate.records.includes(record)) return;
    const counts = liveTokens(aggregate,event);
    if (event.type === "prompt_progress") {
      // llama's processed count already includes cached input. Never count this as output.
      const { processed, total } = event.progress;
      if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(processed) || processed < 0 || processed > total) return;
      phase = "prefill"; estimated = false;
      percent = Math.floor(100 * processed / total);
    } else if (event.type === "auto_retry_start") {
      const { attempt, maxAttempts } = event;
      if (!Number.isSafeInteger(attempt) || !Number.isSafeInteger(maxAttempts) || attempt < 1 || attempt > maxAttempts) return;
      phase = "retrying";
      retry = { attempt, maxAttempts };
    } else if (event.type === "auto_retry_end") phase = "retry-ended";
    else if (event.type === "message_update" || event.type === "message_end") {
      const message = event.message;
      if (message?.role !== "assistant") return;
      if (event.type === "message_update" && now - (record.progressAt ?? -Infinity) < 250) return;
      const actual = message.usage?.output;
      if (event.type === "message_end" && Number.isSafeInteger(actual) && actual >= 0) {
        tokens = actual; estimated = false;
      } else tokens = estimateTokens(message);
    } else if (event.type === "compaction_start") phase = "compacting";
    else if (event.type !== "compaction_end" && !(event.type === "agent_start" && aggregate.records?.length > 1)) return;
    if (!Number.isSafeInteger(tokens) || tokens < 0) return;
    const value = { v: 1, phase, tokens, estimated, ...retry, ...counts };
    if (phase === "prefill") value.percent = percent;
    // Only the displayable Pi thinking block, never signatures, tool arguments
    // or the eventual answer. Replace this bounded preview on each progress tick.
    if (event.type === "message_update" && !aggregate.conferenceRows && Array.isArray(event.message.content)) {
      const block = event.message.content.findLast(part => part.type === "thinking" && !part.redacted);
      if (typeof block?.thinking === "string" && block.thinking) value.preview = block.thinking.slice(-1024).replace(/^[\uDC00-\uDFFF]/, "");
    }
    if (aggregate.records?.length > 1 && record.persona) {
      value.speaker = record.persona.title; value.position = record.index + 1; value.total = aggregate.records.length;
    }
    continuity.append(sse.segment, new TextEncoder().encode(`data: ${JSON.stringify({ choices: [], mira_generation_progress: value })}\n\n`));
    if (phase !== "prefill") record.progressAt = now;
  } catch { /* Optional progress cannot fail a conversation or replace its result. */ }
}
