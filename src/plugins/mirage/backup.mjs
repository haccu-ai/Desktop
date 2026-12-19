import { parseAccelerationPreferences } from "./preference-state.mjs";
// mirage's backup part (O3): the acceleration preference, kept with the role assignments.
import { fileBackupPart } from "../../lib/backup-files.mjs";

export const createMirageBackup = ({ dataRoot, readImportRecovery }) => fileBackupPart({ dataRoot, readImportRecovery, owner: "mirage", items: async () => [
  { kind: "models", id: "roles", labelKey: "backup.roles", validate: (_, relative, bytes) => parseAccelerationPreferences(bytes),
    files: ["mirage/acceleration.json"] },
] });
