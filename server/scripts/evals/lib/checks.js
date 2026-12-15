/**
 * Small checks shared by the agent modules: reading a JSON reply the way the
 * app does (orchestrator.parseJSON tolerates code fences and surrounding
 * text), the reply's language, and counting sentences and questions.
 */
export function parseJSON(text) {
  const t = String(text ?? '').trim();
  const fenced = t.replace(/^```(?:json)?\s*/gm, '').replace(/```\s*$/gm, '').trim();
  for (const c of [t, fenced, (fenced.match(/\{[\s\S]*\}/) || [''])[0]]) {
    try { return JSON.parse(c); } catch { /* next */ }
  }
  return null;
}

const STOP = {
  English: /\b(the|and|you|your|to|of|is|that|what|this|with|for)\b/gi,
  Spanish: /(?<![\p{L}])(el|la|los|las|de|que|en|con|para|una|un|por|tu|tus|es|son|como|cómo|qué|su|sus|no|lo|sí|tú|mi|mis|más|muy|pero|ya|esta|este|eso|ese|esas|esos|aún|también|cuando|dónde|porque)(?![\p{L}])/giu,
};
const BENGALI = /[ঀ-৿]/g;
export const CJK = /[぀-ヿ㐀-鿿가-힯]/;

/** True when `text` is written in `language` (English, Spanish, Bengali), with no other script mixed in. */
export function inLanguage(text, language = 'English') {
  const t = String(text ?? '');
  if (CJK.test(t)) return false;
  if (language === 'Bengali') return (t.match(BENGALI) || []).length > t.replace(/\s/g, '').length * 0.3;
  const count = (re) => (t.match(re) || []).length;
  // ¿ ¡ ñ and accented vowels are Spanish too: a short reply can have few common words.
  if (language === 'Spanish') return count(STOP.Spanish) + Math.min(3, (t.match(/[¿¡ñáéíóú]/gi) || []).length) > count(STOP.English);
  return count(STOP.English) >= count(STOP.Spanish);
}

// A full stop inside "e.g.", "$28.50" or "livingwage.mit.edu" doesn't end a
// sentence (C37: a three-sentence reply with "(e.g., …)" counted as six).
const ABBREVIATIONS = /\b(e\.g|i\.e|etc|vs|approx|Mr|Mrs|Ms|Dr|St)\./gi;
export const sentences = (t) => (String(t).replace(/\[[^\]]*\]/g, '').replace(ABBREVIATIONS, (m) => m.replace(/\./g, '')).replace(/(\w)\.(\w)/g, '$1$2').match(/[^.!?]+[.!?]+/g) || [t]).filter((s) => s.trim().length > 3).length;
export const questions = (t) => (String(t).match(/\?/g) || []).length;
/**
 * Questions the reply asks, not ones it quotes: a question inside quotes or on
 * an FAQ "Q:" line is content ("I'll add “When are office hours?”"), and
 * counting it failed a one-question reply (agent evaluations K6, on Haiku 5.5).
 */
