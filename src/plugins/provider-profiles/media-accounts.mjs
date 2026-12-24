import { createHash } from "node:crypto";
import { profileError } from "./profile-schema.mjs";

// A media preference belongs to a connection and destination, not its API
// key. Derive it at read/use even after an endpoint-only backup restore.
// Fixed integrations cannot change destination; retain their legacy bindings.
export function mediaDestination({id,baseUrl}) {
  if (baseUrl) return createHash("sha256").update(JSON.stringify([id,baseUrl])).digest("hex");
}

export function mediaProfiles(rows) {
  return Object.freeze(rows.map(row => Object.freeze({...row,account:mediaDestination(row)})));
}

export function assertDestination(profile,expected) {
  if (mediaDestination(profile) !== expected) throw profileError("PROVIDER_TARGET_UNAVAILABLE",409);
}
