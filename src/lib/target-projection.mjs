// C-R11 — shared target identity codec and split projection. Internal
// conversation-product module: not a target store, provider, ninth plugin or
// selection owner. Reused by the model-target HTTP list, G3 media-capability
// lookup, G2-R3 Role Manager lookup and submission target decoding. A request
// model identity is never authority to construct a runtime model.
import { decodeTargetIdentity, encodeHostedIdentity, validTargetPart } from "./model-target-identity.mjs";
export { decodeTargetIdentity, encodeHostedIdentity } from "./model-target-identity.mjs";
const fail = (code, status) => Object.assign(new Error(code), { code, status });

export function createTargetProjection({ readLocalTargets, projectLocalTarget, captureProviderRead, providerSnapshot, resolveHostedTarget }) {
  for (const value of [readLocalTargets, projectLocalTarget, captureProviderRead, providerSnapshot, resolveHostedTarget])
    if (typeof value !== "function") throw fail("MIRA_TARGET_PROJECTION_INVALID", 503);

  async function projectTarget(identity, signal, inventory) {
    if (identity === null) return null;
    signal?.throwIfAborted();
    const record = decodeTargetIdentity(identity);
    if (!record) throw fail("MIRA_TARGET_IDENTITY_INVALID", 400);
    if (record.k === "l") {
      const local = await Promise.resolve(projectLocalTarget(identity));
      signal?.throwIfAborted();
      return local ? Object.freeze(local) : null;
    }
    const capture = await Promise.resolve(resolveHostedTarget({ profileId: record.p, modelId: record.m, signal, inventory }));
    signal?.throwIfAborted();
    return Object.freeze({ identity, kind: "hosted", model: capture.model, profileId: capture.profileId, connectionName: capture.connectionName,
      account:capture.account, revision: capture.revision, generation: capture.generation,
      assertCurrent: capture.assertCurrent, assertHeld: capture.assertHeld });
  }

  // Same lookup with null forbidden; does not itself acquire a use or prompt.
  async function resolveForAdmission(identity, signal) {
    const target = await projectTarget(identity, signal);
    if (!target) throw fail("MIRA_TARGET_UNAVAILABLE", 409);
    return target;
  }

  async function list(signal, inventory) {
    const read = captureProviderRead();
    const snapshot = inventory ?? await Promise.resolve(providerSnapshot());
    read.assertCurrent();
    signal?.throwIfAborted();
    const local = await Promise.resolve(readLocalTargets());
    signal?.throwIfAborted();
    read.assertCurrent();
    const items = [], connectionRevisions = [];
    const seen = new Set();
    const localItems = local?.modelTargets?.items;
    for (const row of Array.isArray(localItems) ? localItems : []) {
      if (!row || !decodeTargetIdentity(row.identity)) throw fail("MIRA_TARGET_PROJECTION_INVALID", 503);
      if (seen.has(row.identity)) throw fail("MIRA_TARGET_IDENTITY_DUPLICATE", 503);
      seen.add(row.identity);
      items.push(row);
    }
    for (const [profiles, compatible] of [[snapshot?.fixed, false], [snapshot?.compatible, true]]) {
      for (const profile of Array.isArray(profiles) ? profiles : []) {
        if (!profile || profile.available !== true) continue;
        if (profile.auth?.configured !== true && !(compatible && profile.authMode === "none")) continue;
        connectionRevisions.push(Object.freeze([profile.id, profile.revision, profile.account ?? null, snapshot.review ?? null]));
        for (const row of Array.isArray(profile.models) ? profile.models : []) {
          if (!row || !validTargetPart(row.id)) continue;
          if (!Number.isSafeInteger(row.contextWindow) || row.contextWindow <= 0) continue;
          if (!Number.isSafeInteger(row.maxTokens) || row.maxTokens <= 0) continue;
          let identity;
          try { identity = encodeHostedIdentity(profile.id, row.id); }
          catch { continue; }
          if (seen.has(identity)) throw fail("MIRA_TARGET_IDENTITY_DUPLICATE", 503);
          seen.add(identity);
          items.push(Object.freeze({ identity, target: Object.freeze({ provider: profile.id, model: row.id }),
            ...(row.transcription === true ? {audio:true} : {}),
            metadata: Object.freeze({ ...(profile.revision !== undefined ? {connectionRevision: profile.revision} : {}), ...(compatible ? { connectionName: profile.name } : {}), id: row.id, name: row.name ?? row.id, provider: profile.id,
              contextWindow: row.contextWindow, input: Object.freeze([...row.input]) }) }));
        }
      }
    }
    const draftDefaultIdentity = local?.modelTargets?.draftDefaultIdentity ?? null;
    const body = { modelTargets: { items, draftDefaultIdentity, connectionRevisions }, model: local?.model ?? null };
    if (Buffer.byteLength(JSON.stringify(body), "utf8") > 33554432) throw fail("MIRA_TARGET_LIST_TOO_LARGE", 503);
    return Object.freeze({ modelTargets: Object.freeze({ items: Object.freeze(items), draftDefaultIdentity, connectionRevisions: Object.freeze(connectionRevisions) }), model: body.model });
  }

  return Object.freeze({ list, projectTarget, resolveForAdmission });
}

export function connectedTargetProjection(localRuntime, providerProfiles) {
  return createTargetProjection({
    readLocalTargets: () => localRuntime.selection.modelTargets(),
    projectLocalTarget: (identity) => localRuntime.projectTarget(identity),
    captureProviderRead: () => providerProfiles.operations.captureRead(),
    providerSnapshot: () => (providerProfiles.mediaSnapshot ?? providerProfiles.snapshot)(),
    resolveHostedTarget: (request) => providerProfiles.resolveHostedTarget(request),
  });
}
