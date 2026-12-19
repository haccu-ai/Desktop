const verificationSelector = 'form[action*="/sorry/"],form[action*="consent.google."],#captcha-form';
// Project only actual rendered Google result links. Chromium, not HTTP fetch,
// supplies this document; page text and links remain untrusted source material.
export function createGoogleResults(cheerio) {
  return ({ html, query, maxResults = 5 }) => {
    if (typeof html !== 'string' || Buffer.byteLength(html) > 5 * 1048576) throw Error('MIRA_WEB_SEARCH_RESPONSE_TOO_LARGE');
    const $ = cheerio.load(html), title = $('title').text(), body = $('body').text();
    const hasResults = $('#search a:has(h3), #rso a:has(h3), main a:has(h3)').length > 0;
    const verification = $(verificationSelector).length > 0 || (!hasResults && /unusual traffic|not a robot|human verification|before you continue to google|our systems have detected/i.test(title + '\n' + body));
    if (verification) return { isError: true, structuredContent: { miraSearchVerificationRequired: true }, content: [{ type: 'text', text: 'MIRA_WEB_SEARCH_BLOCKED: Google requires consent or human verification. No search results were received. HACCU Desktop will show a verification dialog. Complete the Google check there. HACCU Desktop will close that window and continue this search automatically. Do not report this as an empty search or retry repeatedly.' }] };
    const results = [], seen = new Set();
    $('#search a:has(h3), #rso a:has(h3), main a:has(h3)').each((_, element) => {
      const a = $(element); let url;
      try {
        url = new URL(a.attr('href'), 'https://www.google.com');
        if (url.origin === 'https://www.google.com' && url.pathname === '/url') url = new URL(url.searchParams.get('q') ?? url.searchParams.get('url'));
      } catch { return; }
      const heading = a.find('h3').first().text().replace(/\s+/g, ' ').trim();
      const googleUi = /^(?:www\.)?google\.[a-z.]+$/.test(url.hostname) && /^\/(search|preferences|setprefs|advanced_search|sorry|url)(?:\/|$)/.test(url.pathname);
      if (!heading || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || googleUi || url.href.length > 8192 || seen.has(url.href)) return;
      seen.add(url.href);
      if (results.length < maxResults) results.push({ title: heading.slice(0, 500), url: url.href });
    });
    if (!results.length) {
      const empty = /did not match any documents|no results found for|no results containing/i.test($('#topstuff').text());
      return { isError: !empty, content: [{ type: 'text', text: empty ? `Google reports no matching documents for: ${query}` : 'MIRA_WEB_SEARCH_UNAVAILABLE: Google rendered no recognizable search-result entries. No results were received; do not invent sources or retry repeatedly.' }] };
    }
    return { content: [{ type: 'text', text: JSON.stringify({ provider: 'Google (HACCU Desktop local browser)', query, results }) }] };
  };
}

// Read only a completed Google result page; never return consent/sign-in DOM.
export const verifiedResultsExpression = query => `(() => {
 if (location.origin !== 'https://www.google.com' || location.pathname !== '/search' || new URL(location.href).searchParams.get('q') !== ${JSON.stringify(query)}) return null;
 if (document.querySelector(${JSON.stringify(verificationSelector)})) return null;
 const ready = document.querySelector('#search a h3, #rso a h3, main a h3') || /did not match any documents|no results found for|no results containing/i.test(document.querySelector('#topstuff')?.textContent || '');
 return ready ? document.documentElement.outerHTML : null;
})()`;
