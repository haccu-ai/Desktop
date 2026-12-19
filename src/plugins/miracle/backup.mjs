import { valid } from "./config.mjs";
import { normalize } from "./context-policy/budget-settings.mjs";
// miracle's backup part (O3): context preferences, kept with the role assignments.
import { fileBackupPart } from "../../lib/backup-files.mjs";

export const createMiracleBackup = ({ dataRoot, readImportRecovery }) => fileBackupPart({ dataRoot, readImportRecovery, owner: "miracle", items: async () => [
  { kind: "models", id: "roles", labelKey: "backup.roles", validate: (value, relative) => relative === "context-budget.json" ? normalize(value) : valid(value),
    files: ["plugins/miracle/config.json", "context-budget.json"] },
] });
