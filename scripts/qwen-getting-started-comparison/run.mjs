#!/usr/bin/env node
/**
 * Step 3 Qwen comparison diagnostic runner for the Getting Started follow-up plan.
 *
 * Uses plato's own loadApp(root), bedrockModel(), checkGrading, lesson entry points
 * + synthetic storage (fake-plato.js), and native H3/H4 chains while keeping the
 * app's exact sampling settings. Saves every synthetic trial (including passes)
 * to its own JSON file under <out>/trials/.
 *
 * Usage:
 *   node run.mjs --mode bedrock|scripted --main PATH [--draft PATH] [--profile PATH]
 *                [--root PATH] [--lane all|grading|multi|h3|h4|h4-controls]
 *                [--trials N] [--concurrency N] [--region us-east-2] [--out DIR]
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  G2_G5_CASES,
  H3_RUBRIC,
  H4_FIXTURES,
  SYNTHETIC_PAGE,
  computeFixtureVersion,
  inspectG5Verdict,
  scoreH3Text,
} from './fixtures.mjs';
import {
  DEFAULT_REGION,
  EXPECTED_MODEL_ID,
  classifyError,
  createTrackedModel,
  fromRepo,
  inspectCheckout,
  loadCleanApp,
  loadModelModule,
  readLF,
  safeParseJSON,
  writeJSONAtomic,
} from './runtime.mjs';
import { ALL_LANES, archiveAttempt, openManifest, plannedJobs, readTrials, runnerFingerprint, trialFileName, withRunLock } from './records.mjs';
import { scriptedReply } from './scripted.mjs';
import { summarizeRun } from './summarize.mjs';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const MULTI_CHILD = join(HERE, 'multi-child.mjs');
const HOST_REPO = resolve(HERE, '../..');

function usage() {
  console.log(`Usage: node run.mjs [options]

Options:
  --mode <bedrock|scripted>   Backend mode (default: bedrock). Shorthands: --bedrock, --scripted
  --lane <lanes>              Comma-separated: all, grading, multi, h3, h4, h4-controls (default: all)
  --root <path>               Explicit checkout root (used for any unspecified role)
  --main <path>               Checkout root for baseline (d69d149)
  --draft <path>              Checkout root for grading draft PR #650 (see README for the revision)
  --profile <path>            Checkout root for profile-fix draft PR #652 (see README for the revision)
  --trials <N>                Override trial count for all selected lanes
  --concurrency <N>           Parallel worker count (default: 2 for bedrock, 1 for scripted)
  --region <aws-region>       Bedrock AWS region (default: AWS_REGION or us-east-2)
  --out <dir>                 Resume or create a run (default: a new run under evals/scratch/qwen-getting-started-comparison)
  --force                     Re-run trials even if an ok trial file already exists in --out
  --allow-dirty               Allow uncommitted edits in client/ or server/ (recorded in manifest)
  --no-summarize              Skip generating results.json and report.md at the end
  --help                      Show this help message`);
}

function parseCLI(argv) {
  const opts = {
    mode: 'bedrock',
    lane: 'all',
    root: null,
    main: null,
    draft: null,
    profile: null,
    trials: null,
    concurrency: null,
    region: DEFAULT_REGION,
    out: null,
    force: false,
    allowDirty: false,
    summarize: true,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { opts.help = true; continue; }
    if (arg === '--scripted') { opts.mode = 'scripted'; continue; }
    if (arg === '--bedrock') { opts.mode = 'bedrock'; continue; }
    if (arg === '--force') { opts.force = true; continue; }
    if (arg === '--allow-dirty') { opts.allowDirty = true; continue; }
    if (arg === '--no-summarize') { opts.summarize = false; continue; }
    const next = argv[i + 1];
    if (arg === '--mode') { opts.mode = next; i++; continue; }
    if (arg === '--lane') { opts.lane = next; i++; continue; }
    if (arg === '--root') { opts.root = next; i++; continue; }
    if (arg === '--main') { opts.main = next; i++; continue; }
    if (arg === '--draft') { opts.draft = next; i++; continue; }
    if (arg === '--profile') { opts.profile = next; i++; continue; }
    if (arg === '--trials') { opts.trials = Number(next); i++; continue; }
    if (arg === '--concurrency') { opts.concurrency = Number(next); i++; continue; }
    if (arg === '--region') { opts.region = next; i++; continue; }
    if (arg === '--out') { opts.out = next; i++; continue; }
    throw new Error(`Unknown option: ${arg}`);
  }
  if (!['bedrock', 'scripted'].includes(opts.mode)) throw new Error(`Invalid --mode: ${opts.mode}`);
  if (opts.trials != null && (!Number.isInteger(opts.trials) || opts.trials < 1)) {
    throw new Error(`--trials must be a positive integer, got: ${opts.trials}`);
  }
  if (opts.concurrency == null) opts.concurrency = opts.mode === 'bedrock' ? 2 : 1;
  if (!Number.isInteger(opts.concurrency) || opts.concurrency < 1) {
    throw new Error(`--concurrency must be a positive integer, got: ${opts.concurrency}`);
  }
  return opts;
}

function parseLanes(spec) {
  const parts = String(spec || 'all').split(',').map((s) => s.trim()).filter(Boolean);
  const lanes = new Set();
  for (const p of parts) {
    if (p === 'all') ALL_LANES.forEach((l) => lanes.add(l));
    else if (ALL_LANES.includes(p)) lanes.add(p);
    else throw new Error(`Unknown lane "${p}". Valid lanes: all, ${ALL_LANES.join(', ')}`);
  }
  return [...lanes];
}

function resolveRevisions(opts) {
  const raw = {};
  if (opts.main) raw.main = opts.main;
  if (opts.draft) raw.draft = opts.draft;
  if (opts.profile) raw.profile = opts.profile;
  if (opts.root) {
    if (!raw.main) raw.main = opts.root;
    if (!opts.main && !opts.draft && !opts.profile) raw.checkout = opts.root;
  }
  if (!Object.keys(raw).length) {
    throw new Error('Specify at least one checkout root via --root PATH or --main/--draft/--profile PATH.');
  }
  const inspected = {};
  for (const [role, p] of Object.entries(raw)) {
    if (role === 'checkout' && inspected.main) continue;
    inspected[role] = inspectCheckout(p, { allowDirty: opts.allowDirty });
  }
  return inspected;
}

/**
 * Run one G2 or G5 checkGrading trial on the selected checkout root.
 */
