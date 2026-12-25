/**
 * Facts a WordPress site publishes about itself, added to a page plato opened
 * (#695): published page titles and the theme. They help the coach and the
 * grading check see what a site has on it; they show nothing about who made it
 * or what it was like before, and the block says so.
 *
 * Only the site's own API, at the address the page names and on the page's own
 * origin; no redirects, no sign-in, nothing stored. Anything unexpected returns
 * null and the page is read as usual. WordPress.com's free sites name no API,
 * so they get the page text only.
 */
import { parseHTML } from 'linkedom';
import { assertSafeUrl } from './url-guard.js';

const TIMEOUT_MS = 4_000;
const MAX_JSON_BYTES = 100_000;
export const MAX_FACTS_CHARS = 600;
const MAX_TITLE_CHARS = 60;
const MAX_TITLES = 10;
const HEAD = 'WordPress details from this site’s public list of pages. It does not show who made the site or what it was like before.';

/** The pages endpoint the page names, on its own origin; null otherwise. */
function pagesUrl(html, pageUrl) {
  if (!html.includes('api.w.org')) return null;
  // WordPress names its API in a link whose `rel` is an api.w.org identifier
  // (a name, not a host plato calls).
  const href = parseHTML(html).document.querySelector('link[rel*="//api.w.org/"]')?.getAttribute('href');
  if (!href) return null;
  const api = assertSafeUrl(new URL(href, pageUrl).href);
  if (api.origin !== new URL(pageUrl).origin) return null;
  const route = api.searchParams.get('rest_route');
  if (route !== null) api.searchParams.set('rest_route', `${route.replace(/\/$/, '')}/wp/v2/pages`);
  else api.pathname = `${api.pathname.replace(/\/$/, '')}/wp/v2/pages`;
  api.searchParams.set('per_page', String(MAX_TITLES));
  api.searchParams.set('_fields', 'title,link');
  return api.href;
}

/** A title as one plain line, without the brackets plato's own notes use. */
function plain(rendered) {
  const { document } = parseHTML(`<!DOCTYPE html><html><body>${rendered}</body></html>`);
  return (document.body?.textContent || '').replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();
}

/** By code point, so a character isn't cut in half. */
const clip = (s, n) => Array.from(s).slice(0, n).join('');

/**
 * @param {string} html - the opened page
 * @param {string} pageUrl - its address after redirects
 * @param {{fetch: Function, read: Function}} io - the SSRF-guarded fetch and the capped body reader
 * @returns {Promise<string|null>} at most MAX_FACTS_CHARS
 */
export async function wordPressFacts(html, pageUrl, { fetch, read }) {
  try {
    const url = pagesUrl(html, pageUrl);
    if (!url) return null;
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: 'application/json' } });
    if (res.status !== 200 || !(res.headers.get('content-type') || '').includes('json')) return null;
    const list = JSON.parse(await read(res, MAX_JSON_BYTES));
    const titles = (Array.isArray(list) ? list : []).slice(0, MAX_TITLES)
      .map((p) => (typeof p?.title?.rendered === 'string' ? clip(plain(p.title.rendered), MAX_TITLE_CHARS) : '')).filter(Boolean);
    if (!titles.length) return null;
    const themes = [...new Set([...html.matchAll(/wp-content\/themes\/([a-z0-9_-]{1,60})\//gi)].map((m) => m[1]))].slice(0, 2);
    let block = `${HEAD}${themes.length ? `\nTheme: ${themes.join(', ')}` : ''}\nSome published pages (may not be all): `;
    for (const [i, title] of titles.entries()) {
      const next = `${i ? '; ' : ''}${title}`;
      if (block.length + next.length > MAX_FACTS_CHARS) break;
      block += next;
    }
    return block.slice(0, MAX_FACTS_CHARS);
  } catch {
    return null;
  }
}
