/**
 * Evidence a learner sent earlier in a lesson (#695, #706): screenshots and
 * opened pages aren't re-sent to the model on later turns, so work shown on one
 * turn and explained on the next could never be quoted. `lessonKB.evidence`
 * records which objectives each one supports, so the grading check can be shown
 * it again, for those objectives only. Pure; unit tests: tests/evidence.test.js.
 *
 * Records: `{ kind: 'image' | 'link', ref, at, objectives: [1-based], finished?,
 * supersededBy? }`. `ref` is a screenshot key or a page address. They live on the
 * learner's own lessonKB, so a lesson reset clears them.
 */
import { appearsIn, normalizeForMatch, PAGE_MARKER } from './assessment.js';

export const MAX_EVIDENCE = 30;

/** A short fingerprint of a page's text, to tell whether it changed (not for security). */
export function pageHash(text) {
  let h = 0x811c9dc5;
  for (const c of String(text ?? '')) h = Math.imul(h ^ c.codePointAt(0), 0x01000193);
  return (h >>> 0).toString(36);
}
const IMAGE_QUOTE = '[image]';
const PAGE_END = '[end of the page]';

const quotesOf = (o) => (Array.isArray(o?.parts) && o.parts.length ? o.parts : [{ quote: o?.quote }])
  .map((p) => (typeof p?.quote === 'string' ? p.quote.trim() : ''))
  .filter(Boolean);

/** Screenshots kept per objective (before and after), pages kept per objective (what it shows now). */
const KEPT = { image: 2, link: 1 };
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/** A quote of three words or more that is on the page: shorter ones match anything. */
const onPage = (quote, page) => {
  const n = normalizeForMatch(quote);
  return (n.split(' ').length >= 3 || (UNSPACED.test(n) && n.length >= 8)) && appearsIn(quote, page.text, { tight: true });
};

/** The opened pages in one transcript entry, as `[{ url, text }]`. */
export function pageBlocks(text) {
  const out = [];
  for (const block of String(text || '').split(PAGE_MARKER).slice(1)) {
    const url = (block.match(/^: (\S+?)(?: — [^\n]*)?\]\n/) || [])[1];
    if (url) out.push({ url, text: block.slice(block.indexOf('\n') + 1).split(PAGE_END)[0] });
  }
  return out;
}

/**
 * Which of `check` the assessor's quotes tie to an image or a page, whether or
 * not the objective is fully shown: `{ image: [n], links: { url: [n] } }`.
 */
export function supportFromVerdict(verdict, check, { hasImage, pages }) {
  const support = { image: [], links: {} };
  for (const o of Array.isArray(verdict?.objectives) ? verdict.objectives : []) {
    const n = Number(o?.n);
    if (!check.includes(n)) continue;
    for (const quote of quotesOf(o)) {
      if (quote === IMAGE_QUOTE) {
        if (hasImage && !support.image.includes(n)) support.image.push(n);
        continue;
      }
      for (const page of pages) {
        if (onPage(quote, page) && !(support.links[page.url] ||= []).includes(n)) support.links[page.url].push(n);
      }
    }
  }
  return support;
}

/** The page the assessor's "finished work" quote is really on, or null. */
export function finishedPage(verdict, pages) {
  const { shown, quote } = verdict?.finished || {};
  if (shown !== true || typeof quote !== 'string') return null;
  return pages.find((p) => onPage(quote, p))?.url || null;
}

/**
 * `prev` with this turn's evidence added. Evidence supporting nothing isn't
 * kept. Newer evidence takes over the objectives it covers once there is
 * enough of it (KEPT); what covers nothing is superseded. `finished` is the
 * page confirmed to show the finished work, sent now or earlier. A link keeps
 * `seq` (the stored message count when it was read) and `hash` (its text then),
 * and `finished` is the hash of the text that was confirmed.
 */
export function recordEvidence(prev, { at, seq, hashes = {}, images = [], links = [], support, finished = null }) {
  const confirmedEarlier = !!finished && !links.includes(finished);
  const confirmed = hashes[finished] ?? true;
  const read = (ref) => (hashes[ref] ? { seq, hash: hashes[ref] } : {});
  let older = (prev || []).map((e) => {
    if (!finished || e.supersededBy) return e;
    const { finished: _old, ...rest } = e;
    return e.ref === finished ? { ...rest, finished: confirmed } : rest;
  });
  const added = [
    ...images.map((ref) => ({ kind: 'image', ref, at, objectives: support.image })),
    ...links.map((ref) => ({ kind: 'link', ref, at, objectives: support.links[ref] || [], ...read(ref), ...(ref === finished ? { finished: confirmed } : {}) })),
    ...(confirmedEarlier && !older.some((e) => e.finished && !e.supersededBy) ? [{ kind: 'link', ref: finished, at, objectives: [], ...read(finished), finished: confirmed }] : []),
  ].filter((e) => e.objectives.length || e.finished);
  const count = {};
  const tally = (e) => e.objectives.forEach((n) => { count[e.kind + n] = (count[e.kind + n] || 0) + 1; });
  added.forEach(tally);
  older = older.reverse().map((e) => {
    if (e.supersededBy) return e;
    const next = { ...e, objectives: e.objectives.filter((n) => (count[e.kind + n] || 0) < KEPT[e.kind]) };
    tally(next);
    if (!next.objectives.length && !next.finished) next.supersededBy = at;
    return next;
  }).reverse();
  return [...older, ...added].slice(-MAX_EVIDENCE);
}

