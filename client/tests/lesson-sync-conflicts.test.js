import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { LESSON, reset, store, settle, traces } from './helpers/fake-plato.js';
import { clearCache, savePreferences } from '../js/storage.js';
import { loadAll } from '../js/sync.js';
import { startLesson, sendMessage, resumeLesson } from '../src/lib/lessonEngine.js';

const id = LESSON.lessonId;
const realFetch = globalThis.fetch;
const noop = () => {};

beforeEach(async () => {
  reset();
  clearCache();
  await savePreferences({ traceScopes: [id] });
});
afterEach(() => { globalThis.fetch = realFetch; });

// The other tab uses the version it read through the sync API. Bring the first
// tab back to the foreground before allowing its earlier model call to finish.
async function changeProgress(status, progress) {
  const path = '/v1/sync/lessonKB:' + id;
  const { data, version } = await (await realFetch(path)).json();
  const changed = { ...data, status, progress, learnerPosition: 'Work saved by the other tab' };
  const response = await realFetch(path, { method: 'PUT', body: JSON.stringify({ data: changed, version, conditional: true }) });
  assert.equal(response.status, 200);
  await loadAll();
  return changed;
}

function pauseModel(stream) {
  const sent = Promise.withResolvers();
  const resume = Promise.withResolvers();
  globalThis.fetch = async (url, options) => {
    if (url === '/v1/ai/messages' && !!JSON.parse(options.body).stream === stream) {
      sent.resolve();
      await resume.promise;
    }
    return realFetch(url, options);
  };
  return { sent: sent.promise, finish: resume.resolve };
}

for (const [status, progress, text] of [
  ['completed', 10, 'I tried the approach on my own garden project.'],
  ['active', 6, 'MOCK_COMPLETE I applied it to my garden plan.'],
]) {
  test(`a late coach reply cannot replace another tab's ${status} progress`, async () => {
    await startLesson(id, LESSON, noop);
    const before = structuredClone(store.get('messages:' + id));
    const coach = pauseModel(true);
    const pausedFetch = globalThis.fetch;
    const attempted = [];
    globalThis.fetch = (url, options) => {
      if (decodeURIComponent(url) === '/v1/sync/lessonKB:' + id && options?.method === 'PUT') {
        attempted.push(JSON.parse(options.body).data.status);
      }
      return pausedFetch(url, options);
    };
    const turn = sendMessage(id, LESSON, text, null, [], noop);
    await coach.sent;
    const changed = await changeProgress(status, progress);
    coach.finish();
    await assert.rejects(turn, { code: 'lesson_changed' });
    await settle();
    assert.deepEqual(store.get('lessonKB:' + id), changed);
    assert.deepEqual(store.get('messages:' + id), before);
    const last = traces(id).t.at(-1).steps;
    assert.equal(last.some(s => s.type === 'save' && s.record === 'lessonKB' && s.code === 'version_conflict'), true);
    assert.equal(last.some(s => ['shown', 'followUp', 'applied'].includes(s.type)), false);
    if (status === 'active') assert.deepEqual(attempted, ['completed'], 'the stale turn tried to award completion');
    assert.equal((await resumeLesson(id)).progress, progress);
  });
}

test('an acknowledged matching KB save still completes the learner turn', async () => {
  await startLesson(id, LESSON, noop);
  globalThis.fetch = async (url, options) => {
    const res = await realFetch(url, options);
    if (decodeURIComponent(url) === '/v1/sync/lessonKB:' + id && options?.method === 'PUT' && res.ok) {
      // The original PUT already landed before its repeated request got a 409.
      return new Response('{}', { status: 409 });
    }
    return res;
  };
  const result = await sendMessage(id, LESSON, 'This is my example.', null, [], noop);
  assert.equal(result.messages.length, 2);
  await settle();
  const saved = traces(id).t.at(-1).steps.find(s => s.type === 'save' && s.record === 'lessonKB');
  assert.equal(saved.resolution, 'already_saved');
  assert.equal(store.get('messages:' + id).length, 3);
});

for (const stage of ['planner', 'coach']) {
  test(`the opener preserves a competing completion while the ${stage} is running`, async () => {
    const model = pauseModel(stage === 'coach');
    const opening = startLesson(id, LESSON, noop);
    await model.sent;
    const changed = await changeProgress('completed', 10);
    model.finish();
    await assert.rejects(opening, { code: 'lesson_changed' });
    await settle();
    assert.deepEqual(store.get('lessonKB:' + id), changed);
    assert.equal(store.has('messages:' + id), false);
  });
}

test('resuming a legacy image conversation preserves turns saved during migration', async () => {
  const path = '/v1/sync/messages:' + id;
  const image = { role: 'user', content: '[image]', metadata: { imageDataUrls: ['data:image/png;base64,AAAA'] } };
  await realFetch(path, { method: 'PUT', body: JSON.stringify({ data: [image], version: 0, conditional: true }) });
  const savingImage = Promise.withResolvers();
  const release = Promise.withResolvers();
  globalThis.fetch = async (url, options) => {
    if (decodeURIComponent(url).startsWith('/v1/sync/screenshot:') && options?.method === 'PUT') {
      savingImage.resolve();
      await release.promise;
    }
    return realFetch(url, options);
  };
  const resume = resumeLesson(id);
  await savingImage.promise;
  const added = { role: 'assistant', content: 'Reply from the other tab.' };
  const newer = [image, added];
  await realFetch(path, { method: 'PUT', body: JSON.stringify({ data: newer, version: 1, conditional: true }) });
  await loadAll();
  release.resolve();
  assert.deepEqual((await resume).messages, newer);
  assert.deepEqual(store.get('messages:' + id), newer);
});
