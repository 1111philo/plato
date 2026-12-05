import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearCache, getLearnerProfile, saveLearnerProfile, deleteProfile, saveCourseProgress, getCourseProgress, getCourseProgressSnapshot,
  saveLessonMessages, getLessonMessages, replaceLessonMessages, lastSaveResult, retrySyncData,
} from '../js/storage.js';
import { syncIfUnsaved } from '../src/lib/syncDebounce.js';
import { loadAll } from '../js/sync.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const waitForRetry = () => new Promise((resolve) => setTimeout(resolve, 650));
const rows = new Map();
let puts;
let failNext;
let loseNextResponse;
const originalFetch = globalThis.fetch;
const originalStorage = globalThis.localStorage;

// Both clients use the same conditional-write contract as the sync routes.
async function request(url, { method = 'GET', body } = {}) {
  const path = new URL(url, 'http://localhost').pathname;
  if (path === '/v1/sync') return json([...rows].map(([dataKey, row]) => ({ dataKey, ...row })));
  const key = decodeURIComponent(path.slice('/v1/sync/'.length));
  const row = rows.get(key) || { data: null, version: 0 };
  if (method === 'GET') return json(row);
  const write = JSON.parse(body);
  puts.push({ key, ...write });
  if (failNext) { failNext = false; return json({}, 503); }
  if (write.conditional && write.version !== row.version) return json({}, 409);
  rows.set(key, { data: write.data, version: row.version + 1 });
  if (loseNextResponse) { loseNextResponse = false; throw new Error('response lost'); }
  return json({ version: row.version + 1 });
}

beforeEach(() => {
  clearCache();
  rows.clear(); puts = []; failNext = false; loseNextResponse = false;
  globalThis.localStorage = { getItem: () => JSON.stringify({ accessToken: 't' }) };
  globalThis.fetch = request;
});
afterEach(() => { globalThis.fetch = originalFetch; globalThis.localStorage = originalStorage; });

test('a stale profile save and its background retry preserve the other client’s profile', async () => {
  await saveLearnerProfile({ name: 'Ada', goal: 'learn' });
  assert.equal(puts[0].conditional, true);
  rows.set('profile', { data: { name: 'Ada', goal: 'teach' }, version: 2 });
  const saved = await saveLearnerProfile({ name: 'Grace', goal: 'learn' });
  assert.equal(saved, false);
  assert.equal(lastSaveResult('profile').code, 'version_conflict');
  syncIfUnsaved(saved, 'profile');
  assert.deepEqual(await getLearnerProfile(), { name: 'Ada', goal: 'teach' });
  await waitForRetry();
  assert.equal(puts.length, 2);
  assert.deepEqual(rows.get('profile'), { data: { name: 'Ada', goal: 'teach' }, version: 2 });
  const fresh = await getLearnerProfile();
  assert.equal(await saveLearnerProfile({ ...fresh, name: 'Grace' }), true);
  assert.equal(rows.get('profile').data.goal, 'teach');
});

test('a stale create and a queued network retry cannot replace a freshly loaded profile', async () => {
  rows.set('profile', { data: { name: 'Other' }, version: 1 });
  assert.equal(await saveLearnerProfile({ name: 'Stale' }), false);
  assert.equal(rows.get('profile').data.name, 'Other');
  await getLearnerProfile();
  failNext = true;
  syncIfUnsaved(await saveLearnerProfile({ name: 'From this tab' }), 'profile');
  rows.set('profile', { data: { name: 'Newer' }, version: 2 });
  await loadAll();
  await waitForRetry();
  assert.deepEqual(rows.get('profile'), { data: { name: 'Newer' }, version: 2 });
  assert.equal(puts.length, 2);
});

test('unit completions from both clients survive a conflict; the newer summary is retained', async () => {
  await saveCourseProgress('u', { completedLessonIds: ['A'], summary: 'one' });
  const { version } = await getCourseProgressSnapshot('u');
  rows.set('courseProgress:u', { data: { completedLessonIds: ['A', 'B'], summary: 'two' }, version: 2 });
  await loadAll(); // The other tab's save arrives while the model is revising the prior note.
  assert.equal(await saveCourseProgress('u', { completedLessonIds: ['A', 'C'], summary: 'stale' }, version), true);
  assert.deepEqual(await getCourseProgress('u'), { completedLessonIds: ['A', 'B', 'C'], summary: 'two' });
  assert.deepEqual(rows.get('courseProgress:u').data, await getCourseProgress('u'));
  assert.equal(lastSaveResult('courseProgress:u').resolution, 'merged');
});

