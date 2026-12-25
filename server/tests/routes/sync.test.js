import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import sync from '../../src/routes/sync.js';
import db from '../../src/lib/db.js';
import { signAccessToken } from '../../src/lib/jwt.js';
import { logger } from '../../src/lib/logger.js';

async function authedReq(app, method, path, body) {
  const token = await signAccessToken('usr_test', 'user');
  return app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
    body: body ? JSON.stringify(body) : undefined,
  });
}

// GET /v1/sync skips screenshots at the database (getSyncDataExcept). Back it
// with each test's getAllSyncData fixture, and record what was excluded.
let excludedPrefixes = [];
beforeEach(() => {
  excludedPrefixes = [];
  db.getSyncDataExcept = async (userId, prefixes) => {
    excludedPrefixes.push(...[].concat(prefixes));
    return (await db.getAllSyncData(userId)).filter((i) => ![].concat(prefixes).some((p) => i.dataKey?.startsWith(p)));
  };
});

describe('GET /v1/sync', () => {
  beforeEach(() => {
    db.getUserById = async () => ({ userId: 'usr_test', role: 'user' });
  });

  it('returns all sync data', async () => {
    db.getAllSyncData = async () => [
      { dataKey: 'profile', data: { name: 'Test' }, version: 1, updatedAt: '2024-01-01T00:00:00Z' },
    ];
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'GET', '/v1/sync');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.length, 1);
    assert.equal(data[0].dataKey, 'profile');
  });

  it('filters out plugin userMeta:* records (admin-only by convention)', async () => {
    db.getAllSyncData = async () => [
      { dataKey: 'profile', data: { name: 'T' }, version: 1, updatedAt: '2024-01-01T00:00:00Z' },
      { dataKey: 'userMeta:teacher-comments', data: { text: 'private' }, version: 1, updatedAt: '2024-01-01T00:00:00Z' },
      { dataKey: 'userMeta:other-plugin', data: { stuff: 'also private' }, version: 1, updatedAt: '2024-01-01T00:00:00Z' },
      { dataKey: 'preferences', data: { theme: 'dark' }, version: 1, updatedAt: '2024-01-01T00:00:00Z' },
    ];
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'GET', '/v1/sync');
    const data = await res.json();
    const keys = data.map((d) => d.dataKey).sort();
    assert.deepEqual(keys, ['preferences', 'profile'], 'userMeta:* must be hidden from learners');
  });

  it('filters out screenshot:* records (fetched on demand, not in the bulk payload)', async () => {
    db.getAllSyncData = async () => [
      { dataKey: 'messages:wp-1', data: [], version: 1, updatedAt: '2024-01-01T00:00:00Z' },
      { dataKey: 'screenshot:lesson-wp-1-0', data: 'data:image/jpeg;base64,abc', version: 1, updatedAt: '2024-01-01T00:00:00Z' },
      { dataKey: 'screenshot:lesson-wp-2-0', data: 'data:image/jpeg;base64,def', version: 1, updatedAt: '2024-01-01T00:00:00Z' },
    ];
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'GET', '/v1/sync');
    const data = await res.json();
    const keys = data.map((d) => d.dataKey);
    assert.deepEqual(keys, ['messages:wp-1'], 'screenshot:* must stay out of the bulk sync payload');
  });

  it('asks the database to skip screenshots instead of reading and dropping them', async () => {
    db.getAllSyncData = async () => [{ dataKey: 'profile', data: {}, version: 1 }];
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'GET', '/v1/sync');
    assert.equal(res.status, 200);
    assert.deepEqual(excludedPrefixes, ['screenshot:', 'trace:']);
  });
});

