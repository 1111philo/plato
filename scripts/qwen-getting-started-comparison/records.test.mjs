import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

import { summarizeRun } from './summarize.mjs';
import { createTrackedModel } from './runtime.mjs';
import { withRunLock } from './records.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.env.PLATO_TEST_ROOT || join(here, '../..'));
const sandbox = mkdtempSync(join(tmpdir(), 'plato-comparison-test-'));
const seed = join(sandbox, 'scripted');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, value) => writeFileSync(path, JSON.stringify(value));
const run = (out, ...args) => spawnSync(process.execPath, [
  join(here, 'run.mjs'), '--mode', 'scripted', '--root', root, '--lane', 'grading',
  '--trials', '1', '--out', out, ...args,
], { encoding: 'utf8' });

function copyRun(name) {
  const out = join(sandbox, name);
  cpSync(seed, out, { recursive: true });
  return out;
}

before(() => {
  const result = run(seed);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(read(join(seed, 'results.json')).totals.successfulTrials, 4);
});
after(() => rmSync(sandbox, { recursive: true, force: true }));

test('default output goes under the tooling checkout’s evals/scratch when launched elsewhere', () => {
  const toolDir = join(sandbox, 'scripts', 'qwen-getting-started-comparison');
  cpSync(here, toolDir, { recursive: true });
  const result = spawnSync(process.execPath, [
    join(toolDir, 'run.mjs'), '--scripted', '--root', root, '--lane', 'grading', '--trials', '1',
  ], { cwd: tmpdir(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const outputParent = join(sandbox, 'evals', 'scratch', 'qwen-getting-started-comparison');
  const runs = readdirSync(outputParent);
  assert.equal(runs.length, 1);
  assert.equal(read(join(outputParent, runs[0], 'results.json')).totals.successfulTrials, 4);
});

test('only one process can run or rebuild reports in an output directory at a time', async () => {
  const out = copyRun('contended');
  await assert.rejects(withRunLock(out, () => {
    const manifest = readFileSync(join(out, 'manifest.json'));
    const report = readFileSync(join(out, 'report.md'));
    const runner = run(out, '--force');
    const summarizer = spawnSync(process.execPath, [join(here, 'summarize.mjs'), out], { encoding: 'utf8' });
    for (const contender of [runner, summarizer]) {
      assert.equal(contender.status, 1);
      assert.match(contender.stderr, /Run directory is locked/);
    }
    assert.deepEqual(readFileSync(join(out, 'manifest.json')), manifest);
    assert.deepEqual(readFileSync(join(out, 'report.md')), report);
    assert.equal(readdirSync(out).includes('attempts'), false);
    throw new Error('interrupted operation');
  }), /interrupted operation/);
  const resumed = run(out);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /"skipped": 4/);
  assert.equal(readdirSync(out).includes('.comparison.lock'), false);
});

test('changed provider or trial plan cannot replace a previous run, even with force', () => {
  for (const [name, adjust, args] of [
    ['provider', m => ({ ...m, mode: 'bedrock', provider: 'bedrock', model: 'qwen.qwen3-vl-235b-a22b', region: 'us-east-2' }), []],
    ['plan', m => m, ['--trials', '2', '--force']],
  ]) {
    const out = copyRun(name);
    const manifest = join(out, 'manifest.json');
    write(manifest, adjust(read(manifest)));
    const before = readFileSync(manifest);
    const report = readFileSync(join(out, 'report.md'));
    const result = run(out, ...args);
    assert.notEqual(result.status, 0, name);
    assert.deepEqual(readFileSync(manifest), before);
    assert.deepEqual(readFileSync(join(out, 'report.md')), report);
  }
});

test('report creation and resume both reject a foreign trial before changing evidence', () => {
  for (const [name, change] of [
    ['provider', r => { r.provider = 'bedrock'; }],
    ['model', r => { r.model = 'another model'; }],
    ['region', r => { r.region = 'us-east-2'; }],
    ['full-sha', r => { r.sha = r.sha.slice(0, 7) + '0'.repeat(33); }],
    ['fixtures', r => { r.fixtureVersion.hash = 'different'; }],
    ['trial-number', r => { r.trial = 2; }],
  ]) {
    const out = copyRun('foreign-' + name);
    const trials = join(out, 'trials');
    const file = join(trials, readdirSync(trials)[0]);
    const record = read(file);
    change(record);
    write(file, record);
    const before = readFileSync(join(out, 'report.md'));
    assert.throws(() => summarizeRun(out), undefined, name);
    assert.notEqual(run(out).status, 0, name);
    assert.deepEqual(readFileSync(join(out, 'report.md')), before);
    assert.deepEqual(read(file), record);
  }
  const extra = copyRun('unexpected-file');
  const trialDir = join(extra, 'trials');
  cpSync(join(trialDir, readdirSync(trialDir)[0]), join(trialDir, 'leftover.json'));
  assert.throws(() => summarizeRun(extra));
  assert.notEqual(run(extra).status, 0);
});

test('a partial run shows the planned denominator and resumes only the missing trial', () => {
  const out = copyRun('interrupted');
  const trials = join(out, 'trials');
  const [missing, kept] = readdirSync(trials);
  const before = readFileSync(join(trials, kept));
  rmSync(join(trials, missing));
  const partial = summarizeRun(out);
  assert.equal(partial.totals.missingTrials, 1);
  assert.equal(partial.totals.successfulTrials, 3);
  assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /3\/4/);
  const resumed = run(out, '--concurrency', '2');
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /"skipped": 3/);
  assert.deepEqual(readFileSync(join(trials, kept)), before);
  assert.equal(summarizeRun(out).totals.missingTrials, 0);
});