test('only append operations can extend a concurrently extended conversation', async () => {
  const first = { role: 'assistant', content: 'Hi', timestamp: 1 };
  const remote = { role: 'user', content: 'From the other tab', timestamp: 2 };
  const local = { role: 'user', content: 'From this tab', timestamp: 3 };
  await saveLessonMessages('L', [first]);
  rows.set('messages:L', { data: [first, remote], version: 2 });
  assert.equal(await saveLessonMessages('L', [local]), true);
  assert.deepEqual(await getLessonMessages('L'), [first, remote, local]);
  rows.set('messages:L', { data: [remote], version: 4 });
  assert.equal(await replaceLessonMessages('L', [first]), false);
  assert.deepEqual(await getLessonMessages('L'), [remote]);
});

test('a lost response followed by a remote append does not duplicate the original turn on retry', async () => {
  const first = { role: 'assistant', content: 'Hi', timestamp: 1 };
  const second = { role: 'user', content: 'Hello', timestamp: 2 };
  const third = { role: 'assistant', content: 'Welcome', timestamp: 3 };
  await saveLessonMessages('L', [first]);
  loseNextResponse = true;
  syncIfUnsaved(await saveLessonMessages('L', [second]), 'messages:L');
  rows.set('messages:L', { data: [first, { timestamp: 2, content: 'Hello', role: 'user' }, third], version: 3 });
  await waitForRetry();
  assert.deepEqual(await getLessonMessages('L'), [first, second, third]);
  assert.equal(rows.get('messages:L').version, 3);
});

for (const withRetry of [false, true]) {
  test(`queued appends preserve a preceding remote merge${withRetry ? ' across a failed PUT and retry' : ''}`, async () => {
    const [first, remote, a, b] = ['start', 'remote', 'A', 'B'].map((content, i) =>
      ({ role: 'user', content, timestamp: i + 1 }));
    await saveLessonMessages('L', [first]);
    rows.set('messages:L', { data: [first, remote], version: 2 });
    const sent = Promise.withResolvers();
    const release = Promise.withResolvers();
    let failMerged = withRetry;
    globalThis.fetch = async (...args) => {
      if (args[1].method === 'PUT' && JSON.parse(args[1].body).version === 2) {
        if (failMerged) { failMerged = false; return json({}, 503); }
        sent.resolve();
        await release.promise;
      }
      return request(...args);
    };
    let pending = saveLessonMessages('L', [a]);
    if (withRetry) {
      assert.equal(await pending, false);
      pending = retrySyncData('messages:L');
    }
    await sent.promise;
    const queued = saveLessonMessages('L', [b]);
    release.resolve();
    await pending;
    assert.equal(await queued, true);
    assert.deepEqual(rows.get('messages:L').data, [first, remote, a, b]);
    assert.deepEqual(await getLessonMessages('L'), [first, remote, a, b]);
    assert.equal(lastSaveResult('messages:L').resolution, 'merged');
  });
}

test('queued unit completions preserve a preceding merge after a failed PUT and retry', async () => {
  await saveCourseProgress('u', { completedLessonIds: ['start'], summary: 'one' });
  rows.set('courseProgress:u', { data: { completedLessonIds: ['start', 'remote'], summary: 'new' }, version: 2 });
  let failMerged = true;
  const sent = Promise.withResolvers();
  const release = Promise.withResolvers();
  globalThis.fetch = async (...args) => {
    if (args[1].method === 'PUT' && JSON.parse(args[1].body).version === 2) {
      if (failMerged) { failMerged = false; return json({}, 503); }
      sent.resolve();
      await release.promise;
    }
    return request(...args);
  };
  assert.equal(await saveCourseProgress('u', { completedLessonIds: ['start', 'A'], summary: 'A' }), false);
  const pending = retrySyncData('courseProgress:u');
  await sent.promise;
  const queued = saveCourseProgress('u', { completedLessonIds: ['start', 'A', 'B'], summary: 'B' });
  release.resolve();
  await pending;
  assert.equal(await queued, true);
  assert.deepEqual(rows.get('courseProgress:u').data, { completedLessonIds: ['start', 'remote', 'A', 'B'], summary: 'new' });
});

