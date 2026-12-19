import { parseRoleState } from "./role-state.mjs";
import { imageChoices, imageOptions } from "./image-options.mjs";
// mirabile's backup part (O3): role assignments and image options.
import { fileBackupPart } from "../../lib/backup-files.mjs";

export const createMirabileBackup = ({ dataRoot, readImportRecovery }) => fileBackupPart({ dataRoot, readImportRecovery, owner: "mirabile", items: async () => [
  { kind: "models", id: "roles", labelKey: "backup.roles", validate: (value, relative, bytes) => relative === "mirabile/roles.json" ? parseRoleState(bytes) : Object.keys(value).every(key => Object.hasOwn(imageChoices, key)) && imageOptions(value),
    files: ["mirabile/roles.json", "mirabile/image-options.json"] },
] });
