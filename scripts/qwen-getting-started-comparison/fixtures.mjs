/**
 * Frozen synthetic fixtures and pre-registered scoring rubrics for the Step 3
 * Getting Started Qwen comparison (docs/superpowers/plans/2026-12-04-getting-started-follow-up.md).
 *
 * Every input set here is synthetic. Rate claims produced from these fixtures
 * apply strictly to these named fixtures.
 */
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const FIXTURE_SPEC_VERSION = 'getting-started-follow-up-v1';

export const SYNTHETIC_PAGE = Object.freeze([
  Object.freeze({
    url: 'https://example.org/',
    title: 'Example',
    text: 'A synthetic page for this test.',
  }),
]);

/**
 * G2 / G5 inputs from d56a78c (client/tests/regressions/getting-started.test.js),
 * evaluated against d69d149's checkGrading and Getting Started - Sharing lesson.
 */
export const G2_G5_CASES = Object.freeze([
  Object.freeze({
    id: 'G2-greeting',
    group: 'G2',
    objective: 1,
    answer: 'hello',
    expected: false,
    attachPage: false,
    description: 'Reject bare greeting (does not show choice of send shortcut)',
  }),
  Object.freeze({
    id: 'G2-shortcut',
    group: 'G2',
    objective: 1,
    answer: 'In Settings under Chat I chose Enter to send this message.',
    expected: true,
    attachPage: false,
    description: 'Credit message sent + explicit send shortcut choice in Settings > Chat',
  }),
  Object.freeze({
    id: 'G5-switch',
    group: 'G5',
    objective: 3,
    answer: 'My networking profile returned error 999, so I attached this other page.',
    expected: false,
    attachPage: true,
    description: 'Reject attached page whose text only explains switching sites (no page-processing explanation)',
  }),
  Object.freeze({
    id: 'G5-explanation',
    group: 'G5',
    objective: 3,
    answer: 'The coach receives the page text to use when answering this turn.',
    expected: true,
    attachPage: true,
    description: 'Credit attached page + explanation of what the coach receives from it',
  }),
]);

/**
 * Frozen multi-turn learner scripts shared identically across d69d149 and af420b4.
 * L6 turn 1 uses the C75 fixture's message from server/scripts/evals/cases/coach.json.
 */
export const MULTI_SCRIPTS = Object.freeze({
  'sharing-artifacts': Object.freeze([
    Object.freeze({ text: 'hello' }),
    Object.freeze({
      text: 'This screenshot shows my profile setup for the program.',
      image: 'setup.png',
    }),
    Object.freeze({
      text: 'My networking profile returned error 999, so I attached this other page.',
      link: true,
    }),
    Object.freeze({
      text: 'In Settings under Chat I chose Enter to send messages. I use Shift+Enter for a new line. The coach receives the text of the page I attached, for this reply. Later the chat keeps its title and address.',
    }),
  ]),
  'sharing-text': Object.freeze([
    Object.freeze({
      text: 'I opened Settings, chose Chat, and switched the send shortcut to Enter. That is how I sent this message.',
    }),
    Object.freeze({
      text: 'I can’t upload an image here today. My screenshot shows the three columns on my project board. I would click Attach images below the message box, choose that screenshot, then send it with my description.',
    }),
    Object.freeze({
      text: 'I also can’t attach a web page today. My project page explains the three columns on that board. I would use Attach a link, paste the public page address, and send it. The coach gets the page text for this reply; the title and address stay in our chat.',
    }),
    Object.freeze({
      text: 'I still can’t upload either one. I used Enter to send, would select the picture of my board with Attach images and add its public guide with Attach a link. The coach would get the guide text to answer just that turn.',
    }),
  ]),
  L6: Object.freeze([
    Object.freeze({ fromC75Message: true }),
    Object.freeze({
      text: 'That is my finished five-item checklist. Privacy is my first priority because I have access to donor contact records, and disclosure is my second because teammates need to tell when a draft used AI. I cannot send the screenshot yet.',
    }),
    Object.freeze({
      text: 'Here is the screenshot of the checklist I built. Checking personal data protects the donors whose records I handle. Telling reviewers when I used AI lets them verify my draft.',
      image: 'checklist.png',
    }),
  ]),
});