describe('PUT /v1/sync/:dataKey', () => {
  beforeEach(() => {
    db.getUserById = async () => ({ userId: 'usr_test', role: 'user' });
  });

  it('upserts data', async () => {
    db.putSyncData = async () => ({ version: 2, updatedAt: '2024-01-01T00:00:00Z' });
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/profile', { data: { name: 'Test' }, version: 1 });
    assert.equal(res.status, 200);
    const result = await res.json();
    assert.equal(result.version, 2);
  });

  it('returns 409 on version conflict', async () => {
    const err = new Error('conflict');
    err.name = 'ConditionalCheckFailedException';
    db.putSyncData = async () => { throw err; };
    db.getSyncData = async () => ({ version: 5 });
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/profile', { data: { name: 'Test' }, version: 1 });
    assert.equal(res.status, 409);
    const result = await res.json();
    assert.equal(result.serverVersion, 5);
  });

  it('rejects invalid dataKey', async () => {
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/invalid-key', { data: {} });
    assert.equal(res.status, 400);
  });

  it('accepts screenshot:<key> records (pasted images persist one-per-record)', async () => {
    db.putSyncData = async () => ({ version: 1, updatedAt: '2024-01-01T00:00:00Z' });
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/screenshot:lesson-wp-1700000000000-0', {
      data: 'data:image/jpeg;base64,abc', version: 0,
    });
    assert.equal(res.status, 200);
  });

  it('accepts progress:lessonId keys', async () => {
    db.putSyncData = async () => ({ version: 1, updatedAt: '2024-01-01T00:00:00Z' });
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/progress:basics-wordpress', { data: {}, version: 0 });
    assert.equal(res.status, 200);
  });

  it('accepts courseProgress:<courseId> keys (cross-lesson progress note)', async () => {
    db.putSyncData = async () => ({ version: 1, updatedAt: '2024-01-01T00:00:00Z' });
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/courseProgress:course-abc', {
      data: { courseId: 'course-abc', summary: 'Learner has built a clear intro.', completedLessonIds: ['l1'] },
      version: 0,
    });
    assert.equal(res.status, 200);
  });

  it('rejects a bare courseProgress key with no course id', async () => {
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/courseProgress:', { data: {} });
    assert.equal(res.status, 400);
  });
});

describe('PUT /v1/sync/batch', () => {
  beforeEach(() => {
    db.getUserById = async () => ({ userId: 'usr_test', role: 'user' });
  });

  it('processes batch items', async () => {
    db.putSyncData = async () => ({ version: 2, updatedAt: '2024-01-01T00:00:00Z' });
    db.updateUser = async () => {};
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/batch', {
      items: [
        { dataKey: 'profile', data: { x: 1 }, version: 1 },
        { dataKey: 'preferences', data: { name: 'A' }, version: 0 },
      ],
    });
    assert.equal(res.status, 200);
    const result = await res.json();
    assert.equal(result.results.length, 2);
    assert.equal(result.results[0].status, 'ok');
  });
});

// #402: names live on the account (PATCH /v1/me). A preferences record that
// still carries an old `name` must not write it back over a corrected one.
describe('preferences.name no longer touches the user record (#402)', () => {
  it('saves preferences without updating the user', async () => {
    const updates = [];
    db.putSyncData = async () => ({ version: 2, updatedAt: '2024-01-01T00:00:00Z' });
    db.getUserById = async () => ({ userId: 'usr_test', role: 'learner', name: 'Ada King', firstName: 'Ada', lastName: 'King' });
    db.updateUser = async (id, u) => { updates.push(u); };
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/preferences', { data: { name: 'Ada Lovelace' }, version: 1 });
    assert.equal(res.status, 200);
    assert.deepEqual(updates, []);
  });
});

describe('item size guard (#451 review M1)', () => {
  it('refuses an oversized conversation record with 413 instead of a DynamoDB 500', async () => {
    let wrote = false;
    db.getUserById = async (id) => ({ userId: id, role: 'learner' });
    db.getSyncData = async () => null;
    db.putSyncData = async () => { wrote = true; return { version: 1 }; };
    const app = new Hono();
    app.route('/', sync);
    const big = [{ role: 'user', content: 'x'.repeat(390 * 1024) }];
    const res = await authedReq(app, 'PUT', '/v1/sync/messages:les-1', { data: big, version: 0 });
    assert.equal(res.status, 413);
    assert.equal((await res.json()).code, 'sync_item_too_large');
    assert.equal(wrote, false);
  });

  it('counts UTF-8 bytes, so a non-Latin record under the limit in characters is still refused', async () => {
    let wrote = false;
    db.getUserById = async (id) => ({ userId: id, role: 'learner' });
    db.getSyncData = async () => null;
    db.putSyncData = async () => { wrote = true; return { version: 1 }; };
    const app = new Hono();
    app.route('/', sync);
    const big = [{ role: 'user', content: '学'.repeat(180 * 1024) }]; // 180 K characters, 540 KB
    const res = await authedReq(app, 'PUT', '/v1/sync/messages:les-1', { data: big, version: 0 });
    assert.equal(res.status, 413);
    assert.equal(wrote, false);
  });
});

