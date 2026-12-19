import { validateProfileStore } from "./profile-schema.mjs";
// provider-profiles' backup part (O3): compatible endpoints, which hold no
// keys; Pi's credential store is not this owner's and is never listed.
import { join } from "node:path";
import { countIn, fileBackupPart } from "../../lib/backup-files.mjs";

export const createProviderBackup = ({ dataRoot, readImportRecovery }) => fileBackupPart({ dataRoot, readImportRecovery, owner: "provider-profiles", items: async () => [
  { kind: "models", id: "endpoints", labelKey: "backup.endpoints", validate: value => validateProfileStore(value),
    files: ["provider-profiles/profiles.json"],
    meta: { key: "backup.endpointsMeta", values: [await countIn(join(dataRoot, "provider-profiles", "profiles.json"), (value) => value.profiles)] } },
] });
