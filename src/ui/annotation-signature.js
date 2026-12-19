// Shared SHA-256 signature helper for annotation records (tickets #510/#513 area).
// report-builder.js computes its own digest() the same way for message passages; this
// module is not imported by report-builder.js (avoids coupling/cycles) but follows the
// same approach so the two modules' stored signatures stay comparable.
export async function digest(value) {
  const bytes = new TextEncoder().encode(value);
  const hashed = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hashed), b => b.toString(16).padStart(2, "0")).join("");
}

const entityKinds = new Set(["thread", "project", "portfolio", "source", "persona", "library"]);

// Entity items are {id:JSON.stringify([kind,String(id)]), kind, name, text:""} - text is
// always empty, so hashing it would collide every entity of every kind on one signature.
export function isEntityItem(item) {
  return entityKinds.has(item?.kind);
}

// Message items (same shape as reportPassages) are signed from their text, exactly like
// report-builder.js's digest(p.text). Entity items are signed from their id, which already
// encodes kind + identity and never changes when the entity is renamed - giving a signature
// that is stable across renames while still being specific to that one entity.
export function annotationSignature(item) {
  return digest(isEntityItem(item) ? item.id : item.text);
}
