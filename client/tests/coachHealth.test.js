// The Admin Home coach-health card's "Report to engineers" link.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reportUrl } from '../src/lib/coachHealth.js';

const status = (body) => ({
  state: 'attention', measured: 15, within: 14,
  past: [{ key: 'coach_completion_held', week: 7, limit: 3, kind: 'max', label: 'held' }],
  issue: { title: 'Agent health: 1 rate past threshold (coach_completion_held)', body },
  tracking: { repo: 'o/r', known: true, issue: null },
});

describe('coach health report link', () => {
  it('opens the Coach health report form on the repo, prefilled with the rates and which install reported it (#696)', () => {
    const url = new URL(reportUrl(status('the rates'), 'https://plato.example'));
    assert.equal(url.origin + url.pathname, 'https://github.com/o/r/issues/new');
    assert.equal(url.searchParams.get('template'), 'coach_health.yml');
    assert.equal(url.searchParams.get('labels'), 'agent-health');
    assert.match(url.searchParams.get('title'), /coach_completion_held/);
    assert.equal(url.searchParams.get('report'), 'the rates');
    assert.equal(url.searchParams.get('install'), 'https://plato.example');
    assert.equal(url.searchParams.get('body'), null);
  });

  it('the form it opens exists, and its prefilled fields are the form’s ids', () => {
    const form = readFileSync(new URL('../../.github/ISSUE_TEMPLATE/coach_health.yml', import.meta.url), 'utf8');
    for (const id of ['report', 'install']) assert.match(form, new RegExp(`\\n\\s+id: ${id}\\n`));
  });

  it('a body too long for a link falls back to the past rates alone', () => {
    const url = reportUrl(status('x'.repeat(9000)), 'https://plato.example');
    assert.ok(url.length < 7500);
    assert.match(new URL(url).searchParams.get('report'), /`coach_completion_held` 7 \(limit ≤ 3\)/);
  });

  it('no repo or nothing to report: no link', () => {
    assert.equal(reportUrl({ ...status('b'), tracking: { repo: null } }, 'x'), null);
    assert.equal(reportUrl({ state: 'healthy', past: [], tracking: { repo: 'o/r' } }, 'x'), null);
  });
});
