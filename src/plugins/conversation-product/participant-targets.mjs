import { decodeTargetIdentity } from "../../lib/model-target-identity.mjs";

function choiceError(message) {
  return Object.assign(new Error(message), { code: "MIRA_PERSONA_MODEL_CHANGED", status: 409 });
}

export function participantTargets(records, body) {
  const plan = body.__mira_persona_targets_v1;
  if (plan && (!Array.isArray(plan.participants) || plan.participants.length !== records.length))
    throw choiceError("The selected personas changed. Review the selection and send again.");
  if (plan && (plan.chatDefault !== null && !decodeTargetIdentity(plan.chatDefault) ||
      body.__mira_target_v1 !== (plan.chatDefault || plan.participants[0]?.target)))
    throw choiceError("Review the chat model and selected personas, then send again.");
  const local = new Set();
  const identities = records.map((record, index) => {
    const identity = record.persona?.modelBinding ?? (plan ? plan.chatDefault : body.__mira_target_v1);
    const descriptor = decodeTargetIdentity(identity);
    const expected = plan?.participants[index];
    if (!descriptor || (plan || record.persona?.modelBinding) &&
        (expected?.target !== identity || expected?.personaId !== record.personaId || expected?.personaRevision !== record.persona?.revision))
      throw choiceError("The model choice changed. Review the selected personas and send again.");
    if (descriptor.k === "l") local.add(identity);
    return identity;
  });
  if (local.size > 1) {
    const names = records.filter((record, index) => local.has(identities[index])).map(record => record.persona?.title ?? "Chat");
    throw choiceError(names.join(" and ") + " use different local models. Choose one local model or deselect a participant.");
  }
  return identities;
}

async function holdLocal(identity, aggregate, deps) {
  const ready = Promise.withResolvers();
  const lease = deps.localRuntime.withTargetUse({ identity }, aggregate.signal, async facts => {
    ready.resolve({ target: { kind: "local", identity, model: facts.model, displayName: facts.displayName, connectionName: "Local model", revision: facts.generation,
      qualified: facts.model.reasoning === true, assertCurrent: facts.assertCurrent }, use: facts });
    await aggregate.settledPromise;
  });
  deps.ownerTrack(lease.catch(ready.reject));
  return ready.promise;
}

export async function holdParticipantTargets(aggregate, deps) {
  const identities = participantTargets(aggregate.records, aggregate.intake.body);
  const held = new Map();
  const providerUses = new Map();
  aggregate.targetUse = {
    assertCurrent() { for (const { target } of held.values()) target.assertCurrent(); },
    markCleanupDebt(cause) {
      const uses = new Set([...held.values()].map(route => route.use));
      for (const use of uses) use.markCleanupDebt?.(cause);
    },
    release() { for (const use of providerUses.values()) {
      try { use.release(); } catch (cause) { aggregate.markCleanupDebt(cause); }
    } providerUses.clear(); },
  };
  for (const identity of [...new Set(identities)].sort()) {
    if (decodeTargetIdentity(identity).k === "l") {
      try { held.set(identity, await holdLocal(identity, aggregate, deps)); }
      catch (error) {
        if (error.message === "LOCAL_MODEL_TRANSACTION_BUSY")
          throw choiceError("HACCU Desktop is preparing the local model. When it is ready, review the persona’s model and send again.");
        if ((error.code ?? error.message) !== "MIRA_LOCAL_TARGET_UNAVAILABLE") throw error;
        throw choiceError("The selected local model is unavailable. Load it again or change the persona’s model.");
      }
    } else {
      let capture;
      try { capture = await deps.targets.resolveForAdmission(identity, aggregate.signal); }
      catch (error) {
        const participant = aggregate.records.find(record => record.persona?.modelBinding === identity);
        if (!participant || !["MIRA_TARGET_UNAVAILABLE", "PROVIDER_TARGET_UNAVAILABLE"].includes(error?.code)) throw error;
        throw choiceError(participant.persona.title + "’s model is unavailable. Reconnect its provider or choose another model.");
      }
      capture.assertCurrent();
      const planned = aggregate.intake.body.__mira_persona_targets_v1?.participants;
      if (planned?.some(row => row.target === identity && row.connectionRevision !== capture.revision))
        throw choiceError("This provider connection changed. Review its settings and send again.");
      let use = providerUses.get(capture.profileId);
      if (!use) {
        use = deps.providerProfiles.acquireUse(capture.profileId, capture.revision);
        providerUses.set(capture.profileId, use);
      }
      capture.assertHeld(use);
      held.set(identity, { target: { kind: "hosted", identity, model: capture.model, profileId: capture.profileId,
        connectionName: capture.connectionName ?? capture.profileId, revision: capture.revision, assertCurrent: () => capture.assertHeld(use),
        acquireCacheUse() {
          const fresh = deps.providerProfiles.acquireUse(capture.profileId, capture.revision);
          if (fresh.generation !== capture.generation) {
            fresh.release();
            throw choiceError("This provider connection changed.");
          }
          return fresh;
        } }, use });
    }
  }
  aggregate.records.forEach((record, index) => { record.route = held.get(identities[index]); });
  return held;
}
