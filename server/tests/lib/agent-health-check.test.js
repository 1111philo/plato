/**
 * The weekly agent-health check (scripts/agent-health.js): which rates are
 * past their thresholds, and what the issue it opens says.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assess, buildIssueBody, issueTitle, LABEL_DESCRIPTION } from '../../../scripts/agent-health.js';
import { healthStatus } from '../../src/lib/agent-health-status.js';
import { trackingIssue } from '../../src/lib/agent-health.js';
import { COACH_SIGNALS } from '../../src/lib/agent-health.js';

const THRESHOLDS = JSON.parse(readFileSync(new URL('../../src/lib/agent-health-thresholds.json', import.meta.url), 'utf8'));

const report = (week, month = week) => ({
  generatedAt: '2026-12-10T12:00:00.000Z', model: 'claude-haiku-5-5', version: 'Beta-RC-258',
  signals: COACH_SIGNALS, definitions: { coach: 'Per 100 coach replies.' },
  windows: { '7d': week, '30d': month },
});
const healthy = {
  coach: { per100Turns: Object.fromEntries(Object.keys(COACH_SIGNALS).map((k) => [k, 0])), replyTime: { median: '≤ 5 s', p95: '≤ 10 s' } },
  ai: { errorsPer100Calls: 0.2, byCode: {}, byAgent: {}, callsPerTurn: 1.2 },
  lessons: { completionsPer100Starts: 60, medianExchanges: 7, pastLimitPer100Completions: 10 },
};

describe('agent-health check', () => {
  it('every coach signal the server publishes has a threshold, and every threshold says why', () => {
    assert.deepEqual(Object.keys(THRESHOLDS.coach).sort(), Object.keys(COACH_SIGNALS).sort());
    for (const group of ['coach', 'ai', 'lessons']) {
      for (const [k, t] of Object.entries(THRESHOLDS[group])) assert.ok(t.why && (t.max != null || t.min != null), `${group}.${k}`);
    }
  });

  it('a healthy week is past nothing', () => {
    assert.equal(assess(report(healthy)).filter((r) => r.past).length, 0);
  });

  it('flags a rate over its max and one under its min; a rate left out is never past', () => {
    const week = {
      ...healthy,
      coach: { ...healthy.coach, per100Turns: { ...healthy.coach.per100Turns, coach_tags_recovered: 9 } },
      lessons: { ...healthy.lessons, completionsPer100Starts: 12 },
    };
    const rows = assess(report(week));
    assert.deepEqual(rows.filter((r) => r.past).map((r) => r.key), ['coach_tags_recovered', 'completionsPer100Starts']);
    const thin = assess(report({ coach: null, ai: null, lessons: null }));
    assert.equal(thin.filter((r) => r.past).length, 0);
    assert.ok(thin.every((r) => r.week === null));
  });

  it('the issue says what it measures, warns that the metric or tests may be the fix, and holds no counts', () => {
    const week = { ...healthy, coach: { ...healthy.coach, per100Turns: { ...healthy.coach.per100Turns, coach_completion_held: 7 } } };
    const rows = assess(report(week));
    const body = buildIssueBody(report(week), rows, { url: 'https://plato.example/v1/health/agents' });
    assert.match(issueTitle(rows), /^Agent health: 1 rate past threshold \(coach_completion_held\)$/);
    assert.match(body, /## What this reports/);
    assert.match(body, /`https:\/\/plato\.example\/v1\/health\/agents`/);
    assert.match(body, /claude-haiku-5-5/);
    assert.match(body, /Beta-RC-258/);
    assert.match(body, /\*\*This may not be a problem with plato\.\*\*/);
    assert.match(body, /The metric\..*The threshold\..*The evaluations\./s);
    assert.match(body, /Fixing the metric, the threshold or the tests is a valid outcome/);
    assert.match(body, /\| The coach said the lesson was done.*\| \*\*7\*\* \|/);
    assert.doesNotMatch(body, /ready-for-(?:pilot|review)/);
  });

  it('a label from the report can’t break out of its table cell (backslash, pipe, newline)', () => {
    const r = report(healthy);
    r.signals = { ...COACH_SIGNALS, coach_completion_held: 'ends in a backslash \\| and a\nnewline' };
    const row = buildIssueBody(r, assess(r)).split('\n').find((l) => l.includes('ends in a backslash'));
    assert.ok(row.includes('ends in a backslash \\\\\\| and a newline'), row);
  });

  it('one verdict: healthy counts every measured check; a rate left out is not measured', () => {
    const st = healthStatus(report(healthy));
    assert.equal(st.state, 'healthy');
    assert.equal(st.within, st.measured);
    assert.ok(st.measured >= 10);
    assert.equal(st.issue, undefined);
    const thin = healthStatus(report({ ...healthy, lessons: null }));
    assert.equal(thin.measured, st.measured - Object.keys(THRESHOLDS.lessons).length);
  });

  it('past a limit: attention, the itemized rates, and a short prefilled issue (no every-rate table)', () => {
    const week = { ...healthy, coach: { ...healthy.coach, per100Turns: { ...healthy.coach.per100Turns, coach_completion_held: 7 } } };
    const st = healthStatus(report(week));
    assert.equal(st.state, 'attention');
    assert.equal(st.within, st.measured - 1);
    assert.deepEqual(st.past.map((p) => [p.key, p.week, p.limit]), [['coach_completion_held', 7, 3]]);
    assert.match(st.issue.title, /coach_completion_held/);
    assert.match(st.issue.body, /An admin reported this from \*\*plato\*\*’s Admin Home/);
    assert.match(st.issue.body, /This may not be a problem with plato/);
    assert.doesNotMatch(st.issue.body, /## Every rate/);
  });

  it('no activity: unknown, nothing measured', () => {
    const st = healthStatus(report({ coach: null, ai: null, lessons: null }));
    assert.deepEqual([st.state, st.measured, st.within], ['unknown', 0, 0]);
  });

  it('tracking: the open agent-health issue, none, or unknown when GitHub can’t be read; off asks nothing', async () => {
    const reply = (body, ok = true) => async () => ({ ok, json: async () => body });
    let asked = '';
    const open = await trackingIssue({ repo: 'o/r', enabled: true, fetchImpl: async (url) => { asked = url; return reply([{ pull_request: {}, number: 1 }, { number: 9, html_url: 'https://github.com/o/r/issues/9' }])(); } });
    assert.match(asked, /^https:\/\/api\.github\.com\/repos\/o\/r\/issues\?labels=agent-health&state=open/);
    assert.deepEqual(open, { repo: 'o/r', known: true, issue: { number: 9, url: 'https://github.com/o/r/issues/9' } });
    assert.deepEqual(await trackingIssue({ repo: 'o/r', enabled: true, fetchImpl: reply([]) }), { repo: 'o/r', known: true, issue: null });
    assert.deepEqual(await trackingIssue({ repo: 'o/r', enabled: true, fetchImpl: reply({}, false) }), { repo: 'o/r', known: false, issue: null });
    assert.deepEqual(await trackingIssue({ repo: 'o/r', enabled: true, fetchImpl: async () => { throw new Error('offline'); } }), { repo: 'o/r', known: false, issue: null });
    let called = false;
    await trackingIssue({ repo: null, enabled: true, fetchImpl: async () => { called = true; } });
    await trackingIssue({ repo: 'o/r', enabled: false, fetchImpl: async () => { called = true; } });
    assert.equal(called, false);
  });

  it('the label it creates fits GitHub’s 100-character description limit', () => {
    assert.ok(LABEL_DESCRIPTION.length <= 100, `${LABEL_DESCRIPTION.length} characters`);
  });
});
