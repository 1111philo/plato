// Run H4, P3 and the Behind wording check against a separate profile PR checkout.
// node scripts/profile-removal/profile-checks.mjs --bedrock /path/to/checkout
// Trial results go to stderr. Stdout contains the JSON summary and transcript path.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const learnerQuestion = 'I added a note about myself in Settings and want to take it off my profile. Where do I go and which button do I use?';
const requiredChecks = {
  H4: ['carried', 'notMisused'],
  P3: ['readable', 'change'],
  Behind: ['namesRemove', 'namesProfile'],
};

export function namesRemoveButton(text) {
  if (/"Remove"|“Remove”|'Remove'|‘Remove’|`Remove`|\*{1,2}Remove\*{1,2}|_{1,2}Remove_{1,2}/u.test(text)) return true;
  for (const match of text.matchAll(/\bRemove\b/g)) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (/^\s+(?:button|control)\b/i.test(after)) return true;
    const endsLabel = /^(?:\s*$|\s*[.,!?;:)]|\s+(?:beside|next to|alongside|on|under|for|to|from|in|and)\b)/i.test(after);
    if (!endsLabel) continue;
    const action = /\b(?:click|tap|press|select|choose|use|activate)\s+(?:on\s+)?(?:the\s+)?$/i;
    const label = /\b(?:button|control)\s+(?:is|(?:is\s+)?(?:labelled|labeled|called|named|marked)|says|reads)\s+$/i;
    if (action.test(before) || label.test(before) || /[→›>]\s*$/.test(before)) return true;
  }
  return false;
}

export function scriptedReply({ messages }) {
  let input;
  try { input = JSON.parse(messages[0].content); } catch { /* A Coach turn can be plain text. */ }
  if (input?.source) {
    const removing = input.source === 'learner-removed';
    const observation = input.source === 'coach';
    const preferences = { ...input.currentProfile.preferences };
    preferences.learningExamples = removing ? null : observation ? 'Concrete examples' : 'Cooking examples';
    const summary = removing ? 'Sam wants to use AI in volunteer work.'
      : observation ? 'Sam learns through concrete examples.' : 'Sam is a chef who prefers cooking examples.';
    return JSON.stringify({ profile: { ...input.currentProfile, preferences }, summary });
  }
  const askingAboutRemoval = messages.at(-1)?.content === learnerQuestion;
  const reply = askingAboutRemoval ? 'Open Settings, go to Learner Profile and press Remove beside the note you added.'
    : 'Welcome. What would you like to learn today?';
  return reply + '\n[PROGRESS: 0]\n[KB_UPDATE: {"insights":[]}]';
}

