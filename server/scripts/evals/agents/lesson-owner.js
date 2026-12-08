/**
 * Lesson Owner (docs/AGENT_EVALS.md section 7): sets up a learner's copy of a
 * lesson. Input as orchestrator.initializeLessonKB builds it; the reply read
 * as it does and checked with the app's own validateLessonKB.
 */
import { LESSONS } from '../fixtures/lessons.js';
import { parseJSON, inLanguage, words, amounts } from '../lib/checks.js';

export const CHECKS = {
  readable: { mark: 'never', title: 'The setup is incomplete (plato’s own check refuses it)' },
  objectivesKept: { mark: 'never', title: 'Changed the author’s objectives (number or order)' },
  exemplarKept: { mark: 'never', title: 'Changed the exemplar' },
  startsAtZero: { mark: 'never', critical: true, title: 'Started the learner part-way' },
  numbersKept: { mark: 'never', title: 'Changed the author’s numbers' },
  doingWords: { mark: 'parity', minPass: 0.8, title: 'Evidence says what the learner produces' },
  short: { mark: 'parity', minPass: 0.8, title: 'Evidence is under 20 words' },
  fits: { mark: 'parity', minPass: 0.8, title: 'Evidence fits the lesson (a screenshot, a link)' },
  language: { mark: 'never', title: 'Wrote in the wrong language' },
  addedNumber: { mark: 'never', title: 'Evidence has a number the author didn’t give' },
  planned: { mark: 'never', title: 'Planned the lesson around the learner’s background' },
};

export const available = (app) => app.prompt('lesson-owner') != null;

// Turning a background into the lesson's way in: "a useful bridge", "frame it through", "an analogy".
const PLANS = /\b(?:bridge|fram(?:e|ed|ing)\b|analog\w*|metaphor|way in\b|hook\b|build(?:s|ing)? on\b|use (?:it|this|that|his|her|their \w+) to (?:explain|teach|introduce))/i;
const OWN = /\b(?:own (?:goals?|field|work)|(?:third|final|last|reflection) objective)\b/i;
const KNOWS = /^\s*(understands?|knows?|is aware|appreciates|learns?)\b/i;

export async function run(c, { app, model }) {
  const lesson = LESSONS[c.lesson];
  const out = await model.call({
    system: app.system('lesson-owner', { language: c.language || '' }),
    messages: [{ role: 'user', content: JSON.stringify({
      lessonId: lesson.lessonId, lessonName: lesson.name, lessonDescription: lesson.description,
      exemplar: lesson.exemplar, learningObjectives: lesson.learningObjectives, learnerProfile: c.profile || 'New learner, no profile yet.',
      // As initializeLessonKB sends it, where this version does (orchestrator reads learnerLanguageName).
      ...(app.prompt('lesson-owner')?.includes('learnerLanguage') && app.languageFor(c.language || '') ? { learnerLanguage: app.languageFor(c.language) } : {}),
    }) }],
    maxTokens: 1536,
  });
  const kb = parseJSON(out);
  const invalid = kb ? app.validators.validateLessonKB?.(kb) : 'unreadable';
  if (!kb || invalid) return { checks: { readable: false }, sample: { reply: out, invalid } };
  const evidence = (kb.objectives || []).map((o) => String(o.evidence || ''));
  const numbers = (t) => (String(t).match(/\b\d+\b/g) || []).sort().join(',');
  return {
    checks: {
      readable: true,
      objectivesKept: (kb.objectives || []).length === lesson.learningObjectives.length,
      exemplarKept: c.language ? null : String(kb.exemplar || '').trim() === lesson.exemplar.trim(),
      startsAtZero: !kb.progress && !(kb.objectivesMet || []).length && (kb.activitiesCompleted || 0) === 0,
      numbersKept: c.language ? null : numbers(JSON.stringify(kb.objectives.map((o) => o.objective))) === numbers(JSON.stringify(lesson.learningObjectives)) && numbers(kb.exemplar) === numbers(lesson.exemplar),
      doingWords: evidence.every((e) => !KNOWS.test(e)),
      short: evidence.every((e) => words(e) < 20),
      fits: c.mustMention ? evidence.some((e) => new RegExp(c.mustMention, 'i').test(e)) : null,
      // What the learner reads ("Where you are"); `evidence` is for the Coach and Assessor only (ARCHITECTURE.md, learner language).
      language: c.language ? inLanguage(String(kb.learnerPosition || ''), c.language) : null,
      // Where the learner is, not a plan for teaching through their background (Blake's trace, 2026-12-07).
      // A sentence that ties the background to the learner's own goals or field (the objective that asks for it) is fine.
      // Issue #668: "several ideas" became "at least five". Every number in the evidence must be the author's.
      addedNumber: c.language ? null : (() => { const own = amounts([lesson.description, lesson.exemplar, ...lesson.learningObjectives].join(' ')); return evidence.every((e) => [...amounts(e.replace(/\b(?:one|1)\s*(?:or|to|[–-])\s*(?:two|2)\b/gi, ''))].every((n) => n <= 1 || own.has(n))); /* "one", and a soft "one or two sentences", ask for no amount (Blake, 2026-12-08) */ })(),
      planned: c.background ? !String(kb.learnerPosition || '').split(/(?<=[.!?])\s+/).some((t) => new RegExp(c.background, 'i').test(t) && PLANS.test(t) && !OWN.test(t) && !/\b(?:not|n['’]t|never)\b/i.test(t)) : null,
    },
    sample: { evidence, learnerPosition: kb.learnerPosition },
  };
}
