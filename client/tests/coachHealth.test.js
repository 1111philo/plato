// The Admin Home coach-health card's "Report to engineers" link.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { reportUrl } from '../src/lib/coachHealth.js';

const status = (body) => ({
  state: 'attention', measured: 15, within: 14,
  past: [{ key: 'coach_completion_held', week: 7, limit: 3, kind: 'max', label: 'held' }],
  issue: { title: 'Agent health: 1 rate past threshold (coach_completion_held)', body },
  tracking: { repo: 'o/r', known: true, issue: null },
});

describe('coach health report link', () => {
  it('opens a prefilled agent-health issue on the repo, saying which install reported it', () => {
    const url = new URL(reportUrl(status('the rates'), 'https://plato.example'));
    assert.equal(url.origin + url.pathname, 'https://github.com/o/r/issues/new');
    assert.equal(url.searchParams.get('labels'), 'agent-health');
    assert.match(url.searchParams.get('title'), /coach_completion_held/);
    assert.match(url.searchParams.get('body'), /^the rates[\s\S]*Reported from https:\/\/plato\.example \(public report: https:\/\/plato\.example\/v1\/health\/agents\)/);
  });

  it('a body too long for a link falls back to the past rates alone', () => {
    const url = reportUrl(status('x'.repeat(9000)), 'https://plato.example');
    assert.ok(url.length < 7500);
    assert.match(new URL(url).searchParams.get('body'), /`coach_completion_held` 7 \(limit ≤ 3\)/);
  });

  it('no repo or nothing to report: no link', () => {
    assert.equal(reportUrl({ ...status('b'), tracking: { repo: null } }, 'x'), null);
    assert.equal(reportUrl({ state: 'healthy', past: [], tracking: { repo: 'o/r' } }, 'x'), null);
  });
});