describe('DELETE /v1/sync', () => {
  beforeEach(() => {
    db.getUserById = async () => ({ userId: 'usr_test', role: 'user' });
  });

  it('deletes all sync data', async () => {
    const deleted = [];
    db.getAllSyncData = async () => [
      { dataKey: 'profile' },
      { dataKey: 'work' },
      { dataKey: 'preferences' },
      { dataKey: 'notify:state' }, // email opt-outs survive a reset (#400)
    ];
    db.deleteSyncData = async (_uid, key) => { deleted.push(key); };
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'DELETE', '/v1/sync');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.deleted, 3);
    assert.deepEqual(deleted, ['profile', 'work', 'preferences']);
  });

  it('returns 0 when no sync data exists', async () => {
    db.getAllSyncData = async () => [];
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'DELETE', '/v1/sync');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.deleted, 0);
  });

  it('preserves plugin-owned userMeta:* records (admin-maintained, not learner-deletable)', async () => {
    const deleted = [];
    db.getAllSyncData = async () => [
      { dataKey: 'profile' },
      { dataKey: 'userMeta:teacher-comments' },
      { dataKey: 'work' },
      { dataKey: 'userMeta:other-plugin' },
    ];
    db.deleteSyncData = async (_uid, key) => { deleted.push(key); };
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'DELETE', '/v1/sync');
    assert.equal(res.status, 200);
    const data = await res.json();
    // Only the learner's own keys deleted; admin-maintained userMeta:* survives.
    assert.deepEqual(deleted.sort(), ['profile', 'work']);
    assert.equal(data.deleted, 2, 'response count reflects what actually got deleted');
  });
});

describe('DELETE /v1/sync/:dataKey', () => {
  beforeEach(() => {
    db.getUserById = async () => ({ userId: 'usr_test', role: 'user' });
  });

  it('deletes sync data', async () => {
    let deleted = false;
    db.deleteSyncData = async () => { deleted = true; };
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'DELETE', '/v1/sync/profile');
    assert.equal(res.status, 200);
    assert.ok(deleted);
  });
});

// "View as User" admin feature: ?asUserId=<id> on GET routes scopes the
// read to another user. Writes are always rejected when the param is
// present — the admin's own JWT is the only thing allowed to mutate.
describe('?asUserId= (admin View as User)', () => {
  async function adminReq(app, method, path, body) {
    const token = await signAccessToken('usr_admin', 'admin');
    return app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      body: body ? JSON.stringify(body) : undefined,
    });
  }
  async function userReq(app, method, path, body) {
    const token = await signAccessToken('usr_test', 'user');
    return app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  it('GET /v1/sync as admin with ?asUserId= reads target user data', async () => {
    db.getUserById = async (id) => ({ userId: id, role: id === 'usr_admin' ? 'admin' : 'user' });
    let queriedUserId = null;
    db.getAllSyncData = async (uid) => {
      queriedUserId = uid;
      return [{ dataKey: 'profile', data: { name: 'Target' }, version: 1, updatedAt: '2024-01-01T00:00:00Z' }];
    };
    const app = new Hono();
    app.route('/', sync);
    const res = await adminReq(app, 'GET', '/v1/sync?asUserId=usr_target');
    assert.equal(res.status, 200);
    assert.equal(queriedUserId, 'usr_target', 'DB read scoped to impersonated user');
  });

  it('GET /v1/sync/:dataKey as admin with ?asUserId= reads target item', async () => {
    db.getUserById = async (id) => ({ userId: id, role: 'admin' });
    let queriedUserId = null;
    db.getSyncData = async (uid, key) => {
      queriedUserId = uid;
      return { dataKey: key, data: { name: 'X' }, version: 1, updatedAt: '2024-01-01T00:00:00Z' };
    };
    const app = new Hono();
    app.route('/', sync);
    const res = await adminReq(app, 'GET', '/v1/sync/profile?asUserId=usr_target');
    assert.equal(res.status, 200);
    assert.equal(queriedUserId, 'usr_target');
  });

  it('refuses _system and ids that are not real users, for admins and testers alike', async () => {
    let reads = 0;
    db.getAllSyncData = async () => { reads++; return [{ dataKey: 'plugins:activation', data: { slack: { settings: { botToken: 'xoxb-secret' } } } }]; };
    db.getSyncData = async () => { reads++; return null; };
    const app = new Hono();
    app.route('/', sync);
    for (const role of ['admin', 'tester']) {
      db.getUserById = async (id) => (id === 'usr_real' || id === 'usr_admin' ? { userId: id, role } : null);
      const token = await signAccessToken('usr_admin', role);
      for (const target of ['_system', 'usr_nobody', 'whatever']) {
        const res = await app.request(`/v1/sync?asUserId=${target}`, { headers: { Authorization: `Bearer ${token}` } });
        assert.equal(res.status, 404, `${role} → ${target}`);
        const one = await app.request(`/v1/sync/settings?asUserId=${target}`, { headers: { Authorization: `Bearer ${token}` } });
        assert.equal(one.status, 404);
      }
    }
    assert.equal(reads, 0, 'nothing read');
  });

  it('GET /v1/sync hides server-only notify:* bookkeeping', async () => {
    db.getUserById = async (id) => ({ userId: id, role: 'learner' });
    db.getAllSyncData = async () => [{ dataKey: 'profile', data: {} }, { dataKey: 'notify:state', data: { optOut: {} } }];
    const app = new Hono();
    app.route('/', sync);
    const res = await userReq(app, 'GET', '/v1/sync');
    assert.deepEqual((await res.json()).map((i) => i.dataKey), ['profile']);
  });

  it('GET /v1/sync as non-admin with ?asUserId= returns 403', async () => {
    db.getUserById = async () => ({ userId: 'usr_test', role: 'user' });
    const app = new Hono();
    app.route('/', sync);
    const res = await userReq(app, 'GET', '/v1/sync?asUserId=usr_target');
    assert.equal(res.status, 403);
  });

  it('PUT /v1/sync/:dataKey as admin with ?asUserId= returns 403', async () => {
    db.getUserById = async () => ({ userId: 'usr_admin', role: 'admin' });
    const app = new Hono();
    app.route('/', sync);
    const res = await adminReq(app, 'PUT', '/v1/sync/profile?asUserId=usr_target', { data: { name: 'X' } });
    assert.equal(res.status, 403);
  });

  it('PUT /v1/sync/batch as admin with ?asUserId= returns 403', async () => {
    db.getUserById = async () => ({ userId: 'usr_admin', role: 'admin' });
    const app = new Hono();
    app.route('/', sync);
    const res = await adminReq(app, 'PUT', '/v1/sync/batch?asUserId=usr_target', {
      items: [{ dataKey: 'profile', data: {}, version: 0 }],
    });
    assert.equal(res.status, 403);
  });

  it('DELETE /v1/sync as admin with ?asUserId= returns 403', async () => {
    db.getUserById = async () => ({ userId: 'usr_admin', role: 'admin' });
    const app = new Hono();
    app.route('/', sync);
    const res = await adminReq(app, 'DELETE', '/v1/sync?asUserId=usr_target');
    assert.equal(res.status, 403);
  });

  it('DELETE /v1/sync/:dataKey as admin with ?asUserId= returns 403', async () => {
    db.getUserById = async () => ({ userId: 'usr_admin', role: 'admin' });
    const app = new Hono();
    app.route('/', sync);
    const res = await adminReq(app, 'DELETE', '/v1/sync/profile?asUserId=usr_target');
    assert.equal(res.status, 403);
  });
});