test('overlapping saves in a tab use the immediately preceding local revision', async () => {
  const saves = await Promise.all([
    saveLearnerProfile({ name: 'One' }), saveLearnerProfile({ name: 'Two' }), saveLearnerProfile({ name: 'Three' }),
  ]);
  assert.deepEqual(saves, [true, true, true]);
  assert.deepEqual(puts.map((put) => put.version), [0, 1, 2]);
  assert.deepEqual(rows.get('profile'), { data: { name: 'Three' }, version: 3 });
});

test('two local appends starting with an empty cache keep both turns', async () => {
  const first = { role: 'user', content: 'One', timestamp: 1 };
  const second = { role: 'user', content: 'Two', timestamp: 2 };
  assert.deepEqual(await Promise.all([saveLessonMessages('L', [first]), saveLessonMessages('L', [second])]), [true, true]);
  assert.deepEqual(rows.get('messages:L').data, [first, second]);
});

for (const snapshotArrivesFirst of [true, false]) {
  test(`a foreground snapshot arriving ${snapshotArrivesFirst ? 'before' : 'after'} queued saves preserves both changes`, async () => {
    await saveLearnerProfile({ name: 'Initial' });
    const snapshotTaken = Promise.withResolvers();
    const releaseSnapshot = Promise.withResolvers();
    const firstSent = Promise.withResolvers();
    const releasePut = Promise.withResolvers();
    globalThis.fetch = async (...args) => {
      if (args[0] === '/v1/sync') {
        const snapshot = await request(...args);
        snapshotTaken.resolve();
        await releaseSnapshot.promise;
        return snapshot;
      }
      if (args[1].method === 'PUT' && JSON.parse(args[1].body).data.name === 'A') {
        firstSent.resolve();
        await releasePut.promise;
      }
      return request(...args);
    };
    const refresh = loadAll();
    await snapshotTaken.promise;
    const first = saveLearnerProfile({ name: 'A' });
    await firstSent.promise;
    const second = saveLearnerProfile({ name: 'B' });
    if (snapshotArrivesFirst) { releaseSnapshot.resolve(); await refresh; }
    releasePut.resolve();
    assert.deepEqual(await Promise.all([first, second]), [true, true]);
    releaseSnapshot.resolve();
    await refresh;
    assert.deepEqual(await getLearnerProfile(), { name: 'B' });
    assert.deepEqual(rows.get('profile'), { data: { name: 'B' }, version: 3 });
  });
}

test('a stale write cannot re-create a record deleted by another client', async () => {
  await saveLearnerProfile({ name: 'One' });
  rows.delete('profile');
  assert.equal(await saveLearnerProfile({ name: 'Two' }), false);
  assert.equal(rows.has('profile'), false);
});

test('a cache reset invalidates outstanding reads and deferred deletes', async () => {
  for (const read of [getLearnerProfile, loadAll]) {
    clearCache();
    rows.set('profile', { data: { name: 'First account' }, version: 1 });
    const sent = Promise.withResolvers();
    const resume = Promise.withResolvers();
    globalThis.fetch = async (...args) => {
      const oldResponse = await request(...args);
      sent.resolve();
      await resume.promise;
      return oldResponse;
    };
    const pending = read();
    await sent.promise;
    clearCache();
    rows.set('profile', { data: { name: 'Second account' }, version: 1 });
    globalThis.fetch = request;
    resume.resolve();
    await pending;
    assert.deepEqual(await getLearnerProfile(), { name: 'Second account' });
  }
  const sent = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let deletes = 0;
  globalThis.fetch = async (...args) => {
    if (args[1].method === 'DELETE') { deletes++; return json({}); }
    const response = await request(...args);
    sent.resolve();
    await resume.promise;
    return response;
  };
  const save = saveLearnerProfile({ name: 'Saved before leaving' });
  await sent.promise;
  const deletion = deleteProfile();
  clearCache();
  resume.resolve();
  await Promise.all([save, deletion]);
  assert.equal(deletes, 0);
});
