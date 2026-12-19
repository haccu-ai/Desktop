function inspectResults(query, limit) {
  if (location.hostname === 'consent.google.com') return {challenge:true};
  if (location.origin !== 'https://www.google.com') return {};
  if (location.pathname.startsWith('/sorry/')) return {challenge:true};
  if (/^(before you continue to google|unusual traffic|human verification)/i.test(document.title)) return {challenge:true};
  if (location.origin !== 'https://www.google.com' || location.pathname !== '/search' ||
      new URL(location.href).searchParams.get('q') !== query) return {};
  const checks = document.querySelectorAll('form[action*="/sorry/"],form[action*="consent.google."],#captcha-form');
  if ([...checks].some(form => form.checkVisibility() && form.getClientRects().length)) return {challenge:true};
  const results = [], seen = new Set();
  for (const heading of document.querySelectorAll('#search a h3, #rso a h3, main a h3')) {
    const title = heading.textContent.trim().replace(/\s+/g,' ').slice(0,500);
    let url;
    try {
      url = new URL(heading.closest('a').href);
      if (url.origin === location.origin && url.pathname === '/url') url = new URL(url.searchParams.get('q') ?? url.searchParams.get('url'));
    } catch { continue; }
    if (!title || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.href.length > 8192 ||
        (url.origin === location.origin && /^\/(search|preferences|setprefs|advanced_search|sorry|url)(\/|$)/.test(url.pathname)) || seen.has(url.href)) continue;
    seen.add(url.href); results.push({title,url:url.href});
    if (results.length === limit) break;
  }
  if (results.length) return {results};
  if (/did not match any documents|no results found for|no results containing/i.test(document.querySelector('#topstuff')?.textContent ?? '')) return {results:[],empty:true};
  return {};
}