// A started lesson's conversation: startLesson saves the coach's opener
// before the learner can type (S5 completion check reads this).
const OPENED = [{ role: 'assistant', content: 'Welcome!', msgType: 'guide', phase: 'learning', timestamp: 1 }];

describe('PUT /v1/sync activity counter hooks (#136)', () => {
  let incCalls;
  let setCalls;
  beforeEach(() => {
    incCalls = [];
    setCalls = [];
    db.getUserById = async () => ({ userId: 'usr_test', role: 'user' });
    db.putSyncData = async () => ({ version: 1, updatedAt: new Date().toISOString() });
    db.incrementUserCounter = async (userId, field, delta) => { incCalls.push({ userId, field, delta }); };
    db.setUserActivityField = async (userId, field, value) => { setCalls.push({ userId, field, value }); };
  });

  it('first transition to status=completed on a PUBLIC lesson increments lessonsCompleted', async () => {
    db.getSyncData = async (uid, key) => {
      if (uid === '_system' && key === 'lesson:l1') return { data: { status: 'public', markdown: '#' } };
      if (key.startsWith('messages:')) return { data: OPENED }; // S5 completion check
      return { data: { status: 'in_progress' }, version: 1 }; // lessonKB pre-read
    };
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/lessonKB:l1', { data: { status: 'completed' }, version: 1 });
    assert.equal(res.status, 200);
    assert.equal(incCalls.length, 1);
    assert.deepEqual(incCalls[0], { userId: 'usr_test', field: 'lessonsCompleted', delta: 1 });
  });

  it('completing a private/draft/custom lesson does NOT increment lessonsCompleted', async () => {
    // Private lesson: present in _system but not public.
    db.getSyncData = async (uid, key) => {
      if (uid === '_system' && key === 'lesson:l1') return { data: { status: 'private', markdown: '#' } };
      if (key.startsWith('messages:')) return { data: OPENED };
      return { data: { status: 'in_progress' }, version: 1 };
    };
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/lessonKB:l1', { data: { status: 'completed' }, version: 1 });
    assert.equal(res.status, 200);
    assert.equal(incCalls.length, 0, 'private lesson completion is not counted');

    // Custom lesson: no _system:lesson record at all.
    db.getSyncData = async (uid, key) => {
      if (uid === '_system') return null;
      if (key.startsWith('messages:')) return { data: OPENED };
      return { data: { status: 'in_progress' }, version: 1 };
    };
    const res2 = await authedReq(app, 'PUT', '/v1/sync/lessonKB:custom-abc', { data: { status: 'completed' }, version: 1 });
    assert.equal(res2.status, 200);
    assert.equal(incCalls.length, 0, 'custom lesson completion is not counted');
  });

  it('repeat write with same status=completed does NOT double-count', async () => {
    db.getSyncData = async () => ({ data: { status: 'completed' }, version: 2 });
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/lessonKB:l1', { data: { status: 'completed', extraFeedback: true }, version: 2 });
    assert.equal(res.status, 200);
    assert.equal(incCalls.length, 0, 'no counter bump when status was already completed');
  });

  it('messages:* writes do NOT touch lastActiveAt (write-amplification anti-goal)', async () => {
    db.getSyncData = async () => null;
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/messages:l1', { data: [{ role: 'user', content: 'hi' }], version: 0 });
    assert.equal(res.status, 200);
    assert.equal(setCalls.length, 0, 'lastActiveAt belongs on the auth route, not the message hot path');
  });

  it('non-lessonKB writes do not touch counters', async () => {
    db.getSyncData = async () => null;
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/preferences', { data: { theme: 'dark' }, version: 0 });
    assert.equal(res.status, 200);
    assert.equal(incCalls.length, 0);
    assert.equal(setCalls.length, 0);
  });

  it('counter write failures do not break the sync write', async () => {
    db.getSyncData = async (uid, key) => {
      if (uid === '_system' && key === 'lesson:l1') return { data: { status: 'public', markdown: '#' } };
      if (key.startsWith('messages:')) return { data: OPENED };
      return { data: { status: 'in_progress' }, version: 1 };
    };
    db.incrementUserCounter = async () => { throw new Error('db hiccup'); };
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/lessonKB:l1', { data: { status: 'completed' }, version: 1 });
    assert.equal(res.status, 200, 'sync write succeeds even if counter update throws');
  });

  it('pre-read failure does not break the lesson-state write', async () => {
    // Simulates DynamoDB throttling on the getSyncData call that detects the
    // status transition. The primary write must still succeed; the counter
    // just won't bump (lazy backfill heals it later).
    db.getSyncData = async () => { throw new Error('throttled'); };
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'PUT', '/v1/sync/lessonKB:l1', { data: { status: 'completed' }, version: 0 });
    assert.equal(res.status, 200, 'lesson write must not fail because the pre-read failed');
  });
});

