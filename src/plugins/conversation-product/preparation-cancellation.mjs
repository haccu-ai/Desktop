import { browserMessageCorrelationDigests } from './browser-message.mjs';
import { prepareBrowserNavigation } from './browser-navigation.mjs';
import { beginTurnProjection, finishTurnProjection } from './turn-projection.mjs';

// Browser correlation only: Pi custom entries record a cancelled, admitted
// browser row with no semantic messages. Never manufacture a transcription,
// an assistant answer, or a replacement transcript for an unprocessed upload.
export function recordPreparationCancellation(aggregate) {
  const { intake } = aggregate;
  // A refused preflight leaves the same empty browser placeholder as a
  // cancelled preparation. Otherwise the next request would re-import the
  // rejected prompt (and a fabricated empty answer) as semantic history.
  const refusal = aggregate.failures?.[0];
  const unfit = refusal?.status === 409 && refusal.code === "MIRA_SUBMISSION_CONTEXT_UNFIT";
  if (aggregate.committed || !(aggregate.signal?.aborted || unfit) || intake.requestedMode !== 'user') return 0;
  let recorded = 0;
  for (const record of aggregate.records) {
    if (record.pendingEntryId || !record.manager) continue;
    const manager = record.manager;
    const plan = prepareBrowserNavigation({ manager, body: intake.body, snapshot: intake.snapshot,
      messages: intake.messages, conversationId: intake.conversationId, personaId: record.personaId,
      targetIdentity: record.route?.target.identity ?? intake.body.__mira_target_v1, importedAt: Date.now() });
    // A regeneration already has an admitted user. Unimported or differently
    // branched browser history cannot be silently relabelled as cancellation.
    if (plan.kind !== 'retain') continue;
    const node = intake.snapshot.nodes.find(node => node.id === intake.action.triggerUserId);
    const base = plan.history.ancestor;
    const pendingEntryId = beginTurnProjection(manager, { turnId: aggregate.turnId,
      conversationId: intake.conversationId, personaId: record.personaId, mode: 'user',
      snapshotId: intake.snapshot.snapshotId, basePiEntryId: base, baseBrowserAnchorId: node.parentId });
    const empty = browserMessageCorrelationDigests({ role: "assistant", content: "" });
    finishTurnProjection(manager, { pendingEntryId, ownMessageIds: [], outcome: 'cancelled', replaces: null,
      rows: [{ id: node.id, parentId: node.parentId, kind: 'user', requestMessageSha256: node.requestMessageSha256,
        requestMessageIdentitySha256: null, snapshotId: intake.snapshot.snapshotId, semanticAnchorId: base },
        { id: intake.snapshot.outputAssistantId, parentId: node.id, kind: 'assistant',
          requestMessageSha256: empty.requestMessageSha256, requestMessageIdentitySha256: empty.requestMessageIdentitySha256,
          snapshotId: intake.snapshot.snapshotId, semanticAnchorId: base }] });
    recorded += 1;
  }
  return recorded;
}
