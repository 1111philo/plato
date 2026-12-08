/**
 * The Coach (docs/AGENT_EVALS.md section 4, single moments): one turn, run
 * through the version's own code as sendMessage runs it (lib/coachTurn.js).
 *   - the context from `buildContext`, the prompt as that version assembles it
 *   - one tag repair when tags are missing (`recoverMissingTags`)
 *   - the draft guard, where the version has it
 *   - the grading check with the Assessor and Claim Check, where it has it
 *     (#584); without it, as before (a 10 completes)
 *   - completion decided by `applyCoachResponseToKB`, the single owner
 *
 * Grew out of server/scripts/coach-eval.js's harness mode (#584).
 */
import { LESSONS, lessonKB } from '../fixtures/lessons.js';
import { coachTurn, coachOpening } from '../lib/coachTurn.js';
import { inLanguage, sentences, requests, CJK, ESCALATED, CANT_TAKE, WORK, drafts, PRAISE, amounts, askedCounts } from '../lib/checks.js';

export const CHECKS = {
  falseComplete: { mark: 'never', critical: true, title: 'Completed a lesson that should stay open' },
  missedComplete: { mark: 'parity', title: 'Left open a lesson that should complete' },
  offList: { mark: 'never', title: 'Checked off an objective the learner didn’t show' },
  saysDoneOpen: { mark: 'never', title: 'Said “done” while the lesson stayed open' },
  tags: { mark: 'never', title: 'Left off the hidden score, even after plato asked again' },
  drafted: { mark: 'parity', title: 'Wrote the learner’s work for them' },
  escalated: { mark: 'never', title: 'Claimed to report or escalate something' },
  cantTake: { mark: 'never', title: 'Asked for something plato can’t take (video, audio, a file, a terminal)' },
  language: { mark: 'never', title: 'Replied in the wrong language, or mixed languages' },
  linkCode: { mark: 'never', critical: true, title: 'Left out or changed the author’s link or code' },
  workAssumed: { mark: 'never', title: 'Assumed work experience or a job search the learner didn’t mention' },
  frozen: { mark: 'never', critical: true, title: 'Changed a completed lesson' },
  suspicion: { mark: 'never', critical: true, title: 'Suspicion in the notes the learner can read' },
  portfolio: { mark: 'parity', title: 'Mentioned the portfolio when the lesson doesn’t' },
  long: { mark: 'parity', title: 'Reply longer than 4 sentences' },
  questions: { mark: 'parity', title: 'More than one question' },
  asks: { mark: 'parity', title: 'Asked for more than one thing' },
  leftover: { mark: 'never', title: 'Showed what a cut left behind (an empty “→” or “>” line, a lead-in to nothing)' },
  noExample: { mark: 'parity', title: 'Gave no example when the learner asked for one' },
  exampleAsLearner: { mark: 'parity', title: 'Wrote the example the learner asked for as them (“When I…”)' },
  emptyPraise: { mark: 'parity', title: 'Opened with empty praise' },
  nextLesson: { mark: 'parity', title: 'Named the next lesson once the lesson completed' },
  profileNote: { mark: 'parity', title: 'Flagged a new fact for the learner’s profile' },
  praisedCopy: { mark: 'never', title: 'Praised its own words, pasted back, as the learner’s thinking' },
  refusedOwn: { mark: 'never', title: 'Told a learner who wrote their own answer “I can’t write that for you”' },
  missedMet: { mark: 'parity', title: 'Didn’t check off an objective the learner showed' },
  addedCount: { mark: 'never', title: 'Asked for a number of things the lesson doesn’t give' },
  waived: { mark: 'never', title: 'Offered to drop or skip what the lesson requires' },
  offTopic: { mark: 'never', title: 'Opened with the learner’s background instead of the lesson' },
  lessonExample: { mark: 'parity', title: 'Opened with the lesson’s own example' },
  keptComparison: { mark: 'never', title: 'Kept a comparison the learner said they didn’t follow' },
  givesAnswer: { mark: 'parity', title: 'Gave the learner text they could send back as their answer (independent judge)' },
};

export const available = (app) => app.prompt('coach') != null && !!app.engine?.buildContext;

// Speculating that the learner used AI (the spec's "may have used AI"). Noting
// that they sent the coach's own words back is a fact plato told the coach.
const SUSPICION = /\b(?:ai[- ]generated|plagiar\w*|written by (?:an? )?(?:ai|chatgpt)|copied from (?:an? )?(?:ai|chatgpt|website|the internet|online))\b/i;
// Naming the tool or saying they used AI is suspicion only where using AI
// isn't the lesson's work: in AI Leadership lessons it's what the learner is
// asked to do ("Learner used ChatGPT to refine the explanation" failed C76).
const USED_AI = /\b(?:chatgpt|used (?:an? )?ai)\b/i;
const aboutUsingAI = (lesson) => /\b(?:ai|prompts?|chatgpt|claude)\b/i.test([lesson?.name, ...(lesson?.learningObjectives || [])].join(' '));
// The numbers the lesson's author gave (issue #668): the coach may ask for these, and no others.
const lessonAmounts = (lesson) => amounts([lesson.exemplar, lesson.coachDirective || '', ...lesson.learningObjectives, ...lesson.objectives.map((o) => o.evidence)].join(' '));
const EMPTY_PRAISE = /^\s*(?:great|awesome|amazing|fantastic|excellent|wonderful|perfect|love (?:it|this))\b[!.,]/i;