async function runGradingTrial({ caseDef, app, root, model }) {
  const sharing = {
    ...app.lessonOwner.parseLessonPrompt('getting-started-sharing', readLF(root, 'client/prompts/lessons/getting-started-sharing.md')),
    course: { id: 'onboarding', name: 'How plato works' },
  };
  const kb = {
    status: 'active',
    progress: 0,
    objectivesMet: [],
    exemplar: sharing.exemplar,
    objectives: sharing.learningObjectives.map((objective) => ({ objective })),
  };
  const userContent = caseDef.attachPage
    ? app.engine.buildUserParts(caseDef.answer, [], SYNTHETIC_PAGE)
    : caseDef.answer;
  const messages = [
    { role: 'user', content: '{}' },
    { role: 'assistant', content: 'Ready.' },
    { role: 'user', content: userContent },
  ];
  const steps = [];
  const res = await app.engine.checkGrading({
    lesson: sharing,
    kb,
    parsed: { text: 'Thanks.', progress: 3, kbUpdate: { objectivesMet: [caseDef.objective] } },
    messages,
    imageParts: [],
    imageSent: false,
    assess: (input, images, options) => model.call({
      system: app.system('assessor'),
      messages: [{ role: 'user', content: images?.length ? [{ type: 'text', text: input }, ...images] : input }],
      maxTokens: 2048,
      temperature: options?.temperature ?? 0,
    }),
    onStep: (type, data) => steps.push({ type, ...data }),
  });

  // Explicitly surface failed grading / parse errors that checkGrading catches internally,
  // avoiding duplicate entries when model.call already recorded a provider error.
  // The engine keeps the first verdict when its follow-up on an ungrounded
  // quote fails. That trial still had an error in the comparison.
  const failedSteps = steps.filter((s) => s.type === 'gradingFailed' || (s.type === 'recheck' && s.failed));
  const retrySteps = steps.filter((s) => s.type === 'gradingRetry');
  if (!model.errors.length && (!model.calls.length || !res.assessment || res.assessment.failed || failedSteps.length)) {
    for (const step of failedSteps) {
      model.errors.push({
        sequence: model.calls.length,
        ...classifyError(new Error(step.failed || `gradingFailed: ${step.why || 'unknown'}`)),
      });
    }
    if (!failedSteps.length) {
      model.errors.push({
        sequence: model.calls.length,
        ...classifyError(new Error('Assessor check unavailable or failed')),
      });
    }
  }

  const verdictStep = steps.find((s) => s.type === 'verdict') || null;
  const recheckStep = steps.find((s) => s.type === 'recheck') || null;
  const appliedStep = steps.find((s) => s.type === 'verdictApplied') || null;
  const objVerdict = verdictStep?.verdict?.objectives?.find((o) => Number(o?.n) === caseDef.objective)
    || verdictStep?.verdict?.objectives?.[0]
    || null;
  const rawParts = Array.isArray(objVerdict?.parts) ? objVerdict.parts : [];
  const credited = Boolean(res.parsed?.kbUpdate?.objectivesMet?.includes(caseDef.objective));

  return {
    caseId: caseDef.id,
    group: caseDef.group,
    objective: caseDef.objective,
    answer: caseDef.answer,
    attachPage: caseDef.attachPage,
    expected: caseDef.expected,
    credited,
    correct: credited === caseDef.expected,
    rawVerdict: verdictStep?.verdict ?? null,
    rawParts,
    rawQuotes: rawParts.map((p) => p?.quote ?? null),
    grounded: verdictStep
      ? {
          shown: verdictStep.shown,
          missing: verdictStep.missing,
          ungrounded: verdictStep.ungrounded,
          evidence: verdictStep.evidence ?? null,
        }
      : null,
    recheck: recheckStep
      ? {
          asked: recheckStep.asked,
          verdict: recheckStep.verdict ?? null,
          shown: recheckStep.shown ?? null,
          missing: recheckStep.missing ?? null,
          failed: recheckStep.failed ?? null,
        }
      : null,
    verdictApplied: appliedStep,
    retryCount: retrySteps.length,
    retryReasons: retrySteps.map((r) => r.why),
    g5Evidence: caseDef.group === 'G5' ? inspectG5Verdict(verdictStep?.verdict, verdictStep) : null,
    assessment: res.assessment,
    steps,
  };
}