test('five correct answers out of twelve do not meet the registered six-trial criterion', () => {
  const out = join(sandbox, 'twelve');
  const result = run(out, '--trials', '12');
  assert.equal(result.status, 0, result.stderr);
  const trials = join(out, 'trials');
  for (const name of readdirSync(trials).filter(n => n.startsWith('G2-greeting__'))) {
    const r = read(join(trials, name));
    r.result.correct = r.trial <= 5;
    write(join(trials, name), r);
  }
  const grade = summarizeRun(out).grading.byCase['G2-greeting'];
  assert.equal(grade.correct, 5);
  assert.equal(grade.meetsFiveOfSixAid, null);
});

test('retry keeps a failed trial intact under attempts and counts only the replacement', () => {
  const out = copyRun('retry');
  const trials = join(out, 'trials');
  const file = join(trials, readdirSync(trials)[0]);
  const failed = read(file);
  failed.ok = false;
  failed.callErrors = [{ category: 'provider_error', message: 'Scripted throttle for recovery test' }];
  write(file, failed);
  const rawFailure = readFileSync(file);
  const retry = run(out);
  assert.equal(retry.status, 0, retry.stderr);
  assert.match(retry.stdout, /"skipped": 3/);
  const [archived] = readdirSync(join(out, 'attempts'));
  assert.deepEqual(readFileSync(join(out, 'attempts', archived)), rawFailure);
  const { totals } = summarizeRun(out);
  assert.equal(totals.earlierAttempts, 1);
  assert.equal(totals.successfulTrials, 4);
  assert.equal(totals.missingTrials, 0);
});

function copyRunnerWithAssessor(name, replacement) {
  const broken = join(sandbox, name);
  mkdirSync(broken);
  for (const name of readdirSync(here).filter(n => n.endsWith('.mjs'))) {
    cpSync(join(here, name), join(broken, name));
  }
  const script = join(broken, 'scripted.mjs');
  const source = readFileSync(script, 'utf8');
  const branch = 'return handleAssessor(parsed);';
  assert.ok(source.includes(branch));
  writeFileSync(script, source.replace(branch, replacement));
  return join(broken, 'run.mjs');
}

test('unreadable Assessor replies are visible even when the real lesson engine keeps going', () => {
  const runner = copyRunnerWithAssessor('broken-runner', "return 'unreadable verdict';");
  const out = join(sandbox, 'broken-output');
  const result = spawnSync(process.execPath, [
    runner, '--mode', 'scripted', '--root', root,
    '--lane', 'multi', '--trials', '1', '--out', out,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 1, result.stdout);
  const summary = read(join(out, 'results.json'));
  assert.equal(summary.totals.failedTrials, 3);
  assert.equal(summary.totals.successfulTrials, 0);
  assert.ok(summary.errors.byCategory.parse_error >= 3);
  assert.equal(summary.errors.byCategory.provider_error, 0);
  assert.ok(summary.multi.every(s => s.turns.length && !s.ok));
});

test('overlapping profile and unit-note calls each retain their own token usage', async () => {
  const makeBackend = () => {
    const stats = { calls: 0, ms: 0, inTokens: 0, outTokens: 0 };
    return { id: 'synthetic', stats, async call(request) {
      await request.ready.promise;
      stats.calls++;
      stats.inTokens += request.tokens;
      stats.outTokens += 2 * request.tokens;
      return 'ok';
    } };
  };
  const model = createTrackedModel(makeBackend, { mode: 'scripted' });
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const a = model.call({ messages: [], ready: first, tokens: 3 });
  const b = model.call({ messages: [], ready: second, tokens: 7 });
  second.resolve();
  await b;
  first.resolve();
  await a;
  assert.deepEqual(model.calls.map(c => c.usage), [
    { input_tokens: 3, output_tokens: 6 }, { input_tokens: 7, output_tokens: 14 },
  ]);
  assert.deepEqual([model.stats.calls, model.stats.inTokens, model.stats.outTokens], [2, 10, 20]);
});

test('a failed quote recheck is excluded from grading accuracy and counted once', () => {
  const runner = copyRunnerWithAssessor('failed-recheck', `
    if (!parsed.recheck) {
      return JSON.stringify({ objectives: [{ n: parsed.check[0], shown: true, quote: 'an invented learner quote' }] });
    }
    if (parsed.check[0] === 3) throw new Error('Bedrock unavailable');
    return 'unreadable verdict';
  `);
  const out = join(sandbox, 'failed-recheck-output');
  const result = spawnSync(process.execPath, [
    runner, '--mode', 'scripted', '--root', root, '--lane', 'grading', '--out', out,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 1, result.stdout);
  const summary = read(join(out, 'results.json'));
  assert.equal(summary.errors.byCategory.parse_error, 12);
  assert.equal(summary.errors.byCategory.provider_error, 12);
  for (const grade of Object.values(summary.grading.byCase)) {
    assert.equal(grade.successfulTrials, 0);
    assert.equal(grade.errorTrials, 6);
    assert.equal(grade.correct, 0);
    assert.equal(grade.meetsFiveOfSixAid, null);
  }
});
