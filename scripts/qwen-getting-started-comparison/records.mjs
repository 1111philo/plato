import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { G2_G5_CASES, MULTI_SCRIPTS } from './fixtures.mjs';

const laneCases = {
  grading: G2_G5_CASES.map(c => c.id),
  multi: Object.keys(MULTI_SCRIPTS).map(s => 'multi-' + s),
  h3: ['H3'],
  h4: ['H4'],
  'h4-controls': ['H4-control-unrelated', 'H4-control-supporting-note'],
};
export const ALL_LANES = Object.keys(laneCases);
const defaultTrials = { grading: 6, multi: 1, h3: 5, h4: 5, 'h4-controls': 5 };

export function plannedJobs({ lanes, revisions, trialsOverride }) {
  const firstRole = (...roles) => roles.find(r => revisions[r]) ?? Object.keys(revisions)[0];
  const paired = (roles, fallback) => {
    const selected = roles.filter(r => revisions[r]);
    return selected.length ? selected : [fallback];
  };
  const roles = {
    grading: [firstRole('main', 'checkout')],
    multi: paired(['main', 'draft'], firstRole('checkout', 'profile')),
    h3: [firstRole('main', 'checkout')],
    h4: paired(['main', 'profile'], firstRole('checkout', 'draft')),
    'h4-controls': [firstRole('profile', 'checkout', 'main')],
  };
  const jobs = [];
  for (const lane of lanes) {
    if (!laneCases[lane]) throw new Error('Unknown comparison lane ' + lane);
    const count = trialsOverride ?? defaultTrials[lane];
    if (!Number.isSafeInteger(count) || count < 1) throw new Error('Invalid trial count');
    for (const caseId of laneCases[lane]) {
      for (const role of roles[lane]) {
        const rev = revisions[role];
        if (!rev || rev.shortSha !== rev.sha.slice(0, 7)) throw new Error('Invalid revision for ' + role);
        for (let trial = 1; trial <= count; trial++) {
          jobs.push({ lane, caseId, role, rev, trial, scenario: lane === 'multi' ? caseId.slice(6) : null });
        }
      }
    }
  }
  return jobs;
}

export function trialFileName({ caseId, role, rev, trial }) {
  return caseId + '__' + role + '-' + rev.shortSha + '__trial-' + trial + '.json';
}

export async function withRunLock(dir, work) {
  const path = join(dir, '.comparison.lock');
  let file;
  try {
    file = openSync(path, 'wx');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`Run directory is locked: ${path}. Use a different --out directory or see the README to resume an interrupted run.`);
  }
  try {
    writeFileSync(file, JSON.stringify({ host: hostname(), pid: process.pid, startedAt: new Date().toISOString() }) + '\n');
    return await work();
  } finally {
    closeSync(file);
    unlinkSync(path);
  }
}

export function runnerFingerprint() {
  const hash = createHash('sha256');
  for (const file of ['fixtures.mjs', 'run.mjs', 'multi-child.mjs', 'runtime.mjs', 'records.mjs', 'scripted.mjs', 'summarize.mjs']) {
    hash.update(file + '\0').update(readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n')).update('\0');
  }
  return hash.digest('hex');
}

function runIdentity(m) {
  // Paths, worker count, timestamps and branch names can change when the
  // same run is resumed on another machine. Content and the trial plan must match.
  return {
    mode: m.mode, provider: m.provider, model: m.model, region: m.region,
    fixtureVersion: m.fixtureVersion, runnerHash: m.runnerHash ?? null,
    revisions: Object.entries(m.revisions).map(([role, r]) => [role, r.sha, r.watchedDiffHash ?? null]).sort(),
    jobs: plannedJobs(m).map(trialFileName).sort(),
  };
}

export function openManifest(dir, candidate) {
  const path = join(dir, 'manifest.json');
  if (!existsSync(path)) {
    if (readdirSync(join(dir, 'trials')).some(f => f.endsWith('.json')) || existsSync(join(dir, 'attempts'))) {
      throw new Error('Trial files have no manifest. Use a fresh --out directory.');
    }
    try {
      writeFileSync(path, JSON.stringify(candidate, null, 2) + '\n', { flag: 'wx' });
      return candidate;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  const prior = JSON.parse(readFileSync(path, 'utf8'));
  if (!isDeepStrictEqual(runIdentity(prior), runIdentity(candidate))) {
    throw new Error('Cannot resume this directory. The provider, model, region, revision, fixtures, runner or trial plan differs. Use a fresh --out directory.');
  }
  return prior;
}

function checkRecord(record, job, manifest, file) {
  const expected = {
    caseId: job.caseId, lane: job.lane, revision: job.role, trial: job.trial,
    sha: job.rev.sha, shortSha: job.rev.shortSha,
    provider: manifest.provider, model: manifest.model, region: manifest.region,
    fixtureVersion: manifest.fixtureVersion, runnerHash: manifest.runnerHash,
    watchedDiffHash: job.rev.watchedDiffHash ?? undefined,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (!isDeepStrictEqual(record?.[key], value)) throw new Error('Trial ' + file + ' disagrees with the manifest on ' + key);
  }
  if (typeof record.ok !== 'boolean') throw new Error('Missing trial outcome in ' + file);
}

export function readTrials(dir, manifest, { resume = false } = {}) {
  if (manifest.mode !== manifest.provider || !manifest.model || !manifest.fixtureVersion?.hash) {
    throw new Error('Incomplete or inconsistent comparison manifest');
  }
  const expected = new Map(plannedJobs(manifest).map(job => [trialFileName(job), job]));
  if (manifest.plannedTrials !== expected.size) throw new Error('Manifest trial count disagrees with its plan');
  const records = new Map();
  const trials = join(dir, 'trials');
  for (const file of existsSync(trials) ? readdirSync(trials).filter(f => f.endsWith('.json')).sort() : []) {
    const job = expected.get(file);
    if (!job) throw new Error('Unexpected trial outside the run plan: ' + file);
    let record;
    try {
      record = JSON.parse(readFileSync(join(trials, file), 'utf8'));
    } catch (e) {
      if (!resume || !(e instanceof SyntaxError)) throw e;
      records.set(file, null); // A matching interrupted write can be archived and retried.
      continue;
    }
    checkRecord(record, job, manifest, file);
    records.set(file, record);
  }
  return records;
}

export function archiveAttempt(dir, file) {
  const path = join(dir, 'trials', file);
  const attempts = join(dir, 'attempts');
  mkdirSync(attempts, { recursive: true });
  const dest = join(attempts, file.slice(0, -5) + '.' + randomUUID() + '.json');
  renameSync(path, dest);
}