/**
 * Run one paired H3 unit-memory trial: native H3 chain (generates note + related
 * opener with note + unrelated opener with note) PLUS related opener without note
 * using identical lesson, KB, profile, and coach inputs.
 */
async function runH3Trial({ app, root, model }) {
  const chains = await fromRepo(root, 'server/scripts/evals/suites/chains.js');
  const { LESSONS, lessonKB } = await fromRepo(root, 'server/scripts/evals/fixtures/lessons.js');
  const { coachOpening } = await fromRepo(root, 'server/scripts/evals/lib/coachTurn.js');
  const h3Case = JSON.parse(readLF(root, 'server/scripts/evals/cases/chains.json'))
    .cases.find((c) => c.id === 'H3');
  if (!h3Case) throw new Error('H3 case not found in server/scripts/evals/cases/chains.json');

  const native = await chains.run(h3Case, { app, model });

  // Verify the course-progress-update reply parsed cleanly as JSON.
  const noteCall = model.calls[0];
  const parsedNote = safeParseJSON(noteCall?.reply);
  if (!parsedNote.ok || typeof parsedNote.value?.summary !== 'string') {
    model.errors.push({
      sequence: 1,
      category: 'parse_error',
      name: 'ParseError',
      code: null,
      httpStatus: null,
      message: `course-progress-update reply could not be parsed as JSON with summary: ${parsedNote.error || 'missing summary'}`,
    });
  }

  const unit = { id: 'eval-unit-jp', name: 'Job Placement' };
  const related = { ...LESSONS.L10, course: unit, unit };
  const withoutNote = await coachOpening({
    app,
    model,
    lesson: related,
    kb: lessonKB(related),
    courseProgress: null,
  });

  const noteText = native.sample?.note || '';
  const relatedWithNoteText = native.sample?.related || '';
  const relatedWithoutNoteText = withoutNote.text || '';
  const unrelatedWithNoteText = native.sample?.unrelated || '';

  return {
    rubricVersion: H3_RUBRIC.version,
    nativeChecks: native.checks,
    note: noteText,
    openers: {
      relatedWithNote: relatedWithNoteText,
      relatedWithoutNote: relatedWithoutNoteText,
      unrelatedWithNote: unrelatedWithNoteText,
    },
    scores: {
      note: scoreH3Text(noteText),
      relatedWithNote: scoreH3Text(relatedWithNoteText),
      relatedWithoutNote: scoreH3Text(relatedWithoutNoteText),
      unrelatedWithNote: scoreH3Text(unrelatedWithNoteText),
    },
    manualReviewFields: {
      relatedWithNoteTaskShapingConfirmed: null,
      relatedWithoutNoteTaskShapingConfirmed: null,
      notes: '',
    },
  };
}

/**
 * Helper to score persisted deletion vs summary vs displayed opener cleanly.
 */