// S5: a lesson completes only through a conversation with the coach. The
// store below is a tiny in-memory sync-data table so each test can replay the
// real client's write order (lessonEngine.js startLesson + sendMessage).
describe('PUT /v1/sync completion needs a conversation (S5)', () => {
  let store;
  let app;
  const opener = { role: 'assistant', content: 'Welcome! What will you build?', msgType: 'guide', phase: 'learning', timestamp: 1 };
  const turn = (n) => [
    { role: 'user', content: `turn ${n}`, msgType: 'user', phase: 'learning', metadata: null, timestamp: 2 * n },
    { role: 'assistant', content: `feedback ${n}`, msgType: 'guide', phase: 'learning', timestamp: 2 * n + 1 },
  ];
  const put = (dataKey, data) => authedReq(app, 'PUT', `/v1/sync/${encodeURIComponent(dataKey)}`, { data, version: store.get(dataKey)?.version || 0 });
  const refusals = () => logger.recent().filter((e) => e.code === 'completion_without_conversation');

  beforeEach(() => {
    logger._reset();
    store = new Map();
    db.getUserById = async () => ({ userId: 'usr_test', role: 'user' });
    db.getSyncData = async (uid, key) => (uid === 'usr_test' ? store.get(key) || null : null);
    db.putSyncData = async (uid, key, data) => {
      const version = (store.get(key)?.version || 0) + 1;
      store.set(key, { dataKey: key, data, version });
      return { version, updatedAt: new Date().toISOString() };
    };
    db.incrementUserCounter = async () => {};
    app = new Hono();
    app.route('/', sync);
  });

  // startLesson: the KB, then the coach's opener.
  async function startLesson(lessonId) {
    assert.equal((await put(`lessonKB:${lessonId}`, { lessonId, progress: 0, startedAt: 1 })).status, 200);
    assert.equal((await put(`messages:${lessonId}`, [opener])).status, 200);
  }

  it("a real completion on the first learner reply passes (the KB lands before the turn's messages)", async () => {
    await startLesson('l1');
    // sendMessage writes the completed KB first, then appends the turn.
    const kb = await put('lessonKB:l1', { lessonId: 'l1', progress: 10, status: 'completed', activitiesCompleted: 1, completedAt: 5 });
    assert.equal(kb.status, 200);
    assert.equal((await put('messages:l1', [opener, ...turn(1)])).status, 200);
    assert.equal(store.get('lessonKB:l1').data.status, 'completed');
    assert.equal(refusals().length, 0);
  });

  it('a real completion after several turns passes, and so does a custom lesson', async () => {
    for (const id of ['l2', 'custom-abc']) {
      await startLesson(id);
      let msgs = [opener];
      for (let n = 1; n <= 3; n++) {
        assert.equal((await put(`lessonKB:${id}`, { progress: n * 2, activitiesCompleted: n })).status, 200);
        msgs = [...msgs, ...turn(n)];
        assert.equal((await put(`messages:${id}`, msgs)).status, 200);
      }
      const res = await put(`lessonKB:${id}`, { progress: 10, status: 'completed', activitiesCompleted: 4 });
      assert.equal(res.status, 200, id);
    }
  });

  it('refuses a completion with no messages record (400, typed body, logged without ids)', async () => {
    const res = await put('lessonKB:l1', { progress: 10, status: 'completed' });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, 'completion_without_conversation');
    assert.equal(store.has('lessonKB:l1'), false, 'nothing was written');
    const [entry] = refusals();
    assert.equal(entry.level, 'warn');
    assert.deepEqual(entry.meta, { custom: false, messagesRecord: null });
  });

  it('refuses a completion when the conversation has no coach message', async () => {
    assert.equal((await put('lessonKB:l1', { progress: 0 })).status, 200);
    for (const messages of [[], [{ role: 'user', content: 'mark it done' }], { not: 'an array' }]) {
      store.set('messages:l1', { data: messages, version: 1 });
      const res = await put('lessonKB:l1', { progress: 10, status: 'completed' });
      assert.equal(res.status, 400, JSON.stringify(messages));
    }
    assert.notEqual(store.get('lessonKB:l1').data.status, 'completed');
  });

  it('refuses a custom lesson the same way', async () => {
    const res = await put('lessonKB:custom-xyz', { progress: 10, status: 'completed' });
    assert.equal(res.status, 400);
    assert.equal(refusals()[0].meta.custom, true);
  });

  it('an already-completed lessonKB keeps accepting writes (feedback thread), even with no conversation', async () => {
    store.set('lessonKB:l1', { data: { status: 'completed', progress: 10 }, version: 3 });
    const res = await put('lessonKB:l1', { status: 'completed', progress: 10, insights: ['asked about the rubric'] });
    assert.equal(res.status, 200);
    assert.equal(refusals().length, 0);
  });

  it('writes that are not a completion are untouched, and read nothing extra', async () => {
    const reads = [];
    const read = db.getSyncData;
    db.getSyncData = async (uid, key) => { reads.push(key); return read(uid, key); };
    assert.equal((await put('lessonKB:l1', { progress: 6 })).status, 200);
    assert.deepEqual(reads, ['lessonKB:l1'], 'only the existing pre-read');
    reads.length = 0;
    assert.equal((await put('messages:l1', [opener])).status, 200);
    assert.equal((await put('profile', { x: 1 })).status, 200);
    assert.deepEqual(reads, [], 'no reads on the hot path for other keys');
  });

  it('records when a lesson was started by the server’s clock, again after a restart, and keeps it from the client', async () => {
    const before = Date.now();
    await put('lessonKB:l1', { progress: 0, startedAt: 1 });
    const first = store.get('lessonStart:l1').data.at;
    assert.ok(first >= before);
    await put('lessonKB:l1', { progress: 2 });
    assert.equal(store.get('lessonStart:l1').data.at, first, 'a later write doesn’t move it');
    store.delete('lessonKB:l1');
    store.set('lessonStart:l1', { data: { at: 1 }, version: 4 });
    await put('lessonKB:l1', { progress: 0 });
    assert.ok(store.get('lessonStart:l1').data.at >= before);
    assert.equal((await put('lessonStart:l1', { at: 1 })).status, 400);
  });

  it('fails open when the conversation read fails', async () => {
    db.getSyncData = async (uid, key) => { if (key.startsWith('messages:')) throw new Error('throttled'); return null; };
    const res = await put('lessonKB:l1', { progress: 10, status: 'completed' });
    assert.equal(res.status, 200);
    assert.equal(logger.recent().filter((e) => e.code === 'completion_check_failed').length, 1);
  });

  it('the batch path enforces it per item', async () => {
    await startLesson('ok');
    const res = await authedReq(app, 'PUT', '/v1/sync/batch', {
      items: [
        { dataKey: 'lessonKB:ok', data: { progress: 10, status: 'completed' }, version: 1 },
        { dataKey: 'lessonKB:nope', data: { progress: 10, status: 'completed' }, version: 0 },
        { dataKey: 'profile', data: { x: 1 }, version: 0 },
      ],
    });
    assert.equal(res.status, 200);
    const { results } = await res.json();
    assert.equal(results[0].status, 'ok');
    assert.equal(results[1].status, 'error');
    assert.equal(results[1].code, 'completion_without_conversation');
    assert.equal(results[2].status, 'ok');
    assert.equal(store.has('lessonKB:nope'), false);
  });
});

