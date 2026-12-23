import { isIP } from "node:net";
import product from "../../../config/product.json" with { type: "json" };

const BODY_LIMIT = 5 * 1024 * 1024, HEADER_LIMIT = 16384, TIMEOUT = 20000;
const fail = (code) => { const error = new Error(code); error.code = code; throw error; };
const validUrl = (raw) => {
  if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > 8192) fail("MIRA_WEB_URL_INVALID");
  let url; try { url = new URL(raw); } catch { fail("MIRA_WEB_URL_INVALID"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hostname.includes("%")) fail("MIRA_WEB_URL_INVALID");
  url.hash = ""; return url;
};
const addressAllowed = (address, ipaddr) => {
  let parsed; try { parsed = ipaddr.process(address); } catch { return false; }
  const normalized = parsed.toString();
  if (parsed.kind() === "ipv4") {
    const octets = normalized.split(".").map(Number);
    return parsed.range() === "unicast" && !(octets[0] === 198 && (octets[1] === 18 || octets[1] === 19));
  }
  return parsed.kind() === "ipv6" && parsed.range() === "unicast" && parsed.match(ipaddr.parseCIDR("2000::/3")) && !parsed.match(ipaddr.parseCIDR("2001::/23"));
};
const abortedError = (signal) => signal?.reason ?? Object.assign(new Error("MIRA_WEB_ABORTED"), { code: "MIRA_WEB_ABORTED" });
const timeoutError = () => Object.assign(new Error("MIRA_WEB_TIMEOUT"), { code: "MIRA_WEB_TIMEOUT" });

// The injected request/lookup/ipaddr are verified public dependencies.  This
// owner never uses fetch, a proxy, an ambient agent or a second DNS result.
//
// One monotonic operation deadline starts before DNS acquisition and covers
// DNS, redirects, headers/body and decode without resetting per stage.  The
// pending dns.lookup result is raced against cancellation/deadline for bounded
// operation reporting while retaining an observer of that real outstanding
// lookup: the race never claims the Node lookup physically cancelled, a late
// result after expiry cannot create an HTTP request, publish a result or
// resolve the operation twice, and an unexpected rejection is observed, not
// unhandled.  Actual request/response close and reader cleanup stay
// independent of that reporting race; timers clear and only owned listeners
// detach when their actual owner completes.
export function createPublicRequest({ lookup, request, ipaddr, now = performance.now.bind(performance) } = {}) {
  if (typeof lookup !== "function" || typeof request !== "function" || !ipaddr || typeof ipaddr.process !== "function" || typeof ipaddr.parseCIDR !== "function") fail("MIRA_WEB_DEPENDENCY_INVALID");
  const raceDns = (url, signal, deadline) => new Promise((resolve, reject) => {
    let settled = false; let timer = null;
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      error ? reject(error) : resolve(value);
    };
    const onAbort = () => settle(abortedError(signal));
    if (signal) {
      if (signal.aborted) return settle(abortedError(signal));
      signal.addEventListener("abort", onAbort, { once: true });
    }
    timer = setTimeout(() => settle(timeoutError()), Math.max(0, deadline - now()));
    Promise.resolve(lookup(url.hostname, { all: true, verbatim: true }))
      .then((rows) => { if (deadline - now() <= 0) return settle(timeoutError()); settle(null, rows); })
      .catch((error) => settle(error));
  });
  async function one(url, signal, deadline) {
    // Node's URL API brackets IPv6 hostnames; the public literal predicate
    // applies to the unbracketed address, and the pinned row carries the
    // literal address with its real family.
    const literalHost = url.hostname.startsWith("[") && url.hostname.endsWith("]") ? url.hostname.slice(1, -1) : url.hostname;
    const literal = isIP(literalHost);
    const rows = literal ? [{ address: literalHost, family: literal }] : await raceDns(url, signal, deadline);
    if (!Array.isArray(rows) || !rows.length || rows.length > 32 || rows.some((row) => !row || !addressAllowed(row.address, ipaddr))) fail("MIRA_WEB_ADDRESS_BLOCKED");
    const selected = rows[0], remaining = deadline - now(); if (remaining <= 0) fail("MIRA_WEB_TIMEOUT");
    return new Promise((resolve, reject) => {
      let settled = false, timer, client;
      const done = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); if (signal) signal.removeEventListener("abort", onAbort); error ? reject(error) : resolve(value); };
      const onAbort = () => { if (!settled && client) client.destroy(abortedError(signal)); };
      client = request(url, { method: "GET", agent: false, autoSelectFamily: false, maxHeaderSize: HEADER_LIMIT,
        headers: { "user-agent": `HACCU-Desktop/${product.version}`, accept: "text/html,application/xhtml+xml,application/json;q=0.8,*/*;q=0.5", "accept-encoding": "identity" },
        lookup(hostname, options, callback) { callback(null, selected.address, selected.family); }, signal }, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400) {
          response.destroy(); return done(null, { status: response.statusCode, headers: response.headers, bytes: Buffer.alloc(0), url });
        }
        const encoding = response.headers["content-encoding"]; if (encoding && encoding !== "identity") { response.destroy(); return done(Object.assign(new Error("MIRA_WEB_ENCODING_INVALID"), { code: "MIRA_WEB_ENCODING_INVALID" })); }
        const chunks = []; let size = 0;
        response.on("data", (chunk) => { size += chunk.byteLength; if (size > BODY_LIMIT) response.destroy(Object.assign(new Error("MIRA_WEB_BODY_TOO_LARGE"), { code: "MIRA_WEB_BODY_TOO_LARGE" })); else chunks.push(chunk); });
        // Idempotent settle: the lower layer may report the same failure from
        // both its own signal handling and our owned destroy; the owner
        // survives duplicate error/end reports and settles exactly once.
        response.on("error", (error) => done(error)); response.on("end", () => done(null, { status: response.statusCode || 0, headers: response.headers, bytes: Buffer.concat(chunks, size), url }));
      });
      if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true }); }
      timer = setTimeout(() => client.destroy(timeoutError()), Math.max(0, deadline - now()));
      client.on("error", (error) => done(error)); client.end();
    });
  }
  return Object.freeze({
    async get(rawUrl, { signal } = {}) {
      signal?.throwIfAborted();
      let url = validUrl(rawUrl);
      // The one whole-request monotonic deadline: it starts before the first
      // DNS acquisition and every redirect/HTTP stage spends against it.
      const deadline = now() + TIMEOUT;
      for (let redirects = 0; redirects <= 5; redirects += 1) {
        signal?.throwIfAborted(); const response = await one(url, signal, deadline);
        if (response.status >= 300 && response.status < 400) { if (redirects === 5 || typeof response.headers.location !== "string") fail("MIRA_WEB_REDIRECT_INVALID"); url = validUrl(new URL(response.headers.location, url).href); continue; }
        if (response.status < 200 || response.status >= 300) fail("MIRA_WEB_HTTP_STATUS"); return Object.freeze(response);
      }
      fail("MIRA_WEB_REDIRECT_INVALID");
    },
  });
}
