const fail = (code, message = code) => { const error = new Error(message); error.code = code; throw error; };
// Bound individual tool replies; explicit paging preserves access to long sources.
export const WEB_PAGE_CHARACTERS = 6000;
const whitespace = (value) => String(value).replace(/\s+/g, " ").trim();
// Parsing consumes only bytes already admitted by public-request. It has no
// network, URL or DNS authority of its own.
export function createWebReadable({ cheerio } = {}) {
  if (!cheerio || typeof cheerio.load !== "function") fail("MIRA_WEB_READABLE_DEPENDENCY_INVALID");
  return Object.freeze({
    read({ url, contentType = "", bytes, maxCharacters = WEB_PAGE_CHARACTERS, offset = 0 } = {}) {
      if (typeof url !== "string" || !(bytes instanceof Uint8Array) || !Number.isSafeInteger(maxCharacters) || maxCharacters < 1000 || maxCharacters > 50000 || !Number.isSafeInteger(offset) || offset < 0) fail("MIRA_WEB_READABLE_INVALID");
      // Strict UTF-8: a malformed body is an explicit failure, never decoded
      // with invisible replacement characters.
      let body;
      try { body = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { fail("MIRA_WEB_READABLE_INVALID"); }
      let text;
      if (/\bhtml\b/i.test(contentType)) {
        const $ = cheerio.load(body); $("script,style,noscript,svg,nav,footer").remove();
        for (const selector of ["main", "article", "body"]) {
          text = whitespace($(selector).first().text()); if (text) break;
        }
      }
      else text = body.trim();
      // The same explicit-empty law the search projection applies: an empty
      // readable body is a failure, never a successful empty string.
      if (!text) fail("MIRA_WEB_READABLE_EMPTY");
      if (offset > text.length || offset > 0 && /[\uDC00-\uDFFF]/.test(text[offset]) && /[\uD800-\uDBFF]/.test(text[offset - 1])) fail("MIRA_WEB_READABLE_RANGE");
      if (offset === text.length) return `Source: ${url}\n\n[End of source: ${text.length} characters.]`;
      let end = Math.min(text.length, offset + Math.min(maxCharacters, WEB_PAGE_CHARACTERS));
      // Keep UTF-16 surrogate pairs intact across page boundaries.
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end--;
      const next = end < text.length ? ` Next offset: ${end}. Read that offset to continue this source.` : " End of source.";
      const note = offset === 0 && end === text.length ? ""
        : `\n\n[${end < text.length ? "Truncated page" : "Final page"}: showing characters ${offset + 1}-${end} of ${text.length}.${next}]`;
      return `Source: ${url}\n\n${text.slice(offset, end)}${note}`;
    },
  });
}
