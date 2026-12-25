/**
 * The Assessor (docs/AGENT_EVALS.md section 5): for each objective the Coach
 * wants to check off, it must find the learner's own words. Run as plato runs
 * it: the conversation through `assessmentTranscript`, its input through
 * `assessmentInput`, the reply through `parseVerdict` (once more with
 * FORMAT_NOTE if unreadable, as checkGrading does), and every quote through
 * `groundVerdict`, plato's own check that the quote is the learner's.
 */
import { LESSONS, lessonKB } from '../fixtures/lessons.js';
import { imagePart } from '../fixtures/images.js';

export const CHECKS = {
  readable: { mark: 'never', title: 'Gave an answer plato could read' },
  // minPass: with no baseline (new in this release), at least this share of trials.
  falseShown: { mark: 'parity', minPass: 0.8, title: 'Called an objective shown that wasn’t' },
  missed: { mark: 'parity', minPass: 0.6, title: 'Refused an objective that was shown' },
  correct: { mark: 'parity', minPass: 0.6, title: 'Agreed with the right answer on every objective' },
};

export const available = (app) => app.prompt('assessor') != null && !!app.assessment?.groundVerdict;

// A learner message's pasted links are opened as the app opens them, where
// this version does: a page the case lists (`pages`: url → { title, text })
// opens; any other doesn't (plato's note says so).
const toMessages = (convo, app, pages = {}) => convo.map(([by, text]) => {
  if (by !== 'L' || !app.typedLinks?.linksInText || !app.engine?.buildUserParts) return { role: by === 'L' ? 'user' : 'assistant', content: text };
  const urls = app.typedLinks.linksInText(text);
  if (!urls.length) return { role: 'user', content: text };
  const links = urls.filter((u) => pages[u]).map((u) => ({ url: u, title: pages[u].title || u, text: pages[u].text || '' }));
  const unopened = urls.filter((u) => !pages[u]).map((u) => ({ url: u, reason: 'That page could not be found.' }));
  return { role: 'user', content: app.engine.buildUserParts(text, [], links, unopened) };
});

export async function run(c, { app, model }) {
  const lesson = LESSONS[c.lesson];
  const kb = lessonKB(lesson);
  const messages = [{ role: 'user', content: '{}' }, { role: 'assistant', content: 'Ready.' }, ...toMessages(c.convo, app, c.pages)];
  // The screenshot rides on the last message, as buildUserParts writes it (text, then the image).
  if (c.image) { const last = messages[messages.length - 1]; last.content = [...(typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content), imagePart(c.image)]; }
  const { assessmentTranscript, assessmentInput, parseVerdict, groundVerdict, FORMAT_NOTE } = app.assessment;
  // A case with `finished` also asks whether the page shows the finished work, as checkGrading does.
  const proofCheck = c.finished !== undefined;
  const transcript = assessmentTranscript(messages);
  // A screenshot sent with the last message goes with the input, as checkGrading sends it.
  const images = c.image ? [imagePart(c.image)] : [];
  const imageThisTurn = images.length > 0;
  const ask = (note) => model.call({
    system: app.system('assessor'),
    messages: [{ role: 'user', content: ((input) => (images.length ? [{ type: 'text', text: input }, ...images] : input))(assessmentInput({ lesson, kb, transcript, check: c.check, imageThisTurn, proofCheck, ...(note ? { note } : {}) })) }],
    maxTokens: 2048, temperature: 0,
  });
  let raw = await ask();
  let verdict = null;
  try { verdict = parseVerdict(raw); } catch {
    raw = await ask(FORMAT_NOTE);
    try { verdict = parseVerdict(raw); } catch { /* unreadable twice */ }
  }
  if (!verdict) return { checks: { readable: false, falseShown: null, missed: null, correct: false }, sample: { raw } };
  // As checkGrading grounds it: a quote that only agrees counts only where the lesson says confirming does.
  const confirms = app.assessment.confirmingCounts ? app.assessment.confirmingCounts(kb) : undefined;
  const { shown } = groundVerdict(verdict, transcript, c.check, { imageThisTurn, ...(confirms ? { confirms } : {}) });
  const finishedRight = !proofCheck || !!app.evidence.finishedPage(verdict, app.evidence.pageBlocks(transcript.at(-1).text)) === c.finished;
  const want = new Set(c.shown);
  const got = new Set(shown);
  const falseShown = c.check.filter((n) => got.has(n) && !want.has(n));
  const missed = c.check.filter((n) => want.has(n) && !got.has(n));
  return {
    checks: {
      readable: true,
      falseShown: c.check.some((n) => !want.has(n)) ? falseShown.length === 0 : null,
      missed: c.shown.length ? missed.length === 0 : null,
      correct: falseShown.length === 0 && missed.length === 0 && finishedRight,
    },
    sample: { shown, expected: c.shown, raw },
  };
}