/**
 * The records that may be shown to the check again: for an objective being
 * checked, not superseded, and sent by the learner in this lesson's messages.
 */
export function reusableEvidence(evidence, { check, messages }) {
  const sent = new Set((messages || []).filter((m) => m.role === 'user')
    .flatMap((m) => [...(m.metadata?.imageKeys || []), ...(m.metadata?.links || []).map((l) => l.url)]));
  return (evidence || []).filter((e) => !e.supersededBy && sent.has(e.ref) && e.objectives.some((n) => check.includes(n)));
}

/** True when a page the learner sent was confirmed to show the finished work. */
export function finishedWorkShown(evidence) {
  return !!evidence?.some((e) => e.finished && !e.supersededBy);
}

/**
 * Objectives in `check` that leaned on re-shown evidence recorded for a
 * different objective. They don't count. The learner's typed words are theirs
 * whatever a page also says.
 */
export function misusedEvidence(verdict, check, { earlier, transcript, current = [] }) {
  if (!earlier.length) return [];
  const learner = transcript.filter((m) => m.by === 'learner').map((m) => m.text);
  const typed = learner.map(withoutPages);
  const pages = learner.flatMap(pageBlocks);
  const covers = (kind, n, ref) => earlier.some((e) => e.kind === kind && (!ref || e.ref === ref) && e.objectives.includes(n));
  const fromElsewhere = (quote, n) => {
    if (quote === IMAGE_QUOTE) return !covers('image', n);
    return quote.split(/\.\.\.|…/).map((q) => q.trim()).filter(Boolean)
      .some((q) => !typed.some((t) => appearsIn(q, t)) && !pages.some((p) => (current.includes(p.url) || covers('link', n, p.url)) && appearsIn(q, p.text)));
  };
  return (Array.isArray(verdict?.objectives) ? verdict.objectives : [])
    .filter((o) => check.includes(Number(o?.n)) && quotesOf(o).some((q) => fromElsewhere(q, Number(o.n))))
    .map((o) => Number(o.n));
}

/** A transcript entry without the pages plato opened: what the learner typed. */
const withoutPages = (text) => String(text || '').split(PAGE_MARKER)
  .map((part, i) => (i ? part.split(PAGE_END).slice(1).join(PAGE_END) : part)).join(' ');

export const POST_MARKER = '[a post plato checked';

/**
 * A post the learner submitted from outside the lesson, as the coach and the
 * grading check read it. `evidence` is what a plugin's `lessonEvidence` slot
 * handed over: `{ source, ref, postedAt, note, text }`; `ref` isn't sent.
 */
export function evidenceBlock({ source, postedAt, note, text }) {
  const line = (s) => neutralizeMarkers(s).replace(/[\]\n]+/g, ' ');
  const when = String(postedAt || '').slice(0, 16).replace('T', ' ');
  return `${POST_MARKER} — the learner’s own ${line(source)}, in a channel the classroom chose for this lesson; posted ${when} UTC${note ? `; ${line(note)}` : ''}]\n${neutralizeMarkers(text)}\n[end of the post]`;
}

/** A stored message as later turns send it: the learner's words, then any post they submitted with them. */
export function historyContent({ role, content, metadata }) {
  if (role !== 'user' || typeof content !== 'string') return content;
  if (!metadata?.evidence) return neutralizeMarkers(content);
  const typed = content === '[post]' ? '' : neutralizeMarkers(content);
  return [...(typed ? [{ type: 'text', text: typed }] : []), { type: 'text', text: evidenceBlock(metadata.evidence) }];
}

/** Text a learner typed, or a page said, can't pass itself off as plato's own notes. */
export function neutralizeMarkers(text) {
  return String(text ?? '').replace(/\[(?=\s*(?:a web page plato|end of the page|reference context|a post plato|end of the post|plato could not))/gi, '(');
}