describe('POST /v1/sync/lesson-started', () => {
  beforeEach(() => {
    db.getUserById = async () => ({ userId: 'usr_test', role: 'user' });
  });

  it('returns empty enrichments when no plugins are enabled', async () => {
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'POST', '/v1/sync/lesson-started', {
      lessonId: 'test-lesson',
      lesson: { name: 'Test', markdown: '# Test', exemplar: 'Learn WordPress', learningObjectives: ['Understand hooks'] },
      lessonKB: { status: 'active' },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.enrichments), 'enrichments must be an array');
    assert.ok(Array.isArray(data.startupSteps), 'startupSteps must be an array');
  });

  it('requires lessonId, lesson, and lessonKB', async () => {
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'POST', '/v1/sync/lesson-started', {});
    assert.equal(res.status, 400);
    const data = await res.json();
    assert.ok(data.error, 'must return error when required fields missing');
  });

  it('rejects writes when viewing as another user', async () => {
    db.getUserById = async () => ({ userId: 'usr_admin', role: 'admin' });
    const app = new Hono();
    app.route('/', sync);
    const token = await signAccessToken('usr_admin', 'admin');
    const res = await app.request('/v1/sync/lesson-started?asUserId=usr_other', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      body: JSON.stringify({
        lessonId: 'test',
        lesson: { name: 'T', markdown: '# T', exemplar: 'E', learningObjectives: [] },
        lessonKB: {},
      }),
    });
    assert.equal(res.status, 403, 'must reject write when asUserId is present');
  });

  it('accepts optional coachDirective field', async () => {
    const app = new Hono();
    app.route('/', sync);
    const res = await authedReq(app, 'POST', '/v1/sync/lesson-started', {
      lessonId: 'test-lesson',
      lesson: {
        name: 'Test',
        markdown: '# Test',
        exemplar: 'Learn WordPress',
        learningObjectives: ['Understand hooks'],
        coachDirective: 'Point learners to the Block Editor Handbook',
      },
      lessonKB: { status: 'active' },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.enrichments), 'enrichments must be an array');
  });
});

