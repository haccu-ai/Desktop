import { portableBinding } from "./catalog-import.mjs";
import { fail, plain } from "./catalog-validation.mjs";

export function assertPersonaBundle(bundle) {
  if (bundle.format !== "mira-personas" || ![1, 2].includes(bundle.version) || !Array.isArray(bundle.personas))
    fail("MIRA_PERSONA_FILE_INVALID");
}

export function personaImportFields(input, version, localTargets) {
  if (!plain(input)) fail("MIRA_PERSONA_FILE_INVALID");
  const { localModelKey, ...fields } = input;
  if (localModelKey !== undefined) fields.modelBinding = portableBinding(fields.modelBinding, localModelKey, localTargets, version);
  if (Object.keys(fields).some(k => !["title","instructions","discussionPrompt","colour","modelBinding"].includes(k)))
    fail("MIRA_PERSONA_FILE_INVALID");
  return fields;
}
