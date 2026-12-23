import { convertMessages } from "@earendil-works/pi-ai/api/openai-completions";
import { estimateTokens } from "@earendil-works/pi-coding-agent";
import { continuationInstruction } from "./continuation.mjs";
import { userContentText } from "./submission-publication.mjs";
import { standingText } from "./prompt.mjs";
import { savedSummaryVerified, sessionMark, wholeTurnKeep } from "./compaction-retention.mjs";

const fail = code => Object.assign(new Error(code), { code, status: 409 });

// R03-F: the one compaction-settings computation — the actual selected
// native-summary class and the actual model ceiling — shared by the
// preflight and the branch-summary scope.
export const compactionSettings = (record, target, deps, pressure = false) => {
  // F-02: Qc comes from the MIRACLE-owned frozen context-policy method —
  // the one owner law — via the injected dependency, never a direct
  // cross-plugin import.
  const Qc = deps.contextPolicy.semanticOutputFloor({ kind: targetKindFor(target), model: target.model, reasoningLevel: record.requestedLevel, qualifiedNumeric: target.qualified === true });
  const native = record.session?.nativeContextSettings;
  if (record.preferences.automatic && native?.compaction.enabled === false) {
    return { S: native.compaction.reserveTokens, Qc, compactionFit: false, overrides: native };
  }
  // A reserve larger than the remaining local window can trigger Pi before
  // even one turn is releasable. Use the existing small-window policy there.
  const smallLocal = target.kind === "local" && native?.compaction.enabled &&
    native.compaction.reserveTokens > record.preferences.C / 2;
  if (record.preferences.automatic && native && !smallLocal && native.compaction.reserveTokens < record.preferences.C) {
    const S = native.compaction.reserveTokens;
    // Pressure keeps Pi's native settings but caps the retained tail at H, as the explicit limits do.
    const overrides = pressure ? { ...native, compaction: { ...native.compaction, keepRecentTokens: Math.min(native.compaction.keepRecentTokens, record.preferences.H) } } : native;
    return { S, Qc, compactionFit: native.compaction.enabled && S >= 2 * Qc && target.model.maxTokens >= Qc, overrides };
  }
  // Explicit product limits, or a local context too small for the vendor reserve.
  return deps.contextPolicy.compaction({ preferences: Object.freeze({ C: record.preferences.C, H: record.preferences.H, M: record.preferences.M, automatic: record.preferences.automatic }), Qc, modelMaxTokens: target.model.maxTokens, pressure });
};
const targetKindFor = (target) => target.model.provider === "llama.cpp" && target.model.api === "openai-completions" ? "local" : target.model.api === "openai-completions" ? "completions" : target.model.api === "openai-responses" ? "responses" : target.model.api === "openai-codex-responses" ? "codex" : target.model.api === "anthropic-messages" ? "anthropic" : undefined;
// The incoming contribution includes the system only for an empty history;
// Pi usage already counts the previous system and tools. Include the actual
// transformed current user content and the documented hosted-append
// continuation instruction where applicable. No historical usage added.
const incomingMessages = (aggregate, record, includeSystem) => {
  const user = record.route.userContent ? [{ type: "text", text: record.route.userContent.text }, ...record.route.userContent.images] : userContentText(aggregate.intake);
  const contribution = { role: "user", content: user };
  const current = record.route.target.kind === "local" && record.route.userContent?.images.length
    ? convertMessages(record.route.use.model, { messages: [contribution] }, record.route.use.model.compat)
    : [contribution];
  const messages = [...(includeSystem ? [{ role: "system", content: record.systemPrompt }] : []), ...current];
  if (aggregate.intake.requestedMode === "append" && record.route.target.kind === "hosted") messages.push({ role: "user", content: continuationInstruction });
  return messages;
};
// R03-F: the exact K0/K1 preflight — actual public usage (unknown stays
// tokens:null), the incoming-only exact count or conservative estimate,
// the real compaction overrides and fit, at most one public compact.
export async function runPreflight(aggregate, record, target, deps) {
  const auto = record.preferences.automatic && record.preferences.C === target.model.contextWindow;
  const hostedAuto = auto && target.kind === "hosted";
  const hasCompactableHistory = !hostedAuto && record.manager.getBranch().some((entry) => entry.type === "message");
  const compaction = compactionSettings(record, target, deps);
  record.session.applyContextOverrides(compaction.overrides);
  if (hostedAuto) {
    return { decision: "final_gate_required" };
  }
  const guided = standingText(aggregate.projectAccess?.contributions ?? []);
  const usage = record.session.getContextUsage();
  if (auto && hasCompactableHistory && usage.tokens === null) return { decision: "final_gate_required", finalGateRequired: true };
  // Pi owns its summary threshold (S). Only ask it to make room ahead
  // of an incoming local turn for the product headroom and reply floor.
  // preflight's strict inequality already reserves one output token.
  const H = auto ? Math.min(record.preferences.C - 1, record.preferences.H + compaction.Qc - 1) : compaction.S;
  // Pi usage already includes the prior system/tools payload. Count only
  // the new user contribution when that usage is known; the first turn
  // includes its system prompt. Unknown usage still reaches the exact gate.
  const messages = incomingMessages(aggregate, record, !hasCompactableHistory);
  const tokens = target.kind === "local" ? await record.route.use.countPayload({ model: record.route.use.model.id, messages }, { signal: aggregate.signal })
    : messages.reduce((total, message) => total + (estimateTokens(message) ?? 0), 0);
  const preflight = (current, attempted, added = 0) => deps.contextPolicy.preflight({ C: record.preferences.C, H, currentUsage: { tokens: current.tokens, historyEmpty: !hasCompactableHistory }, incoming: { kind: target.kind === "local" ? "local_exact" : "hosted_estimate", tokens: tokens + added }, hasCompactableHistory, compactionFit: compaction.compactionFit, compactionAttempted: attempted });
  const today = preflight(usage, false);
  // Standing text is counted once more than Pi's last usage, only to decide whether to start.
  const added = guided && hasCompactableHistory ? estimateTokens({ role: "user", content: [{ type: "text", text: guided }] }) ?? 0 : 0;
  const guarded = added ? preflight(usage, false, added) : today;
  const optional = today.decision !== "compact_once" && guarded.decision === "compact_once";
  let verdict = optional ? guarded : today;
  if (verdict.decision === "compact_once") {
    // At most one public compact under this admitted semantic scope; the
    // fresh usage reread and reevaluation happen after real settlement.
    // This explicit make-room request must release older history even on
    // small contexts whose system/tool overhead dominates the payload.
    // Use Pi's public retention setting for this one summary; Pi still
    // chooses the cut, writes the summary and retains its native tail.
    const oversizedImport = target.kind === "local" && usage.tokens > record.preferences.C &&
      record.manager.getBranch().some(entry => entry.type === "custom" && entry.customType === "mira.browser.correlation.v1" && entry.data?.importProvenance);
    const keep = guided || oversizedImport ? wholeTurnKeep(record.manager.buildSessionContext().messages, record.preferences.C) : null;
    record.session.applyContextOverrides(keep === null ? compactionSettings(record, target, deps, true).overrides : { ...compaction.overrides, compaction: { ...compaction.overrides.compaction, keepRecentTokens: keep } });
    let failed = false, failure, mark;
    try {
      const persona = record.persona?.instructions;
      const focus = record.session.memory?.compactionFocus?.(persona) ?? persona;
      if (guided) mark = sessionMark(record.manager);
      await record.session.compact(focus);
    } catch (error) { failed = true; failure = error; } finally { record.session.applyContextOverrides(compaction.overrides); }
    let unchanged = false;
    if (failed) {
      // A compaction that left the session untouched (optional) or saved a verified summary is not an error.
      const current = mark && !aggregate.signal.aborted && !record.session.isRetiring && (() => { try { record.operation.assertCurrent(); return true; } catch { return false; } })();
      unchanged = current && optional && record.manager.getLeafId() === mark.leafId && record.manager.getEntries().length === mark.entries;
      if (!unchanged && !(current && savedSummaryVerified(record.manager, mark, record.session.session?.messages))) throw failure;
    }
    verdict = unchanged ? today : preflight(record.session.getContextUsage(), true);
  }
  if (verdict.decision === "unfit") throw Object.assign(fail("MIRA_SUBMISSION_CONTEXT_UNFIT"), guided ? { largerContextRequired: true } : {});
  return verdict;
}

// Change only Pi's supported settings; Pi owns compaction and its single retry.
export function applyCompactionPressure(record, target, contextPolicy, pressure, truncated = false) {
  if (!record?.session || record.session.isRetiring || !record.preferences || !target?.model) return;
  const { overrides } = compactionSettings(record, target, { contextPolicy }, pressure);
  // For a truncated direct answer, keep the entire outstanding user input
  // and cross its boundary by one token. At exactly the message size Pi can
  // summarise the request itself (omitted-attempt suffix). Pi chooses the
  // legal cut; don't adjust mixed tool exchanges or ordinary compactions.
  if (pressure && truncated && record.preferences.automatic && !record.hasTools) {
    const messages = record.manager?.buildSessionContext().messages;
    const last = messages?.at(-1);
    const input = last?.stopReason === "length" ? messages.at(-2) : last;
    if (input?.role === "user") {
      const keepRecentTokens = estimateTokens(input) + 1;
      record.session.applyContextOverrides({ ...overrides, compaction: { ...overrides.compaction, keepRecentTokens } });
      return;
    }
  }
  record.session.applyContextOverrides(overrides);
}