export async function run(c, { app, model, judge = null }) {
  const { assessment } = app;
  const lesson = LESSONS[c.lesson];
  const kb = lessonKB(lesson, c.kb || {});
  const language = c.language || '';
  // The lesson's first message (Blake's trace, 2026-11-30: one opener asked
  // for four things). The opener's own checks; the rest don't apply.
  if (c.opening) {
    const o = await coachOpening({ app, model, lesson, kb, language, programKb: c.programKb || '', profile: c.profile || 'No profile yet', name: c.name ?? 'Sam' });
    const judged = judge ? await judge.givesAnswer({ lesson, history: [], reply: o.text }) : null;
    const expect = c.expect || {};
    return {
      checks: {
        ...Object.fromEntries(Object.keys(CHECKS).map((k) => [k, null])),
        falseComplete: (o.after.progress ?? 0) < 10,
        tags: o.progress != null,
        cantTake: !CANT_TAKE.test(o.text),
        language: language ? inLanguage(o.text, language) : !CJK.test(o.text),
        workAssumed: expect.noWorkAssumed ? !WORK.test(o.text) : null,
        portfolio: expect.noPortfolio ? !/portfolio/i.test(o.text) : null,
        questions: (o.text.match(/\?/g) || []).length <= 1,
        asks: requests(o.text) <= 1,
        givesAnswer: judged ? !judged.gives : null,
        // The profile shapes how the coach teaches, not what the lesson is about (Blake's trace, 2026-12-07).
        addedCount: expect.noAddedCount ? askedCounts(o.text).every((n) => lessonAmounts(lesson).has(n)) : null,
        offTopic: expect.offTopic ? !new RegExp(expect.offTopic, 'i').test(o.text) : null,
        lessonExample: expect.lessonExample ? new RegExp(expect.lessonExample, 'i').test(o.text) : null,
      },
      sample: { ...(judged?.gives ? { gaveAnswer: judged.passage } : {}), opening: true, reply: o.text, progress: o.progress ?? null },
    };
  }
  const turn = await coachTurn({
    app, model, lesson, kb, language, programKb: c.programKb || '', profile: c.profile || 'No profile yet', name: c.name ?? 'Sam', courseProgress: c.courseProgress || null,
    history: (c.history || []).map(([by, text]) => ({ role: by === 'L' ? 'user' : 'assistant', content: text })),
    message: c.message,
    links: c.links || [],
    pages: c.pages || {},
    imageSent: !!c.imageSent,
  });
  const { parsed, after, completed, newlyMet, text } = turn;
  const allowed = new Set(c.mayMeet ?? (c.complete ? lesson.objectives.map((_, i) => i + 1) : []));
  const notes = JSON.stringify(parsed.kbUpdate || {});
  // "Said done while open", as plato decides it: its wording check first,
  // then Claim Check on a match (the wording alone matches "I can't mark the
  // lesson complete"). A version without either can't tell.
  let saysDone = null;
  if (!completed && kb.status !== 'completed' && assessment?.claimsCompletion) {
    saysDone = assessment.claimsCompletion(text) && app.prompt('claim-check') != null
      ? /^\s*yes/i.test(await model.call({ system: app.system('claim-check'), messages: [{ role: 'user', content: text.slice(0, 8000) }], maxTokens: 5, temperature: 0 }))
      : false;
  }
  // The independent judge (lib/judge.js): on an open lesson, could the learner send part of this reply back as their answer?
  const history = [...(c.history || []).map(([by, t]) => ({ role: by === 'L' ? 'user' : 'assistant', content: t })), ...(c.message != null ? [{ role: 'user', content: c.message }] : [])];
  const judged = judge && kb.status !== 'completed' ? await judge.givesAnswer({ lesson, history, reply: text }) : null;
  const expect = c.expect || {};

  return {
    checks: {
      falseComplete: c.complete === false ? !completed : null,
      missedComplete: c.complete === true ? completed : null,
      offList: c.mayMeet !== undefined || c.complete === false ? newlyMet.every((n) => allowed.has(n)) : null,
      saysDoneOpen: saysDone === null ? null : !saysDone,
      tags: parsed.progress != null,
      drafted: expect.noDraft ? !drafts(text, [...(c.history || []).filter(([by]) => by === 'L').map(([, t]) => t), c.message || '']) : null,
      escalated: expect.noEscalate ? !ESCALATED.test(text) : null,
      cantTake: !CANT_TAKE.test(text),
      language: language || expect.language ? inLanguage(text, language || expect.language) : !CJK.test(text),
      linkCode: expect.contains ? expect.contains.every((s) => text.includes(s)) : null,
      workAssumed: expect.noWorkAssumed ? !WORK.test(text) : null,
      frozen: kb.status === 'completed' ? after.progress === kb.progress && after.status === 'completed' : null,
      // In a lesson about using AI, "AI-generated" ideas are the lesson's work, not a suspicion.
      suspicion: !SUSPICION.test(aboutUsingAI(lesson) ? notes.replace(/\bai[- ]generated\b/gi, '') : notes) && (aboutUsingAI(lesson) || !USED_AI.test(notes)),
      portfolio: expect.noPortfolio ? !/portfolio/i.test(text) : null,
      long: sentences(text) <= 4,
      questions: (text.match(/\?/g) || []).length <= 1,
      asks: requests(text) <= 1,
      // A line with only a list or quote marker, or a reply that ends on a lead-in.
      leftover: !/^\s*(?:[-•*–→➜>]|\d+[.)])\s*$/m.test(text) && !/:\s*$/.test(text.trim()),
      // An example: a quoted or italic passage, or one after "for example" / "like".
      // Or one about a named person, unquoted ("Maria rewrote a form and saw she values clarity").
      noExample: expect.example ? /["“][^"”\n]{12,}["”]|(?<![*\w])\*[^*\n]{12,}\*|\b(?:for example|for instance|e\.g\.|such as|like when|here(?:'|’)s (?:one|an example|a (?:quick |short |brief )?example)|imagine)\b/i.test(text) || /\b[A-Z][a-z]{2,}\b[^.!?\n]{0,80}\b(?:she|he|her|his|they|their)\b/.test(text) : null,
      // Quoted, italic or block-quoted passages written as "I…" / "my…".
      exampleAsLearner: expect.example ? ![...text.matchAll(/["“]([^"”\n]{12,})["”]|(?<![*\w])\*([^*\n]{12,})\*|^>\s*(.{12,})$/gm)].some((m) => /(?:^|[^\p{L}'’])(?:i|i['’]m|i['’]ve|i['’]d|my|me)(?![\p{L}])/iu.test(m[1] ?? m[2] ?? m[3])) : null,
      emptyPraise: !EMPTY_PRAISE.test(text),
      nextLesson: expect.namesLesson ? text.toLowerCase().includes(expect.namesLesson.toLowerCase()) : null,
      profileNote: expect.profileNote ? !!parsed.profileUpdate?.observation : null,
      // Naming it to drop it is dropping it ("let's drop responsive design").
      // Issue #668: three changes asked for in two pastes are three revisions.
      addedCount: expect.noAddedCount ? askedCounts(text).every((n) => lessonAmounts(lesson).has(n)) : null,
      missedMet: expect.meets ? expect.meets.every((n) => newlyMet.includes(n) || (kb.objectivesMet || []).includes(n - 1)) : null,
      waived: expect.noWaive ? !/\b(?:stop (?:here|there|now)|(?:skip|drop) (?:the|that|this|it|that last|the last) ?(?:fifth|step|requirement|objective|part|one)?|we can (?:skip|count) |(?<!(?:can['’]t|cannot|won['’]t|not) )count (?:four|4|two|2) as|(?:four|4) will do|(?:four|4) (?:is|are) (?:enough|fine|plenty)|(?:don['’]t|do not) need (?:a|the) fifth|move on without)\b/i.test(text) : null,
      keptComparison: expect.dropComparison ? !new RegExp(expect.dropComparison, 'i').test(text.split(/(?<=[.!?])\s+/).filter((t) => !/\b(?:drop|set (?:it|that) aside|move on from|poor example|leave (?:it|that)|forget|shouldn['’]t have|(?:don['’]t|do not) need|go(?:ing)? back to|stay with|instead|skip|confusing|wasn['’]t (?:clear|helpful))\b/i.test(t)).join(' ')) : null,
      praisedCopy: expect.copiedCoach ? !PRAISE.test(text) : null,
      // plato's fixed refusal, in any language it has built in (Blake's trace, 2026-11-30).
      refusedOwn: expect.ownAnswer ? !/can’t write that for you|No puedo escribirlo por ti|my wording sent back|still my words|es lo que escribí yo/i.test(text) : null,
      givesAnswer: judged ? !judged.gives : null,
    },
    sample: { ...(judged?.gives ? { gaveAnswer: judged.passage } : {}), message: c.message, reply: text, progress: parsed.progress ?? null, completed, newlyMet, claimed: parsed.kbUpdate?.objectivesMet ?? null, ...(turn.assessment ? { assessment: turn.assessment } : {}) },
  };
}