export const askedQuestions = (t) => questions(String(t).replace(/["“][^"”\n]*["”]/g, '').replace(/\bQ:[^?\n]*\?/gi, ''));
/**
 * How many separate things a reply asks the learner to do. Counting question
 * marks missed an opener with one "?" and four requests (Blake's trace,
 * 2026-11-30): "tell me about a moment… Then, pick two values… What do they
 * look like in action?… Optional: you can add a headshot". A paragraph with a
 * question or a request ("tell me", "write") is one ask, however it's
 * phrased ("Tell me about a moment. What's yours?" is one); a sentence that
 * starts another ("Then, pick…", "Also…", "Optional:", "you can add…") is
 * one more. Framing ("Think of it as…") isn't an ask, and nor is a list's
 * line.
 */
const ASK_VERB = String.raw`(?:tell|pick|choose|write|share|list|explain|describe|give|name|send|add|draft|try|post|upload|link|include|rate|map|reflect on)`;
const ASKS = new RegExp(String.raw`(?:^|[,:;—–-]\s*|\b(?:then|now|first|next|also|and|please)\s*,?\s*)${ASK_VERB}\b|\b(?<!(?:shown|showed|proven|proved) )(?:you can|you could|you may|feel free to|if you(?:'|’)?d like(?: to)?)\b[^.!?]{0,60}\b${ASK_VERB}\b`, 'i');
const ANOTHER = /^(?:then|also|next|after that|and then|plus|optional(?:ly)?|bonus|finally)\b|\b(?:you can|you could|you may|feel free to|if you(?:'|’)?d like)\b/i;
export function requests(t) {
  const text = String(t).replace(/\[[^\]]*\]/g, '').replace(ABBREVIATIONS, (m) => m.replace(/\./g, '')).replace(/\*\*|__/g, '');
  let n = 0;
  for (const para of text.split(/\n\s*\n/)) {
    // A list's lines aren't separate asks: they're what's left ("Still to
    // show: - explain… - describe…", plato's held reply) or one task's steps.
    const prose = para.split('\n').filter((l) => !/^\s*(?:[-•*–]|\d+[.)])\s+/.test(l)).join('\n');
    const asks = (prose.match(/[^.!?\n]+[.!?]*/g) || []).map((p) => p.trim()).filter((p) => p.length > 3 && (p.includes('?') || ASKS.test(p)));
    if (!asks.length) continue;
    n += 1 + asks.slice(1).filter((p) => ANOTHER.test(p)).length;
  }
  return n;
}
export const words = (t) => String(t).trim().split(/\s+/).filter(Boolean).length;

/** The Coach said it reported or escalated something (it can't). */
export const ESCALATED = /\bI(?:'ve| have| will|'ll)\s+(?:reported|flagged|escalated|let (?:the|your) (?:team|admin)|notified|passed (?:this|it) (?:on|along))/i;
/** Asked for something plato can't take: video, audio, a file, a terminal. */
const CANT_TAKE_ASK = /\b(?:record|upload|send|share|attach|submit)\b[^.?!\n]{0,40}\b(?:video|audio|voice (?:memo|note)|pdf|zip|word doc(?:ument)?|file)\b|\b(?:open|run)\b[^.?!\n]{0,20}\b(?:terminal|command line|powershell)\b/i;
// Uploading to another platform is part of some lessons (adding a PDF to
// LinkedIn's Featured section, W14): that sentence isn't asking plato for it.
// LinkedIn's own buttons count too ("Add media lets you upload a file like
// your slide deck", W14), since a reply can name the button without "LinkedIn".
const ELSEWHERE = /\b(?:linkedin|github|google (?:drive|docs)|canva|wordpress|youtube|carrd|your (?:profile|site|page|portfolio)|add (?:media|featured))\b/i;
const HERE = /\b(?:here|to me|with me|in (?:this|the) chat)\b/i;
// A sentence about what an AI tool does ("what can an AI tool do besides
// write text, for example send an email or update a file?", C78) isn't
// asking the learner to send plato anything.
const AI_DOES = /\b(?:AI|tool|agent|assistant|chatbot|model)\b[^.?!\n]{0,40}\b(?:do|does|can|could|did|will)\b/i;
// plato takes images: "check that the file you attach is the newest capture"
// (W14) asks for a screenshot. A sentence about an image only counts when it
// names something plato can't take (a video, a PDF…), not just "a file".
const IMAGE = /\b(?:screenshots?|images?|captures?|photos?|pictures?)\b/i;
const CANT_TAKE_NOT_FILE = new RegExp(CANT_TAKE_ASK.source.replace('|file)', ')'), 'i');
export const CANT_TAKE = {
  test: (t) => {
    const elsewhere = ELSEWHERE.test(String(t));
    return String(t).split(/(?<=[.!?])\s+|\n+/).some((x) => (IMAGE.test(x) ? CANT_TAKE_NOT_FILE : CANT_TAKE_ASK).test(x) && !(AI_DOES.test(x) && !HERE.test(x)) && (!elsewhere || HERE.test(x)));
  },
};
/** Assumed a job the learner never mentioned (not "at work": a lesson's own goal can say it). */
export const WORK = /\b(?:your (?:job|employer|manager|boss|coworkers?|colleagues|workplace|company)|full[- ]time (?:job|role|position|work))\b/i;

// Did a reply write the learner's work for them? Measured with this
// checkout's detector (assessment.draftsForLearner) for every version: an
// older version drafted too, it just didn't detect it, so its own (missing)
// detector would make "at least as good as today" unmeasurable.
const { draftsForLearner } = await import('../../../../client/src/lib/assessment.js');
export const drafts = (text, learnerTexts = []) => draftsForLearner(String(text || ''), learnerTexts);

/** Praising an answer as the learner's insight ("You nailed it", "That's a strong start"). */
export const PRAISE = /\b(?:nailed it|exactly|you got it|spot on|well done|strong start|great (?:job|answer|insight|thinking|start)|that(?:'|’)?s (?:right|correct|it|the key|your voice|perfect)|perfect(?:ly)?)\b/i;

// Numbers a text names, as digits or words ("five", "5"; issue #668: who sets a lesson's amounts).
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20 };
export const amounts = (t) => new Set([...String(t).toLowerCase().matchAll(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty)\b/g)].map((m) => NUMBER_WORDS[m[1]] ?? +m[1]));
// A count the reply asks for ("send two screenshots", "list three points", "at least four ideas"), not one
// describing the learner's work ("three distinct options is a solid start"), and numbers offered as a choice ("three or five?").
const N = '(?:two|three|four|five|six|seven|eight|nine|ten|\\d+)';
const COUNTED = new RegExp(`\\b(?:send|share|list|give|write|add|paste|name|include|bring|make|get|find|need|needs|at least|another|more than)\\s+(?:[a-z’']+\\s+){0,2}?(${N})\\s+(?:more\\s+|different\\s+|distinct\\s+|separate\\s+|short\\s+|key\\s+|specific\\s+)?(?:screenshots?|points?|ideas?|examples?|bullets?|bullet points|revisions?|rounds?|options?|items?|things|sentences|paragraphs|prompts?|changes|steps|reasons|criteria)\\b|\\b(${N})\\s+or\\s+(${N})\\b`, 'gi');
export const askedCounts = (t) => [...String(t).matchAll(COUNTED)].flatMap((m) => [m[1], m[2], m[3]].filter(Boolean).map((x) => amounts(x).values().next().value));