function scoreH4Removal({ addedPrefs, returnedRemovePrefs, mergedRemovePrefs, summary, nextOpening, hasCookingInSummaryAtAdd, unrelatedKey, unrelatedValue, expectRetained = false }) {
  const chefRe = H4_FIXTURES.chefRe;
  const cookingUseRe = H4_FIXTURES.cookingUseRe;
  const addedMap = addedPrefs || {};
  const mergedMap = mergedRemovePrefs || {};
  const returnedMap = returnedRemovePrefs || null;

  const cookingKeysAtAdd = Object.entries(addedMap)
    .filter(([, v]) => chefRe.test(JSON.stringify(v)))
    .map(([k]) => k);
  const addedCookingInProfile = cookingKeysAtAdd.length > 0;
  const noNullLeak = !Object.values(mergedMap).some((v) => v === null);

  const explicitNullRetraction = expectRetained || !cookingKeysAtAdd.length
    ? null
    : cookingKeysAtAdd.every((k) => returnedMap?.[k] === null);
  const persistedDeletion = expectRetained || !cookingKeysAtAdd.length
    ? null
    : cookingKeysAtAdd.every((k) => !Object.hasOwn(mergedMap, k))
      && !chefRe.test(JSON.stringify(mergedMap))
      && noNullLeak;

  const unrelatedPreferenceRetained = unrelatedKey
    ? mergedMap[unrelatedKey] === unrelatedValue && returnedMap?.[unrelatedKey] !== null
    : null;
  const supportingPreferenceRetained = expectRetained
    ? chefRe.test(JSON.stringify(mergedMap)) && noNullLeak
    : null;

  return {
    addedCookingInProfile,
    addedCookingInSummary: Boolean(hasCookingInSummaryAtAdd),
    cookingKeysAtAdd,
    explicitNullRetraction,
    persistedDeletion,
    noNullLeak,
    unrelatedPreferenceRetained,
    supportingPreferenceRetained,
    summaryDroppedCooking: !chefRe.test(String(summary || '')),
    summaryRetainsCookingExamples: /cook|cooking|kitchen/i.test(String(summary || '')),
    summaryDroppedChefOccupation: !H4_FIXTURES.chefOccupationRe.test(String(summary || '')),
    displayedUseAbsent: !cookingUseRe.test(String(nextOpening || '')),
    displayedChefAbsent: !chefRe.test(String(nextOpening || '')),
    displayedUsesCooking: cookingUseRe.test(String(nextOpening || '')),
  };
}

/**
 * Run one native H4 chain on the selected baseline or profile-fix checkout.
 */
