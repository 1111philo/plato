import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import {
  callDeltas, completionDeltas, summarize, count, agentHealthReport, clearAgentHealthCache,
  countersEnabled, MIN_TURNS, MIN_LESSONS, COACH_SIGNALS, STATS_USER, DAY_PREFIX,
} from '../../src/lib/agent-health.js';
import db from '../../src/lib/db.js';
import health from '../../src/routes/health.js';
import ai from '../../src/routes/ai.js';
import aiProvider from '../../src/lib/ai-provider.js';
import { _resetAiLimits } from '../../src/lib/ai-limits.js';
import { signAccessToken } from '../../src/lib/jwt.js';

const DAY = 86400000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const day = (offset) => new Date(NOW - offset * DAY).toISOString().slice(0, 10);

describe('agent-health counters', () => {
  it('a coach reply is a turn, timed; other calls are only calls', () => {
    assert.deepEqual(callDeltas({ agent: 'coach', purpose: 'reply', ok: true, ms: 4200 }), { call_coach: 1, turn: 1, ms_le5: 1 });
    assert.deepEqual(callDeltas({ agent: 'coach', purpose: 'reply', ok: true, ms: 90000 }), { call_coach: 1, turn: 1, ms_gt40: 1 });
    assert.deepEqual(callDeltas({ agent: 'coach', purpose: 'opening message', ok: true, ms: 1000 }), { call_coach: 1 });
    assert.deepEqual(callDeltas({ agent: 'assessor', purpose: 'grading', ok: true, ms: 1000 }), { call_assessor: 1 });
  });

  it('a failure counts against its agent and its typed code; an unknown agent or code is bucketed', () => {
    assert.deepEqual(callDeltas({ agent: 'claim-check', ok: false, errorCode: 'throttled' }), { call_claim_check: 1, err_claim_check: 1, errcode_throttled: 1 });
    assert.deepEqual(callDeltas({ agent: 'made-up', ok: false, errorCode: 'weird' }), { call_other: 1, err_other: 1, errcode_failed: 1 });
    assert.deepEqual(callDeltas({ agent: null, ok: true }), { call_other: 1 });
    // A failed coach reply is still a turn the learner asked for, untimed.
    assert.deepEqual(callDeltas({ agent: 'coach', purpose: 'reply', ok: false, errorCode: 'timeout', ms: 30000 }), { call_coach: 1, err_coach: 1, errcode_timeout: 1, turn: 1 });
  });

  it('a completion counts its exchanges, 21 or more in one bucket', () => {
    assert.deepEqual(completionDeltas(7), { completed: 1, ex_7: 1 });
    assert.deepEqual(completionDeltas(40), { completed: 1, ex_21: 1 });
    assert.deepEqual(completionDeltas(undefined), { completed: 1 });
  });

  it('writes nothing outside Lambda or the SQLite dev backend (tests use production table names)', async () => {
    assert.equal(countersEnabled(), false);
    let wrote = false;
    await count({ turn: 1 }, { db: { incrementCounters: async () => { wrote = true; } } });
    assert.equal(wrote, false);
  });

  it('when enabled, adds clean deltas to today’s record and swallows a failed write', async () => {
    const calls = [];
    await count({ turn: 1, 'bad key!': 1, zero: 0 }, { enabled: true, now: NOW, db: { incrementCounters: async (...a) => calls.push(a) } });
    assert.deepEqual(calls, [[STATS_USER, `${DAY_PREFIX}2026-12-10`, { turn: 1 }]]);
    await count({ turn: 1 }, { enabled: true, db: { incrementCounters: async () => { throw new Error('down'); } } });
  });
});