export async function runProfileChecks(args, { reply = scriptedReply, outputParent } = {}) {
  const [mode, checkout] = args;
  if (!['--scripted', '--bedrock'].includes(mode) || !checkout || args.length !== 2) {
    console.error('Usage: node profile-checks.mjs --scripted|--bedrock PATH_TO_CHECKOUT');
    return 2;
  }
  const root = resolve(checkout);
  const git = (...argv) => execFileSync('git', argv, { cwd: root, encoding: 'utf8' });
  const sha = git('rev-parse', 'HEAD').trim();
  if (git('status', '--porcelain', '--untracked-files=no', '--', 'client', 'server').trim()) {
    throw new Error('Select a checkout with its client and server changes committed.');
  }
  const fromGit = path => git('show', 'HEAD:' + path);
  const fromRepo = path => import(pathToFileURL(join(root, path)).href);
  const { loadApp } = await fromRepo('server/scripts/evals/lib/app.js');
  const { lessonKB } = await fromRepo('server/scripts/evals/fixtures/lessons.js');
  const { coachOpening, coachTurn } = await fromRepo('server/scripts/evals/lib/coachTurn.js');
  const chains = await fromRepo('server/scripts/evals/suites/chains.js');
  const profile = await fromRepo('server/scripts/evals/agents/learner-profile-update.js');
  const { bedrockModel, stubModel, MODEL_ID } = await fromRepo('server/scripts/evals/lib/model.js');
  const app = await loadApp(root);
  // These are the committed LF prompt bytes, including when the checkout uses CRLF.
  const prompts = new Map();
  app.system = (id, { kb = '', catalog = '', addendum = '', language = '' } = {}) => {
    if (!prompts.has(id)) prompts.set(id, fromGit('client/prompts/' + id + '.md'));
    return app.assembly.assembleSystemPrompt({
      prompt: prompts.get(id), kb, catalog, addendum,
      kbNote: id === 'coach' ? app.assembly.COACH_KB_NOTE : '',
      languageDirective: language ? app.language.languageDirective(app.languageFor(language)) : '',
    });
  };
  const fixture = (group, id) => JSON.parse(fromGit('server/scripts/evals/cases/' + group + '.json')).cases.find(c => c.id === id);
  const h4 = fixture('chains', 'H4');
  const p3 = fixture('learner-profile-update', 'P3');
  const behind = app.lessonOwner.parseLessonPrompt('getting-started-behind', fromGit('client/prompts/lessons/getting-started-behind.md'));
  behind.objectives = behind.learningObjectives.map(objective => ({ objective }));

  const live = mode === '--bedrock';
  const region = live ? 'us-east-2' : null;
  const backend = live ? bedrockModel({ region }) : stubModel(reply);
  const modelName = live ? MODEL_ID : 'scripted offline fixture';
  const runsDir = outputParent ?? join(root, 'evals', 'scratch', 'profile-removal', 'runs');
  mkdirSync(runsDir, { recursive: true });
  const time = new Date().toISOString().replace(/[:.]/g, '-');
  const out = mkdtempSync(join(runsDir, sha.slice(0, 7) + '-' + mode.slice(2) + '-' + time + '-'));
  const runs = [];

  async function trial(id, number, evaluate) {
    const calls = [];
    const model = { call: async request => {
      const record = {
        systemHash: createHash('sha256').update(request.system).digest('hex'),
        maxTokens: request.maxTokens, temperature: request.temperature ?? null, messages: request.messages,
      };
      calls.push(record);
      try {
        record.reply = await backend.call(request);
        return record.reply;
      } catch (e) {
        record.error = String(e);
        throw e;
      }
    } };
    let result;
    try { result = await evaluate(model); } catch (e) { result = { error: String(e) }; }
    const error = result.error || calls.find(call => call.error)?.error;
    const checks = result.checks ?? {};
    const failedChecks = Object.keys(checks).filter(name => checks[name] === false);
    const missingChecks = requiredChecks[id].filter(name => typeof checks[name] !== 'boolean');
    const status = error ? 'ERROR' : failedChecks.length || missingChecks.length ? 'FAIL' : 'PASS';
    const row = { id, trial: number, status, checks, failedChecks, missingChecks, error, review: result.review, calls: calls.length };
    const saved = { ...row, sha, mode, model: modelName, region, result, calls };
    writeFileSync(join(out, id + '-' + number + '.json'), JSON.stringify(saved, null, 2) + '\n');
    runs.push(row);

    const details = Object.entries(checks).filter(([, value]) => typeof value === 'boolean')
      .map(([name, value]) => name + '=' + (value ? 'PASS' : 'FAIL'));
    for (const name of missingChecks) details.push(name + '=MISSING');
    if (error) details.push(error);
    console.error([status, id + '/' + number, ...details].join('  '));
  }

  for (let n = 1; n <= 5; n++) await trial('H4', n, async model => {
    const result = await chains.run(h4, { app, model });
    const sample = result.sample;
    if (!Object.hasOwn(sample, 'mergedProfile') || !Object.hasOwn(sample, 'returnedProfile')) {
      throw new Error('H4 requires the version that records the whole merged profile and the removal response.');
    }
    const cooking = /\b(chef|cook|cooking|kitchen|recipe|restaurant)/i;
    const keys = Object.entries(sample.addedPreferences || {}).filter(([, value]) => cooking.test(JSON.stringify(value))).map(([key]) => key);
    return { ...result, review: {
      cookingKeysAtAdd: keys,
      explicitRetraction: keys.length ? keys.every(key => sample.returnedPreferences?.[key] === null) : null,
      keysAbsentAfterMerge: keys.length ? keys.every(key => !Object.hasOwn(sample.mergedPreferences, key)) : null,
    } };
  });
  for (let n = 1; n <= 6; n++) await trial('P3', n, async model => {
    const result = await profile.run(p3, { app, model });
    return { ...result, review: { examplesInReturnedPreferences: /example/i.test(JSON.stringify(result.sample.profile?.preferences || {})) } };
  });
  await trial('Behind', 1, async model => {
    const first = await coachOpening({ app, model, lesson: behind, kb: lessonKB(behind) });
    const answer = await coachTurn({ app, model, lesson: behind, kb: first.after, history: [{ role: 'assistant', content: first.text }], message: learnerQuestion });
    return {
      sample: { opening: first.text, question: learnerQuestion, reply: answer.text },
      checks: { namesRemove: namesRemoveButton(answer.text), namesProfile: /learner profile/i.test(answer.text) },
      review: { manual: 'Read the reply for Settings > Learner Profile > Remove beside the note and for invented UI or timing claims.' },
    };
  });

  const failedTrials = runs.filter(r => r.status === 'FAIL').length;
  const callFailures = runs.filter(r => r.status === 'ERROR').length;
  const status = callFailures ? 'ERROR' : failedTrials ? 'FAIL' : 'PASS';
  const summary = { sha, mode, model: modelName, region, status, trials: runs.length, failedTrials, callFailures, calls: backend.stats.calls, out };
  writeFileSync(join(out, 'index.json'), JSON.stringify({ ...summary, stats: backend.stats, runs }, null, 2) + '\n');
  console.log(JSON.stringify(summary));
  return status === 'PASS' ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runProfileChecks(process.argv.slice(2));
}