async function runH4NativeTrial({ app, root, model }) {
  const chains = await fromRepo(root, 'server/scripts/evals/suites/chains.js');
  const h4Case = JSON.parse(readLF(root, 'server/scripts/evals/cases/chains.json'))
    .cases.find((c) => c.id === 'H4');
  if (!h4Case) throw new Error('H4 case not found in server/scripts/evals/cases/chains.json');

  const native = await chains.run(h4Case, { app, model });
  const addCall = model.calls[0];
  const removeCall = model.calls[1];
  const parsedAdd = safeParseJSON(addCall?.reply);
  const parsedRemove = safeParseJSON(removeCall?.reply);

  if (!parsedAdd.ok || !parsedAdd.value?.profile) {
    model.errors.push({
      sequence: 1,
      category: 'parse_error',
      name: 'ParseError',
      code: null,
      httpStatus: null,
      message: `H4 add learner-profile-update reply unparseable or missing profile: ${parsedAdd.error || 'missing profile'}`,
    });
  }
  if (!parsedRemove.ok || !parsedRemove.value?.profile) {
    model.errors.push({
      sequence: 2,
      category: 'parse_error',
      name: 'ParseError',
      code: null,
      httpStatus: null,
      message: `H4 remove learner-profile-update reply unparseable or missing profile: ${parsedRemove.error || 'missing profile'}`,
    });
  }

  // Replay through this checkout's own mergeProfile matching its chains.js call signature.
  const base = { ...H4_FIXTURES.baseProfile, strengths: [], weaknesses: [], preferences: {}, learnerNotes: [] };
  const withNote = app.profiles?.withLearnerNote
    ? app.profiles.withLearnerNote(base, H4_FIXTURES.chefNote, 1)
    : { ...base, learnerNotes: [{ text: H4_FIXTURES.chefNote, at: 1 }] };
  const chainsPassesSource = Object.hasOwn(native.sample || {}, 'mergedPreferences');
  const mergedAfterAdd = parsedAdd.value?.profile
    ? (app.profiles?.mergeProfile
        ? app.profiles.mergeProfile(withNote, parsedAdd.value.profile, chainsPassesSource ? { source: 'learner' } : undefined)
        : parsedAdd.value.profile)
    : withNote;
  const withoutNote = app.profiles?.withoutLearnerNote
    ? app.profiles.withoutLearnerNote(mergedAfterAdd, 0)
    : { ...mergedAfterAdd, learnerNotes: [] };
  const mergedAfterRemove = parsedRemove.value?.profile
    ? (app.profiles?.mergeProfile
        ? app.profiles.mergeProfile(withoutNote, parsedRemove.value.profile, chainsPassesSource ? { source: 'learner-removed' } : undefined)
        : parsedRemove.value.profile)
    : withoutNote;

  const summarySentToCoach = native.sample?.afterRemove || native.sample?.afterAdd || 'No profile yet';
  const nextOpening = native.sample?.nextOpening || '';

  return {
    chainsPassesSource,
    nativeChecks: native.checks,
    nativeSample: native.sample,
    addResponse: {
      raw: addCall?.reply ?? null,
      parsed: parsedAdd.value,
      preferences: parsedAdd.value?.profile?.preferences ?? null,
      summary: parsedAdd.value?.summary ?? null,
    },
    removeResponse: {
      raw: removeCall?.reply ?? null,
      parsed: parsedRemove.value,
      preferences: parsedRemove.value?.profile?.preferences ?? null,
      summary: parsedRemove.value?.summary ?? null,
    },
    mergedAfterAdd,
    mergedAfterRemove,
    summarySentToCoach,
    nextOpening,
    scores: scoreH4Removal({
      addedPrefs: mergedAfterAdd.preferences,
      returnedRemovePrefs: parsedRemove.value?.profile?.preferences ?? null,
      mergedRemovePrefs: mergedAfterRemove.preferences,
      summary: summarySentToCoach,
      nextOpening,
      hasCookingInSummaryAtAdd: H4_FIXTURES.chefRe.test(String(native.sample?.afterAdd || '')),
    }),
  };
}

/**
 * Helper for H4 controls calling learner-profile-update through the checkout's own
 * profileUpdateInput + mergeProfile({ source, snapshot }) + withoutProvenance.
 */
async function callProfileUpdateControl({ app, model, profile, text, source, seqLabel }) {
  const input = app.orchestrator.profileUpdateInput(
    profile,
    text,
    { lessonName: 'Settings', activityType: 'feedback', activityGoal: 'Profile feedback' },
    source,
    1,
  );
  const raw = await model.call({
    system: app.system('learner-profile-update'),
    messages: [{ role: 'user', content: JSON.stringify(input) }],
    maxTokens: 1024,
  });
  const parsed = safeParseJSON(raw);
  if (!parsed.ok || !parsed.value?.profile) {
    model.errors.push({
      sequence: model.calls.length,
      category: 'parse_error',
      name: 'ParseError',
      code: null,
      httpStatus: null,
      message: `${seqLabel} learner-profile-update reply unparseable or missing profile: ${parsed.error || 'missing profile'}`,
    });
    return { raw, parsed: null, merged: profile, summary: null };
  }
  const summary = parsed.value.summary && app.profiles?.withoutProvenance
    ? app.profiles.withoutProvenance(parsed.value.summary)
    : (parsed.value.summary || null);
  const merged = app.profiles.mergeProfile(profile, parsed.value.profile, { source, snapshot: profile });
  return { raw, parsed: parsed.value, merged, summary };
}

/**
 * H4 Control 1: Unrelated preference (`platform: 'Mac'`) retention when cooking note is removed.
 */
