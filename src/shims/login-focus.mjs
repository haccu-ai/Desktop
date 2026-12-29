import { randomUUID } from "node:crypto";
import { encodedRequest } from "./native-files.mjs";

// Private subscription completion effect. No file-action or renderer capability,
// no caller-selected window. Only a completed login may restore browser state.
export async function restoreLoginFocus(app, loadWindowsUrlHost, signal, { loginId, complete } = {}) {
  signal?.throwIfAborted();
  if (!loadWindowsUrlHost) return app.runLinuxRestoreFocus({signal});
  const [supervisor, script] = await loadWindowsUrlHost("login-return");
  signal?.throwIfAborted();
  const operationId = randomUUID(), kind = "restore-focus";
  const encodedCommand = encodedRequest(script, {
    version:1, operationId, kind, target:"focus", subject:loginId ? (complete ? "done:" : "drop:") + loginId : null
  });
  await app.runWindowsDesktopChild({operationId,kind,signal,supervisor,encodedCommand});
}
