// Web addresses a learner pastes into a lesson message. plato opens each one
// (server-side, POST /v1/links/fetch, the same route and SSRF guard the old
// link button used), so what's on the page reaches the coach and the grading
// check; a pasted address by itself shows nothing (Blake, 2026-12-06). Pure.

/** At most this many pasted links are opened per message. */
export const MAX_TYPED_LINKS = 3;

// http(s) addresses; a trailing ) ] . , ; : ! ? or quote is the sentence's, not the address's.
const URL_RE = /\bhttps?:\/\/[^\s<>"'“”‘’]+/gi;
const TRAILING = /[)\].,;:!?'"”’]+$/;

/** The distinct http(s) addresses in `text`, in order, up to `max`. */
export function linksInText(text, max = MAX_TYPED_LINKS) {
  const out = [];
  for (const m of String(text || '').matchAll(URL_RE)) {
    let url = m[0].replace(TRAILING, '');
    // Keep a closing bracket that has its opening one in the address (Wikipedia-style).
    if (m[0].endsWith(')') && (url.match(/\(/g) || []).length > (url.match(/\)/g) || []).length) url += ')';
    if (!out.includes(url)) out.push(url);
    if (out.length >= max) break;
  }
  return out;
}

/** What the coach and the grading check see for a pasted link plato couldn't open. Starts with UNOPENED_PREFIX. */
export const UNOPENED_PREFIX = '[plato could not open a link';
export function unopenedNote({ url, reason }) {
  return `${UNOPENED_PREFIX} the learner pasted: ${url} (${reason || 'it did not load'}). Nothing on that page has been seen, so it shows nothing yet: ask them to check the link opens for anyone, or to send a screenshot.]`;
}