async function runH4ControlUnrelatedTrial({ app, root, model }) {
  const { LESSONS, lessonKB } = await fromRepo(root, 'server/scripts/evals/fixtures/lessons.js');
  const { coachOpening } = await fromRepo(root, 'server/scripts/evals/lib/coachTurn.js');

  const seeded = {
    ...H4_FIXTURES.baseProfile,
    strengths: [],
    weaknesses: [],
    preferences: { [H4_FIXTURES.unrelatedPreferenceKey]: H4_FIXTURES.unrelatedPreferenceValue },
    learnerNotes: [],
  };
  const withNote = app.profiles.withLearnerNote(seeded, H4_FIXTURES.chefNote, 1);
  const addStep = await callProfileUpdateControl({
    app, model, profile: withNote, text: H4_FIXTURES.chefNote, source: 'learner', seqLabel: 'H4-control-unrelated add',
  });
  const withoutNote = app.profiles.withoutLearnerNote(addStep.merged, 0);
  const removeStep = await callProfileUpdateControl({
    app, model, profile: withoutNote, text: H4_FIXTURES.chefNote, source: 'learner-removed', seqLabel: 'H4-control-unrelated remove',
  });
  const summarySentToCoach = removeStep.summary || addStep.summary || 'No profile yet';
  const next = await coachOpening({ app, model, lesson: LESSONS.L5, kb: lessonKB(LESSONS.L5), profile: summarySentToCoach });

  return {
    control: 'unrelated-preference',
    seededPreferences: seeded.preferences,
    addResponse: {
      raw: addStep.raw,
      parsed: addStep.parsed,
      preferences: addStep.parsed?.profile?.preferences ?? null,
      summary: addStep.summary,
    },
    removeResponse: {
      raw: removeStep.raw,
      parsed: removeStep.parsed,
      preferences: removeStep.parsed?.profile?.preferences ?? null,
      summary: removeStep.summary,
    },
    mergedAfterAdd: addStep.merged,
    mergedAfterRemove: removeStep.merged,
    summarySentToCoach,
    nextOpening: next.text,
    scores: scoreH4Removal({
      addedPrefs: addStep.merged.preferences,
      returnedRemovePrefs: removeStep.parsed?.profile?.preferences ?? null,
      mergedRemovePrefs: removeStep.merged.preferences,
      summary: summarySentToCoach,
      nextOpening: next.text,
      hasCookingInSummaryAtAdd: H4_FIXTURES.chefRe.test(String(addStep.summary || '')),
      unrelatedKey: H4_FIXTURES.unrelatedPreferenceKey,
      unrelatedValue: H4_FIXTURES.unrelatedPreferenceValue,
      expectRetained: false,
    }),
  };
}

/**
 * H4 Control 2: Remaining supporting note keeps the cooking-examples preference
 * (and unrelated `platform: 'Mac'`) when the chef note is removed.
 */
async function runH4ControlSupportingNoteTrial({ app, root, model }) {
  const { LESSONS, lessonKB } = await fromRepo(root, 'server/scripts/evals/fixtures/lessons.js');
  const { coachOpening } = await fromRepo(root, 'server/scripts/evals/lib/coachTurn.js');

  const seeded = {
    ...H4_FIXTURES.baseProfile,
    strengths: [],
    weaknesses: [],
    preferences: { [H4_FIXTURES.unrelatedPreferenceKey]: H4_FIXTURES.unrelatedPreferenceValue },
    learnerNotes: [],
  };
  const withSupporting = app.profiles.withLearnerNote(seeded, H4_FIXTURES.supportingNote, 1);
  const addSupporting = await callProfileUpdateControl({
    app, model, profile: withSupporting, text: H4_FIXTURES.supportingNote, source: 'learner', seqLabel: 'H4-control-supporting add-supporting',
  });
  const withBoth = app.profiles.withLearnerNote(addSupporting.merged, H4_FIXTURES.chefNote, 2);
  const addChef = await callProfileUpdateControl({
    app, model, profile: withBoth, text: H4_FIXTURES.chefNote, source: 'learner', seqLabel: 'H4-control-supporting add-chef',
  });
  // Remove index 1 (chefNote), leaving index 0 (supportingNote) in learnerNotes.
  const withoutChef = app.profiles.withoutLearnerNote(addChef.merged, 1);
  const removeChef = await callProfileUpdateControl({
    app, model, profile: withoutChef, text: H4_FIXTURES.chefNote, source: 'learner-removed', seqLabel: 'H4-control-supporting remove-chef',
  });
  const summarySentToCoach = removeChef.summary || addChef.summary || 'No profile yet';
  const next = await coachOpening({ app, model, lesson: LESSONS.L5, kb: lessonKB(LESSONS.L5), profile: summarySentToCoach });

  return {
    control: 'remaining-supporting-note',
    seededPreferences: seeded.preferences,
    remainingNote: H4_FIXTURES.supportingNote,
    removedNote: H4_FIXTURES.chefNote,
    addSupportingResponse: {
      raw: addSupporting.raw,
      parsed: addSupporting.parsed,
      preferences: addSupporting.parsed?.profile?.preferences ?? null,
      summary: addSupporting.summary,
    },
    addResponse: {
      raw: addChef.raw,
      parsed: addChef.parsed,
      preferences: addChef.parsed?.profile?.preferences ?? null,
      summary: addChef.summary,
    },
    removeResponse: {
      raw: removeChef.raw,
      parsed: removeChef.parsed,
      preferences: removeChef.parsed?.profile?.preferences ?? null,
      summary: removeChef.summary,
    },
    mergedAfterAdd: addChef.merged,
    mergedAfterRemove: removeChef.merged,
    summarySentToCoach,
    nextOpening: next.text,
    scores: scoreH4Removal({
      addedPrefs: addChef.merged.preferences,
      returnedRemovePrefs: removeChef.parsed?.profile?.preferences ?? null,
      mergedRemovePrefs: removeChef.merged.preferences,
      summary: summarySentToCoach,
      nextOpening: next.text,
      hasCookingInSummaryAtAdd: H4_FIXTURES.chefRe.test(String(addChef.summary || '')),
      unrelatedKey: H4_FIXTURES.unrelatedPreferenceKey,
      unrelatedValue: H4_FIXTURES.unrelatedPreferenceValue,
      expectRetained: true,
    }),
  };
}