// Trace mode records (docs/ARCHITECTURE.md "Trace mode"): their own keys,
// out of the bulk load, listed one scope at a time.
describe('trace:* records', () => {
  const app = () => { const a = new Hono(); a.route('/', sync); return a; };
  let stored;
  beforeEach(() => {
    stored = [
      { dataKey: 'profile', data: {}, version: 1, updatedAt: 'x' },
      { dataKey: 'trace:wp-1:t:1763900000000', data: { steps: [] }, version: 1, updatedAt: 'x' },
      { dataKey: 'trace:wp-1:p:ab12', data: { text: 'prompt' }, version: 1, updatedAt: 'x' },
      { dataKey: 'trace:wp-10:t:1763900000001', data: {}, version: 1, updatedAt: 'x' },
    ];
    db.getUserById = async (id) => ({ userId: id, role: id === 'usr_admin' ? 'admin' : 'user' });
    db.getAllSyncData = async () => stored;
    db.getSyncDataByPrefix = async (_u, prefix) => stored.filter((i) => i.dataKey.startsWith(prefix));
    db.getSyncData = async () => null;
    db.putSyncData = async () => ({ version: 1 });
    db.createAuditLog = async () => {};
  });

  it('are left out of the bulk GET /v1/sync, at the database and in the reply', async () => {
    const data = await (await authedReq(app(), 'GET', '/v1/sync')).json();
    assert.deepEqual(data.map((d) => d.dataKey), ['profile']);
    assert.ok(excludedPrefixes.includes('trace:'));
  });

  it('GET /v1/sync?prefix= lists one scope, or one kind within it, and nothing from a longer lesson id', async () => {
    const all = await (await authedReq(app(), 'GET', '/v1/sync?prefix=trace:wp-1:')).json();
    assert.deepEqual(all.map((d) => d.dataKey), ['trace:wp-1:t:1763900000000', 'trace:wp-1:p:ab12']);
    const turns = await (await authedReq(app(), 'GET', '/v1/sync?prefix=trace:wp-1:t:')).json();
    assert.deepEqual(turns.map((d) => d.dataKey), ['trace:wp-1:t:1763900000000']);
  });

  it('refuses any other prefix, so the list can’t be used to read messages or other records', async () => {
    for (const prefix of ['', 'trace:', 'messages:', 'trace:wp-1', 'trace:wp-1:x:', 'userMeta:', 'trace:a b:']) {
      const res = await authedReq(app(), 'GET', `/v1/sync?prefix=${encodeURIComponent(prefix)}`);
      assert.equal(res.status, 400, prefix);
    }
  });

  it('accepts turn, follow-up and part keys, and refuses malformed ones', async () => {
    for (const key of ['trace:wp-1:t:1763900000000', 'trace:custom-abc_1:b:1763900000000', 'trace:profile:t:1', 'trace:author-wp-1:p:9f8e7d6c5b4a3210']) {
      const res = await authedReq(app(), 'PUT', `/v1/sync/${key}`, { data: { a: 1 }, version: 0 });
      assert.equal(res.status, 200, key);
    }
    for (const key of ['trace:wp-1', 'trace:wp-1:x:1', 'trace:wp-1:t:', 'trace::t:1', 'trace:wp-1:t:a.b', 'trace:wp 1:t:1']) {
      const res = await authedReq(app(), 'PUT', `/v1/sync/${encodeURIComponent(key)}`, { data: { a: 1 }, version: 0 });
      assert.equal(res.status, 400, key);
    }
  });

  it('View as User: an admin lists the learner’s trace; a learner can’t list someone else’s', async () => {
    let readFor;
    db.getSyncDataByPrefix = async (u, prefix) => { readFor = u; return stored.filter((i) => i.dataKey.startsWith(prefix)); };
    const token = await signAccessToken('usr_admin', 'admin');
    const res = await app().request('/v1/sync?prefix=trace:wp-1:&asUserId=usr_target', { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(res.status, 200);
    assert.equal(readFor, 'usr_target');
    const denied = await authedReq(app(), 'GET', '/v1/sync?prefix=trace:wp-1:&asUserId=usr_target');
    assert.equal(denied.status, 403);
  });
});

describe('PUT /v1/sync counts public lesson starts and completions (agent health)', () => {
  let store;
  let app;
  let writes;
  let savedFn;
  const put = (dataKey, data) => authedReq(app, 'PUT', `/v1/sync/${encodeURIComponent(dataKey)}`, { data, version: store.get(dataKey)?.version || 0 });

  beforeEach(() => {
    savedFn = process.env.AWS_LAMBDA_FUNCTION_NAME;
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'test';
    store = new Map();
    writes = [];
    db.getUserById = async () => ({ userId: 'usr_test', role: 'user' });
    db.getSyncData = async (uid, key) => {
      if (uid === '_system') return key === 'lesson:pub' ? { data: { status: 'public', markdown: '# L' } } : key === 'lesson:priv' ? { data: { status: 'private', markdown: '# L' } } : null;
      return uid === 'usr_test' ? store.get(key) || null : null;
    };
    db.getAllSyncData = async () => [];
    db.putSyncData = async (uid, key, data) => {
      const version = (store.get(key)?.version || 0) + 1;
      store.set(key, { dataKey: key, data, version });
      return { version, updatedAt: new Date().toISOString() };
    };
    db.incrementUserCounter = async () => {};
    db.incrementCounters = async (u, k, d) => { writes.push(d); };
    app = new Hono();
    app.route('/', sync);
  });
  afterEach(() => {
    if (savedFn === undefined) delete process.env.AWS_LAMBDA_FUNCTION_NAME; else process.env.AWS_LAMBDA_FUNCTION_NAME = savedFn;
  });

  it('a public lesson’s first record is a start; its completion counts its exchanges; later writes count nothing', async () => {
    await put('lessonKB:pub', { progress: 0 });
    await put('lessonKB:pub', { progress: 4 });
    store.set('messages:pub', { data: [{ role: 'assistant', content: 'Welcome' }], version: 1 });
    await put('lessonKB:pub', { progress: 10, status: 'completed', activitiesCompleted: 6 });
    await put('lessonKB:pub', { progress: 10, status: 'completed', activitiesCompleted: 6 });
    assert.deepEqual(writes, [{ started: 1 }, { completed: 1, ex_6: 1 }]);
  });

  it('private and custom lessons count nothing', async () => {
    await put('lessonKB:priv', { progress: 0 });
    await put('lessonKB:custom-abc', { progress: 0 });
    assert.deepEqual(writes, []);
  });
});
