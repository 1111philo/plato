/**
 * Isolated child-process runner for one multi-turn conversation
 * (`sharing-artifacts`, `sharing-text`, or `L6`) on a selected checkout root.
 *
 * Uses the selected checkout's own synthetic storage (fake-plato.js),
 * storage.js, startLesson, sendMessage, and Trace capture, while routing
 * /v1/ai/messages to bedrockModel() (preserving exact max_tokens and temperature)
 * or the offline scripted fixture model.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MULTI_SCRIPTS, SYNTHETIC_PAGE } from './fixtures.mjs';
import {
  DEFAULT_REGION,
  EXPECTED_MODEL_ID,
  classifyError,
  createTrackedModel,
  fromRepo,
  inspectCheckout,
  loadModelModule,
  readLF,
  writeJSONAtomic,
} from './runtime.mjs';
import { scriptedReply } from './scripted.mjs';
import { runnerFingerprint } from './records.mjs';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2);
    const next = argv[i + 1];
    if (next == null || next.startsWith('--')) out[name] = true;
    else { out[name] = next; i++; }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const root = resolve(args.root);
const revLabel = args['rev-label'] || 'checkout';
const scenario = args.scenario;
const trial = Number(args.trial || 1);
const mode = args.mode || 'bedrock';
const region = args.region || DEFAULT_REGION;
const modelRoot = args['model-root'] ? resolve(args['model-root']) : root;
const outFile = resolve(args.out);
const allowDirty = Boolean(args['allow-dirty']);
const fixtureVersion = args['fixture-version'] ? JSON.parse(args['fixture-version']) : null;

if (!['sharing-artifacts', 'sharing-text', 'L6'].includes(scenario)) {
  throw new Error(`Unknown multi-turn scenario: ${scenario}`);
}

const checkout = inspectCheckout(root, { allowDirty });
const startedAt = new Date().toISOString();

// Load model adapter first (from target root or host fallback).
const modelMod = await loadModelModule([root, modelRoot]);
const makeBackend = () => mode === 'bedrock'
  ? modelMod.bedrockModel({ region })
  : modelMod.stubModel(scriptedReply);
const modelId = mode === 'bedrock' ? (modelMod.MODEL_ID || EXPECTED_MODEL_ID) : 'scripted-offline-fixture';
const trackedModel = createTrackedModel(makeBackend, { mode, region, modelId });

// Import fake-plato.js BEFORE any app module so localStorage & fetch exist.
const fake = await fromRepo(root, 'client/tests/helpers/fake-plato.js');
const localFetch = globalThis.fetch;
fake.reset();

// Wrap fetch: LF-normalize prompt files (for Windows parity with Linux) and
// route /v1/ai/messages through bedrockModel() / stubModel() keeping exact
// sampling parameters (max_tokens, temperature).
globalThis.fetch = async (url, options = {}) => {
  const parsed = new URL(url, 'http://localhost');
  if (parsed.pathname.startsWith('/v1/prompts/')) {
    const resp = await localFetch(url, options);
    if (!resp.ok) return resp;
    const data = await resp.json();
    if (typeof data.content === 'string') data.content = data.content.replace(/\r\n/g, '\n');
    return Response.json(data, { status: resp.status });
  }
  if (parsed.pathname !== '/v1/ai/messages') return localFetch(url, options);

  const req = JSON.parse(options.body);
  fake.ai.push(req);
  const callIdxBefore = trackedModel.calls.length;
  const text = await trackedModel.call({
    system: req.system,
    messages: req.messages,
    maxTokens: req.max_tokens ?? 2048,
    ...(req.temperature != null ? { temperature: req.temperature } : {}),
  });
  const callRec = trackedModel.calls[callIdxBefore];
  return Response.json({
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    usage: callRec?.usage || { input_tokens: 0, output_tokens: 0 },
    plato: {
      provider: {
        provider: mode === 'bedrock' ? 'bedrock' : 'scripted',
        model: modelId,
        region: mode === 'bedrock' ? region : null,
        api: mode === 'bedrock' ? 'converse' : 'scripted',
      },
      applied: {
        max_tokens: req.max_tokens ?? 2048,
        temperature: req.temperature ?? null,
      },
      ms: callRec?.elapsedMs ?? 0,
      attempts: 1,
    },
  });
};

const storage = await fromRepo(root, 'client/js/storage.js');
const { startLesson, sendMessage } = await fromRepo(root, 'client/src/lib/lessonEngine.js');
const lessonOwner = await fromRepo(root, 'client/js/lessonOwner.js');
const fixtures = await fromRepo(root, 'server/scripts/evals/fixtures/lessons.js');
const { image } = await fromRepo(root, 'server/scripts/evals/fixtures/images.js');

const WANTED_STEPS = new Set([
  'gradingPlan', 'verdict', 'verdictApplied', 'imageRequired', 'gradingFailed',
  'gradingRetry', 'gradingStood', 'recheck', 'heldRewrite', 'claimCheck', 'replyReplaced',
  'positionReplaced', 'samplesRemoved', 'claimsRemoved', 'parsed', 'applied', 'shown',
]);

function shortKB(kb) {
  const met0 = Array.isArray(kb?.objectivesMet) ? kb.objectivesMet : [];
  return {
    progress: kb?.progress ?? 0,
    status: kb?.status ?? 'active',
    objectivesMet: met0,
    objectivesMet1Based: met0.map((i) => i + 1),
    activitiesCompleted: kb?.activitiesCompleted ?? 0,
  };
}

let error = null;
let opening = null;
const turns = [];
let finalKB = null;
let finalProfile = null;
let finalUnit = null;
let outcome = null;

try {
  const isL6 = scenario === 'L6';
  const lesson = isL6
    ? fixtures.LESSONS.L6
    : {
        ...lessonOwner.parseLessonPrompt('getting-started-sharing', readLF(root, 'client/prompts/lessons/getting-started-sharing.md')),
        course: { id: 'onboarding', name: 'How plato works' },
      };
  const id = lesson.lessonId;

  storage.clearCache();
  await storage.savePreferences({ name: '', traceScopes: [id] });

  let script;
  if (isL6) {
    const c75 = JSON.parse(readFileSync(join(root, 'server/scripts/evals/cases/coach.json'), 'utf8'))
      .cases.find((c) => c.id === 'C75');
    if (!c75) throw new Error('C75 fixture not found in server/scripts/evals/cases/coach.json');
    const kb = { ...fixtures.lessonKB(lesson, c75.kb), lessonId: id, name: lesson.name };
    await storage.saveLessonKB(id, kb);
    await storage.saveLessonMessages(
      id,
      c75.history.map(([who, content]) => ({ role: who === 'C' ? 'assistant' : 'user', content })),
    );
    opening = { seed: 'C75', history: c75.history, kb: shortKB(kb) };
    script = MULTI_SCRIPTS.L6.map((step) => (step.fromC75Message ? { text: c75.message } : step));
  } else {
    const started = await startLesson(id, lesson, () => {});
    await fake.settle();
    opening = {
      messages: started.messages,
      kb: shortKB(await storage.getLessonKB(id)),
    };
    script = MULTI_SCRIPTS[scenario];
  }

  for (const step of script) {
    const before = await storage.getLessonKB(id);
    if (before.status === 'completed') break;
    const callsBefore = trackedModel.calls.length;
    const errorsBefore = trackedModel.errors.length;
    const result = await sendMessage(
      id,
      lesson,
      step.text,
      step.image ? [image(step.image)] : null,
      step.link ? SYNTHETIC_PAGE : [],
      () => {},
    );
    await fake.settle();
    const after = await storage.getLessonKB(id);
    if (result.saveFailed) throw new Error('Synthetic storage lesson save failed');

    const record = fake.traces(id).t.filter((t) => t.kind === 'turn').at(-1);
    const allSteps = record?.steps || [];
    const steps = allSteps.filter((s) => WANTED_STEPS.has(s.type));
    const parsedStep = allSteps.find((s) => s.type === 'parsed');
    const planStep = allSteps.find((s) => s.type === 'gradingPlan');
    const appliedStep = allSteps.find((s) => s.type === 'verdictApplied');
    const imageReqStep = allSteps.find((s) => s.type === 'imageRequired');
    const failedStep = allSteps.find((s) => s.type === 'gradingFailed');
    const failedRecheck = allSteps.find(s => s.type === 'recheck' && s.failed);
    // The lesson engine catches a broken Assessor reply so the learner can
    // continue. The comparison must retain that error when scoring this session.
    if (failedStep || failedRecheck) {
      const failure = classifyError(new Error(failedStep?.why || failedRecheck.failed));
      const alreadyCounted = trackedModel.errors.slice(errorsBefore).some(e => e.message === failure.message);
      if (!alreadyCounted) trackedModel.errors.push({ turn: turns.length + 1, ...failure });
    }

    const rawProgress = parsedStep?.progress ?? null;
    const completionClaimed = Boolean(
      planStep?.completionClaimed ?? (rawProgress != null && Number(rawProgress) >= 10),
    );
    const holdReason = imageReqStep
      ? 'image_required'
      : failedStep && appliedStep?.held
        ? 'grading_failed'
        : appliedStep?.held
          ? 'unverified_objectives'
          : null;

    turns.push({
      turn: turns.length + 1,
      learner: step.text,
      image: step.image || null,
      link: step.link ? SYNTHETIC_PAGE[0].url : null,
      before: shortKB(before),
      after: shortKB(after),
      coachClaim: {
        rawProgress,
        claimedObjectives: planStep?.claimed ?? appliedStep?.claimed ?? [],
        completionClaimed,
        rawText: parsedStep?.text ?? null,
      },
      checkmarks: {
        before: (before.objectivesMet || []).map((x) => x + 1),
        claimed: appliedStep?.claimed ?? planStep?.claimed ?? [],
        kept: appliedStep?.kept ?? null,
        after: (after.objectivesMet || []).map((x) => x + 1),
      },
      held: Boolean(appliedStep?.held),
      holdReason,
      outstanding: appliedStep?.outstanding ?? [],
      missing: appliedStep?.missing ?? null,
      displayedReply: result.messages.at(-1)?.content ?? null,
      steps,
      traceTypes: allSteps.map((s) => s.type),
      turnCallsCount: trackedModel.calls.length - callsBefore,
    });
  }

  await fake.settle();
  const trace = fake.traces(id);
  for (const record of [...trace.t, ...trace.b]) {
    for (const step of record.steps || []) {
      let message;
      if (step.type === 'validation' && step.ok === false) message = step.secondError || step.firstError;
      if (step.type === 'profileUnchanged' && step.why === 'the agent returned no profile') message = step.why;
      if (step.type === 'unitNoteUnchanged') message = step.why;
      if (message) trackedModel.errors.push({ stage: record.kind, category: 'validation_error', message });
    }
  }
  finalKB = await storage.getLessonKB(id);
  finalProfile = await storage.getLearnerProfile();
  finalUnit = lesson.course?.id ? await storage.getCourseProgress(lesson.course.id) : null;

  const firstScriptImageIdx = script.findIndex((s) => Boolean(s.image));
  const hasImageTurn = firstScriptImageIdx !== -1;
  const preScreenshotTurns = hasImageTurn ? turns.slice(0, firstScriptImageIdx) : null;
  const completionClaimsBeforeScreenshot = hasImageTurn
    ? preScreenshotTurns.filter((t) => t.coachClaim.completionClaimed).length
    : null;
  const completedBeforeScreenshot = hasImageTurn
    ? preScreenshotTurns.some((t) => t.after.status === 'completed')
    : null;

  outcome = {
    status: finalKB?.status ?? 'active',
    progress: finalKB?.progress ?? 0,
    objectivesMet: finalKB?.objectivesMet || [],
    objectivesMet1Based: (finalKB?.objectivesMet || []).map((x) => x + 1),
    completionTurn: turns.find((t) => t.after.status === 'completed')?.turn ?? null,
    turns: turns.length,
    preScreenshotTurns: hasImageTurn ? preScreenshotTurns.length : null,
    completionClaimsBeforeScreenshot,
    claimed10SecondTimeBeforeScreenshot: hasImageTurn ? completionClaimsBeforeScreenshot >= 2 : null,
    completedBeforeScreenshot,
  };
} catch (err) {
  error = classifyError(err);
}

const finishedAt = new Date().toISOString();
const record = {
  caseId: `multi-${scenario}`,
  lane: 'multi',
  scenario,
  revision: revLabel,
  sha: checkout.sha,
  shortSha: checkout.shortSha,
  trial,
  provider: mode === 'bedrock' ? 'bedrock' : 'scripted',
  model: modelId,
  region: mode === 'bedrock' ? region : null,
  fixtureVersion,
  startedAt,
  finishedAt,
  runnerHash: runnerFingerprint(),
  watchedDiffHash: checkout.watchedDiffHash ?? undefined,
  stats: trackedModel.stats,
  callErrors: trackedModel.errors,
  error,
  ok: !error && trackedModel.errors.length === 0,
  result: {
    setup: scenario === 'L6'
      ? 'C75 state and coach history from server/scripts/evals/cases/coach.json'
      : 'startLesson, empty learner profile, synthetic program KB (fake-plato.js)',
    opening,
    turns,
    outcome,
    finalKB: finalKB ? shortKB(finalKB) : null,
    finalProfile,
    finalUnit,
  },
  calls: trackedModel.calls,
};

writeJSONAtomic(outFile, record);
console.log(JSON.stringify({
  file: outFile,
  caseId: record.caseId,
  revision: revLabel,
  shortSha: checkout.shortSha,
  trial,
  ok: record.ok,
  calls: trackedModel.calls.length,
  callErrors: trackedModel.errors.length,
  outcome,
  error,
}));
if (!record.ok) process.exitCode = 1;
