// Project existing Pi records. Never persist a second ledger or infer money
// saved. Cache tokens are counted once; reasoning is part of output.
import {calculateContextTokens} from "@earendil-works/pi-coding-agent";

function add(bucket, usage) {
  const fields = ["input","output","cacheRead","cacheWrite"];
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  const measured = usage && fields.every(k => valid(usage[k]));
  const total = measured ? calculateContextTokens(usage) : usage?.totalTokens;
  if (!valid(total) || !total || !Number.isSafeInteger((bucket.tokens ?? 0) + total)) {
    bucket.partial = true;
    return;
  }
  bucket.tokens = (bucket.tokens ?? 0) + total;
}

export function replyTokens(branch, own, warm) {
  const main = {}, helper = {}, seen = new Set();
  let summaries = [];
  for (const entry of branch) {
    if (entry.type === "usage" && warm.has(entry.id)) add(main,entry.usage);
    if (entry.type === "compaction" || entry.type === "branch_summary") summaries.push(entry);
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user") { summaries = []; continue; }
    if (message.role === "assistant") {
      if (own.has(entry.id)) {
        for (const summary of summaries) add(main,summary.usage);
        add(main,message.usage);
      }
      summaries = [];
      continue;
    }
    if (own.has(entry.id)) countHelper(message,helper,seen);
  }
  return {main,helper};
}

function countHelper(message,helper,seen) {
    if (message.role !== "toolResult" ||
        !["mira_local_worker","seam_delegate"].includes(message.toolName)) return;
    const details = message.details;
    if (details?.provenance !== "managed_mira" || !details.effectVerified ||
        details.toolName !== message.toolName || !details.invocationId || seen.has(details.invocationId)) return;
    seen.add(details.invocationId);
    try {
      const result = JSON.parse(message.content[0].text);
      // A status lookup reports history, not another inference.
      if (["worker","reviewer"].includes(result?.role)) add(helper,result.metrics);
    } catch { helper.partial = true; }
}

// Only completed Pi calls have measured usage. Keep no text or session-wide
// ledger; live values die with the response and never change the saved counts.
const inFlight = new WeakMap();
export function liveTokens(response,event) {
  let tally = inFlight.get(response);
  if (event.type === "message_end" && event.message) {
    if (!tally) {
      tally = {main:{},helper:{},seen:new Set(),messages:new WeakSet()};
      inFlight.set(response,tally);
    }
    const message = event.message;
    if (!tally.messages.has(message)) {
      tally.messages.add(message);
      if (message.role === "assistant") add(tally.main,message.usage);
      else countHelper(message,tally.helper,tally.seen);
    }
  }
  return {mainTokens:tally?.main.tokens,helperTokens:tally?.helper.tokens};
}