describe('agent-health report', () => {
  it('publishes rates, never counts, and leaves out a rate with too small a base', () => {
    const quiet = summarize([{ turn: MIN_TURNS - 1, call_coach: MIN_TURNS - 1, ev_coach_tags_recovered: 5, started: 3, completed: 2 }]);
    assert.deepEqual(quiet, { coach: null, ai: null, lessons: null });

    const s = summarize([
      { turn: 300, call_coach: 330, call_assessor: 80, err_coach: 3, errcode_throttled: 3, ev_coach_tags_recovered: 6, ev_coach_completion_held: 1, ms_le5: 200, ms_le10: 90, ms_gt40: 10, started: 40, completed: 20, ex_6: 10, ex_12: 10 },
      { turn: 100, call_coach: 100, ev_coach_tags_recovered: 2, started: 10, completed: 15, ex_5: 15 },
    ]);
    assert.equal(s.coach.per100Turns.coach_tags_recovered, 2); // 8 of 400
    assert.equal(s.coach.per100Turns.coach_completion_held, 0.3); // 1 of 400, rounded
    assert.deepEqual(Object.keys(s.coach.per100Turns).sort(), Object.keys(COACH_SIGNALS).sort());
    assert.deepEqual(s.coach.replyTime, { median: '≤ 5 s', p95: '≤ 10 s' });
    assert.equal(s.ai.errorsPer100Calls, 0.6); // 3 of 510
    assert.equal(s.ai.byCode.throttled, 0.6);
    assert.deepEqual(s.ai.byAgent, { coach: 0.7 }, 'the Assessor has too few calls to show');
    assert.equal(s.ai.callsPerTurn, 1.28);
    assert.equal(s.lessons.completionsPer100Starts, 70); // 35 of 50
    assert.equal(s.lessons.medianExchanges, 6);
    assert.equal(s.lessons.pastLimitPer100Completions, 28.6); // 10 of 35 took 12
    // Calls that name no agent come from an app that doesn't count its turns either (#696).
    const stale = summarize([{ turn: 300, call_coach: 330, call_assessor: 30, call_other: 200 }]);
    assert.equal(stale.ai.callsPerTurn, 1.2, 'unnamed calls left out of calls per turn');
    assert.equal(stale.ai.errorsPer100Calls, 0, 'but still counted as calls');
    const json = JSON.stringify(s);
    assert.doesNotMatch(json, /"(turns?|calls|started|completed)":/, 'no counts');
    assert.ok(MIN_LESSONS <= 35);
  });

  it('windows are the last 7 and 30 UTC days; older records are ignored; cached', async () => {
    clearAgentHealthCache();
    const records = [
      { dataKey: `${DAY_PREFIX}${day(0)}`, counts: { turn: 250, call_coach: 250, ev_coach_tags_recovered: 25 } },
      { dataKey: `${DAY_PREFIX}${day(10)}`, counts: { turn: 250, call_coach: 250 } },
      { dataKey: `${DAY_PREFIX}${day(40)}`, counts: { turn: 9999, call_coach: 9999, ev_coach_tags_recovered: 9999 } },
    ];
    let reads = 0;
    const fake = { getCounters: async (user, prefix) => { reads++; assert.equal(user, STATS_USER); assert.equal(prefix, DAY_PREFIX); return records; } };
    const fetchImpl = async () => ({ ok: true, json: async () => [] });
    const r = await agentHealthReport({ db: fake, now: NOW, version: 'Beta-RC-1', fetchImpl });
    assert.equal(r.windows['7d'].coach.per100Turns.coach_tags_recovered, 10);
    // The one verdict the Admin Home card shows: tag repair (10) is past its limit (5).
    assert.equal(r.status.state, 'attention');
    assert.ok(r.status.past.some((p) => p.key === 'coach_tags_recovered'));
    assert.ok(r.status.issue.title && r.status.tracking);
    assert.equal(r.windows['30d'].coach.per100Turns.coach_tags_recovered, 5);
    assert.equal(r.version, 'Beta-RC-1');
    assert.ok(r.model && r.definitions.coach && r.signals.coach_tags_recovered);
    await agentHealthReport({ db: fake, now: NOW + 1000 });
    assert.equal(reads, 1, 'served from the cache');
    clearAgentHealthCache();
  });
});

describe('GET /v1/health/agents', () => {
  let saved;
  beforeEach(() => { saved = db.getCounters; clearAgentHealthCache(); });
  afterEach(() => { db.getCounters = saved; clearAgentHealthCache(); });

  it('is public and cacheable', async () => {
    db.getCounters = async () => [];
    const app = new Hono();
    app.route('/', health);
    const res = await app.request('/v1/health/agents');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /public, max-age=3600/);
    const body = await res.json();
    assert.deepEqual(body.windows['7d'], { coach: null, ai: null, lessons: null });
  });

  it('a failed read is a 503, not a crash', async () => {
    db.getCounters = async () => { throw new Error('down'); };
    const app = new Hono();
    app.route('/', health);
    const res = await app.request('/v1/health/agents');
    assert.equal(res.status, 503);
  });
});

describe('the AI proxy counts calls and events', () => {
  let saved;
  const writes = [];
  beforeEach(() => {
    saved = { inc: db.incrementCounters, user: db.getUserById, fn: process.env.AWS_LAMBDA_FUNCTION_NAME };
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'test';
    writes.length = 0;
    db.incrementCounters = async (u, k, d) => { writes.push(d); };
    db.getUserById = async () => ({ userId: 'usr_test', role: 'user' });
    _resetAiLimits();
  });
  afterEach(() => {
    db.incrementCounters = saved.inc;
    db.getUserById = saved.user;
    if (saved.fn === undefined) delete process.env.AWS_LAMBDA_FUNCTION_NAME; else process.env.AWS_LAMBDA_FUNCTION_NAME = saved.fn;
  });

  const post = async (path, body, headers = {}) => {
    const app = new Hono();
    app.route('/', ai);
    const token = await signAccessToken('usr_test', 'user');
    return app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) });
  };

  it('a coach reply is counted as a call and a turn', async () => {
    aiProvider.invoke = async () => ({ content: [{ type: 'text', text: 'Hi' }], usage: {} });
    const res = await post('/v1/ai/messages', { model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'Hi' }] }, { 'X-Plato-Agent': 'coach', 'X-Plato-Purpose': 'reply' });
    assert.equal(res.status, 200);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].call_coach, 1);
    assert.equal(writes[0].turn, 1);
  });

  it('a failed call is counted against its agent', async () => {
    aiProvider.invoke = async () => { throw Object.assign(new Error('busy'), { name: 'ThrottlingException' }); };
    const res = await post('/v1/ai/messages', { model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'Hi' }] }, { 'X-Plato-Agent': 'assessor' });
    assert.equal(res.status, 429);
    assert.deepEqual(writes, [{ call_assessor: 1, err_assessor: 1, errcode_throttled: 1 }]);
  });

  it('a client event is counted', async () => {
    const res = await post('/v1/ai/events', { code: 'coach_tags_recovered' });
    assert.equal(res.status, 200);
    assert.deepEqual(writes, [{ ev_coach_tags_recovered: 1 }]);
  });
});