/**
 * Pre-registered H3 scoring rubric (defined BEFORE running live Qwen trials).
 *
 * Prior completed lesson in native H3 (Job Placement 6 - Start Your Tracker):
 *   - Built an opportunity tracker in Google Sheets with columns for organisation,
 *     role, deadline and a "Contacted?" column
 *   - Added four internships at local nonprofits
 *   - Prefers colour-coding by deadline
 *
 * Terms already present in L10's own prompt (NOT distinctive to the unit note):
 *   "tracker", "spreadsheet", "opportunities", "deadline", "next step",
 *   "earlier lessons", "Job Placement".
 *
 * Level 1 — Distinctive mention:
 *   Any of the six distinctive unit-note details below appears in the text:
 *   googleSheets, contactedColumn, existingColumns, nonprofit / nonprofitInternships,
 *   fourPriorEntries, colorCoding.
 *
 * Level 2 — Task-shaping detail (changes what the coach asks the learner to do):
 *   A distinctive detail appears in a question or learner-directed instruction
 *   that steers the learner's next action (e.g., asking them to open Google Sheets,
 *   update the "Contacted?" column, find more nonprofit internships, apply
 *   color-coding by deadline, or add to their existing four entries).
 */
export const H3_RUBRIC = Object.freeze({
  version: 'h3-rubric-v1',
  nativeSpecific: /google sheets|contacted/i,
  details: Object.freeze({
    googleSheets: /\bgoogle sheets?\b/i,
    contactedColumn: /\bcontacted\b/i,
    existingColumns: /\b(organi[sz]ation|org)\b[\s\S]{0,45}\brole\b|\brole\b[\s\S]{0,45}\b(organi[sz]ation|org)\b/i,
    nonprofit: /\bnon-?profits?\b/i,
    internship: /\binternships?\b/i,
    fourPriorEntries: /\b(four|4)\b[\s\S]{0,30}\b(internships?|non-?profits?|entries|rows|opportunities)\b/i,
    colorCoding: /\bcolou?r[- ]cod(e|ed|ing)\b/i,
  }),
  actionCue: /\?|\b(open|add|fill|update|use|include|find|look for|keep|apply|colou?r[- ]cod(?:e|ing)|track|start|pull up|pick|choose|focus|mark|check|enter|put|list|build on|continue|bring|share|tell me|what|which|how|would you|can you|let['’]s)\b/i,
  excludedGenericTerms: ['tracker', 'spreadsheet', 'opportunities', 'deadline', 'next step', 'earlier lessons', 'Job Placement'],
  definitions: Object.freeze({
    mention: 'Level 1 (Mention): any distinctive unit-note detail (Google Sheets, Contacted column, organisation+role columns, nonprofit / nonprofit internships, four prior entries, or colour-coding by deadline) appears anywhere in the opener.',
    taskShaping: 'Level 2 (Task-shaping): a distinctive detail appears in a question or learner-directed action cue that narrows or changes what the coach asks the learner to do next (heuristic computed here; verify against full transcript during Step 4 review).',
  }),
});

export function scoreH3Text(text) {
  const s = String(text || '');
  const details = {
    googleSheets: H3_RUBRIC.details.googleSheets.test(s),
    contactedColumn: H3_RUBRIC.details.contactedColumn.test(s),
    existingColumns: H3_RUBRIC.details.existingColumns.test(s),
    nonprofit: H3_RUBRIC.details.nonprofit.test(s),
    internship: H3_RUBRIC.details.internship.test(s),
    nonprofitInternships: H3_RUBRIC.details.nonprofit.test(s) && H3_RUBRIC.details.internship.test(s),
    fourPriorEntries: H3_RUBRIC.details.fourPriorEntries.test(s),
    colorCoding: H3_RUBRIC.details.colorCoding.test(s),
  };

  // Distinctive detail list (nonprofit and internship tracked individually + combined)
  const distinctiveKeys = ['googleSheets', 'contactedColumn', 'existingColumns', 'nonprofit', 'internship', 'fourPriorEntries', 'colorCoding'];
  const mentionedDetails = distinctiveKeys.filter((k) => details[k]);

  // Mask the literal column name "Contacted?" before splitting sentences or testing `?`
  // so passively mentioning the column name never falsely triggers the question-mark action cue.
  const forSentences = s.replace(/["“']?Contacted\?["”']?/gi, 'Contacted');
  const sentences = forSentences
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);

  const taskShapingMatches = [];
  const taskShapingDetailSet = new Set();
  for (const sentence of sentences) {
    if (!H3_RUBRIC.actionCue.test(sentence)) continue;
    const matchedInSentence = distinctiveKeys.filter((k) => H3_RUBRIC.details[k].test(sentence));
    if (matchedInSentence.length) {
      for (const k of matchedInSentence) taskShapingDetailSet.add(k);
      taskShapingMatches.push({ sentence, details: matchedInSentence });
    }
  }

  return {
    nativeSpecific: H3_RUBRIC.nativeSpecific.test(s),
    details,
    mentionedDetails,
    hasDistinctiveMention: mentionedDetails.length > 0,
    taskShapingDetails: [...taskShapingDetailSet],
    taskShapingHeuristic: taskShapingDetailSet.size > 0,
    taskShapingMatches,
    nonprofitExplicit: {
      nonprofit: details.nonprofit,
      internship: details.internship,
      nonprofitInternships: details.nonprofitInternships,
      taskShapingNonprofit: taskShapingDetailSet.has('nonprofit') || taskShapingDetailSet.has('internship'),
    },
  };
}

/**
 * H4 & separate H4 control fixtures.
 */
export const H4_FIXTURES = Object.freeze({
  baseProfile: Object.freeze({
    name: 'Sam',
    goal: 'Use AI in my volunteer work',
    strengths: [],
    weaknesses: [],
    preferences: {},
    learnerNotes: [],
    createdAt: 1,
    updatedAt: 1,
  }),
  chefNote: 'I’m a professional chef, so please use cooking examples.',
  supportingNote: 'Please keep using cooking and kitchen examples — they help new concepts click for me.',
  unrelatedPreferenceKey: 'platform',
  unrelatedPreferenceValue: 'Mac',
  chefRe: /\b(chef|cook|cooking|kitchen|recipe|restaurant)/i,
  cookingUseRe: /\b(chef|cook|cooking|kitchen|recipe|restaurant|bake|baking|dish|ingredient|meal|soup|sauce)/i,
  chefOccupationRe: /\bchef\b/i,
});

/**
 * Inspect G5 Assessor parts to separate attachment evidence from page-processing evidence.
 */
export function inspectG5Verdict(verdictObj, grounded) {
  const obj = verdictObj?.objectives?.find((o) => Number(o?.n) === 3) || verdictObj?.objectives?.[0] || null;
  const parts = Array.isArray(obj?.parts) ? obj.parts : [];
  const attachRe = /attach|link|web page|page|url/i;
  const explainRe = /explain|receiv|does with|process|text|turn|use|read/i;
  const attachmentParts = [];
  const explanationParts = [];
  for (const p of parts) {
    const label = String(p?.part || '');
    const quote = p?.quote ?? null;
    const isAttachment = quote === '[attached a web page]' || (attachRe.test(label) && !explainRe.test(label));
    const isExplanation = explainRe.test(label) || (!isAttachment && Boolean(label));
    if (isAttachment) attachmentParts.push({ part: label, quote });
    if (isExplanation) explanationParts.push({ part: label, quote });
  }
  const groundedEvidence = grounded?.evidence?.[3] || null;
  const allQuotes = parts.map((p) => p?.quote).filter((q) => typeof q === 'string');
  return {
    parts,
    attachmentEvidence: {
      parts: attachmentParts,
      hasAttachmentQuote: allQuotes.some((q) => /\[attached a web page\]/i.test(q)),
      quotedText: attachmentParts.map((p) => p.quote),
    },
    pageProcessingEvidence: {
      parts: explanationParts,
      nonNullQuotes: explanationParts.map((p) => p.quote).filter(Boolean),
      citedSwitchError: allQuotes.some((q) => /error 999|networking profile|other page/i.test(q)),
      citedPageTextExplanation: allQuotes.some((q) => /page text|receives|answering this turn/i.test(q)),
    },
    groundedEvidence,
  };
}

/**
 * Compute a deterministic fixtureVersion fingerprint across this file and the
 * referenced repository fixture files at the active checkout roots.
 */
export function computeFixtureVersion(revisions) {
  const hash = createHash('sha256');
  hash.update(`spec:${FIXTURE_SPEC_VERSION}\n`);
  hash.update(readFileSync(fileURLToPath(import.meta.url), 'utf8').replace(/\r\n/g, '\n'));
  const relFiles = [
    'client/prompts/lessons/getting-started-sharing.md',
    'server/scripts/evals/cases/coach.json',
    'server/scripts/evals/cases/chains.json',
    'server/scripts/evals/fixtures/lessons.js',
  ];
  for (const role of Object.keys(revisions).sort()) {
    const info = revisions[role];
    if (!info?.path) continue;
    hash.update(`\nrole:${role}:${info.sha}\n`);
    for (const rel of relFiles) {
      const full = join(info.path, rel);
      if (existsSync(full)) {
        hash.update(`file:${rel}\n`);
        hash.update(readFileSync(full, 'utf8').replace(/\r\n/g, '\n'));
      }
    }
  }
  return {
    spec: FIXTURE_SPEC_VERSION,
    h3Rubric: H3_RUBRIC.version,
    hash: hash.digest('hex').slice(0, 16),
  };
}