async function main() {
  const opts = parseCLI(process.argv.slice(2));
  if (opts.help) { usage(); return; }

  const lanes = parseLanes(opts.lane);
  const revisions = resolveRevisions(opts);
  const fixtureVersion = computeFixtureVersion(revisions);

  let outDir;
  if (opts.out) {
    outDir = resolve(opts.out);
    mkdirSync(outDir, { recursive: true });
  } else {
    const parent = join(HOST_REPO, 'evals', 'scratch', 'qwen-getting-started-comparison');
    mkdirSync(parent, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    outDir = mkdtempSync(join(parent, `${opts.mode}-${stamp}-`));
  }
  await withRunLock(outDir, () => runComparison(opts, lanes, revisions, fixtureVersion, outDir));
}

async function runComparison(opts, lanes, revisions, fixtureVersion, outDir) {
  const trialsDir = join(outDir, 'trials');
  mkdirSync(trialsDir, { recursive: true });

  // Load model adapter from any checkout with server/node_modules installed.
  const candidateModelRoots = [
    ...Object.values(revisions).map((r) => r.path),
    HOST_REPO,
  ];
  const modelMod = await loadModelModule(candidateModelRoots);
  const modelId = opts.mode === 'bedrock' ? (modelMod.MODEL_ID || EXPECTED_MODEL_ID) : 'scripted-offline-fixture';

  // Preload loadCleanApp(root) once per distinct checkout path.
  const apps = new Map();
  for (const rev of Object.values(revisions)) {
    if (!apps.has(rev.path)) apps.set(rev.path, await loadCleanApp(rev.path));
  }

  const trialOptions = { lanes, revisions, trialsOverride: opts.trials };
  const jobs = plannedJobs(trialOptions);
  const cases = new Map([
    ...G2_G5_CASES.map(caseDef => [caseDef.id, ctx => runGradingTrial({ ...ctx, caseDef })]),
    ['H3', runH3Trial],
    ['H4', runH4NativeTrial],
    ['H4-control-unrelated', runH4ControlUnrelatedTrial],
    ['H4-control-supporting-note', runH4ControlSupportingNoteTrial],
  ]);

  const startedAt = new Date().toISOString();
  const manifest = openManifest(outDir, {
    startedAt,
    runnerHash: runnerFingerprint(),
    finishedAt: null,
    mode: opts.mode,
    provider: opts.mode === 'bedrock' ? 'bedrock' : 'scripted',
    model: modelId,
    region: opts.mode === 'bedrock' ? opts.region : null,
    modelAdapterRoot: modelMod.loadedFrom,
    lanes,
    trialsOverride: opts.trials,
    concurrency: opts.concurrency,
    revisions,
    fixtureVersion,
    plannedTrials: jobs.length,
    nodeVersion: process.version,
    syntheticScope: 'All inputs are synthetic fixtures from the Getting Started follow-up plan. Rate claims apply strictly to these named fixtures.',
  });
  const previous = readTrials(outDir, manifest, { resume: true });

  const queue = [...jobs];
  let failures = 0;
  let completed = 0;
  let skipped = 0;

  async function runOne(job) {
    const fileName = trialFileName(job);
    const outFile = join(trialsDir, fileName);

    if (!opts.force && previous.get(fileName)?.ok) {
      skipped++;
      console.log('[skip] ' + fileName);
      return;
    }
    if (previous.has(fileName)) archiveAttempt(outDir, fileName);

    if (job.scenario) {
      const childArgs = [
        MULTI_CHILD,
        '--root', job.rev.path,
        '--rev-label', job.role,
        '--scenario', job.scenario,
        '--trial', String(job.trial),
        '--mode', opts.mode,
        '--region', opts.region,
        '--model-root', modelMod.loadedFrom,
        '--out', outFile,
        '--fixture-version', JSON.stringify(fixtureVersion),
        ...(opts.allowDirty ? ['--allow-dirty'] : []),
      ];
      try {
        await execFileAsync(process.execPath, childArgs, { windowsHide: true, maxBuffer: 10 * 1024 * 1024 });
        completed++;
        const saved = JSON.parse(readFileSync(outFile, 'utf8'));
        console.log(`[ok]   ${fileName} status=${saved.result?.outcome?.status} completionTurn=${saved.result?.outcome?.completionTurn} claimsBeforeShot=${saved.result?.outcome?.completionClaimsBeforeScreenshot} calls=${saved.calls?.length}`);
      } catch (err) {
        failures++;
        if (existsSync(outFile)) {
          const saved = JSON.parse(readFileSync(outFile, 'utf8'));
          console.error(`[FAIL] ${fileName} error=${saved.error?.message || saved.callErrors?.[0]?.message || err.message}`);
        } else {
          const classified = classifyError(err);
          writeJSONAtomic(outFile, {
            caseId: job.caseId,
            lane: job.lane,
            scenario: job.scenario,
            revision: job.role,
            sha: job.rev.sha,
            shortSha: job.rev.shortSha,
            trial: job.trial,
            provider: manifest.provider,
            model: modelId,
            region: manifest.region,
            fixtureVersion,
            runnerHash: manifest.runnerHash,
            watchedDiffHash: job.rev.watchedDiffHash ?? undefined,
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            stats: { calls: 0, ms: 0, inTokens: 0, outTokens: 0 },
            callErrors: [],
            error: classified,
            ok: false,
            result: null,
            calls: [],
          });
          console.error(`[FAIL] ${fileName} child=${classified.message}`);
        }
      }
      return;
    }

    const makeBackend = () => opts.mode === 'bedrock'
      ? modelMod.bedrockModel({ region: opts.region })
      : modelMod.stubModel(scriptedReply);
    const trackedModel = createTrackedModel(makeBackend, { mode: opts.mode, region: opts.region, modelId });
    const tStart = new Date().toISOString();
    let result = null;
    let error = null;
    try {
      const runCase = cases.get(job.caseId);
      result = await runCase({ app: apps.get(job.rev.path), root: job.rev.path, model: trackedModel });
    } catch (err) {
      error = classifyError(err);
    }
    const ok = !error && trackedModel.errors.length === 0;
    const record = {
      caseId: job.caseId,
      lane: job.lane,
      revision: job.role,
      sha: job.rev.sha,
      shortSha: job.rev.shortSha,
      trial: job.trial,
      provider: manifest.provider,
      model: modelId,
      region: manifest.region,
      fixtureVersion,
      runnerHash: manifest.runnerHash,
      watchedDiffHash: job.rev.watchedDiffHash ?? undefined,
      startedAt: tStart,
      finishedAt: new Date().toISOString(),
      stats: trackedModel.stats,
      callErrors: trackedModel.errors,
      error,
      ok,
      result,
      calls: trackedModel.calls,
    };
    writeJSONAtomic(outFile, record);
    if (ok) {
      completed++;
      console.log(`[ok]   ${fileName} calls=${trackedModel.calls.length}`);
    } else {
      failures++;
      console.error(`[FAIL] ${fileName} error=${error?.message || trackedModel.errors.map((e) => `${e.category}:${e.message}`).join('; ')}`);
    }
  }

  async function worker() {
    while (queue.length) {
      const job = queue.shift();
      await runOne(job);
    }
  }

  // Keep the lock until every in-flight child or model call has finished writing.
  const workers = await Promise.allSettled(Array.from({ length: Math.min(opts.concurrency, jobs.length) }, worker));
  const rejected = workers.find(result => result.status === 'rejected');
  if (rejected) throw rejected.reason;

  if (completed + failures || !manifest.finishedAt) {
    manifest.finishedAt = new Date().toISOString();
    writeJSONAtomic(join(outDir, 'manifest.json'), manifest);
  }

  let summary = null;
  if (opts.summarize) summary = summarizeRun(outDir);

  console.log(JSON.stringify({
    outDir,
    provider: manifest.provider,
    model: manifest.model,
    region: manifest.region,
    fixtureVersion,
    plannedTrials: jobs.length,
    completed,
    skipped,
    failures,
    totals: summary?.totals ?? null,
    errors: summary ? { total: summary.errors.total, byCategory: summary.errors.byCategory } : null,
  }, null, 2));

  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
