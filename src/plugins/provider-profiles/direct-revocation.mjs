import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicReplaceFile, durableUnlink } from "../../lib/atomic-file.mjs";
import { profileError } from "./profile-schema.mjs";

const endpoint = "https://auth.openai.com/api/accounts/oauth/revoke";
const unconfirmed = Object.freeze({ unconfirmed: true });

export function createDirectRevocation(directory, fetchFn, {signal: lifetime, track}) {
  const path = join(directory, "chatgpt-pending-revocation.json");
  let active, timer, delay = 30000;
  lifetime.addEventListener("abort", () => clearTimeout(timer), { once: true });

  async function pending() {
    try {
      const value = JSON.parse(await readFile(path, "utf8"));
      if (typeof value?.token === "string" && value.token && typeof value.client_id === "string" && value.client_id)
        return {token:value.token, client_id:value.client_id, token_type_hint:"refresh_token"};
      if (value?.unconfirmed === true && Object.keys(value).length === 1) return unconfirmed;
    } catch (error) { if (error.code === "ENOENT") return; }
    return { damaged:true };
  }
  async function abandon() {
    await atomicReplaceFile(path, JSON.stringify(unconfirmed));
    return true;
  }
  async function attempt() {
    const grant = await pending();
    if (!grant || grant.unconfirmed) return true;
    if (grant.damaged) return abandon();
    let response;
    try {
      response = await fetchFn(endpoint, {
        method:"POST", redirect:"error", body:new URLSearchParams(grant),
        signal:AbortSignal.any([lifetime, AbortSignal.timeout(5000)]),
      });
    } catch { return false; }
    await response.body?.cancel();
    if (response.status >= 500 || response.status === 429) return false;
    if (response.status !== 200) return abandon();
    await durableUnlink(path);
    return true;
  }
  function retry() {
    if (!active) active = track(attempt().catch(() => false).then(done => {
      if (done) { clearTimeout(timer); timer = undefined; }
      if (!done && !timer && !lifetime.aborted) {
        timer = setTimeout(() => { timer = undefined; void retry(); }, delay);
        timer.unref();
        delay = Math.min(delay * 2, 900000);
      }
      return done;
    }).finally(() => { active = undefined; }));
    return active;
  }
  return {
    pending, retry,
    async prepareLogin() {
      if (!await retry()) throw profileError("PROVIDER_REVOCATION_PENDING", 409);
      if ((await pending())?.unconfirmed) await durableUnlink(path);
    },
    async stage(credential, signal) {
      if (!credential?.refresh || !credential.clientId) throw profileError("PROVIDER_CREDENTIAL_STATE_UNREADABLE", 503);
      delay = 30000;
      await atomicReplaceFile(path, JSON.stringify({token:credential.refresh, client_id:credential.clientId,
        token_type_hint:"refresh_token"}), { signal });
    },
  };
}
