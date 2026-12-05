/**
 * Tests for mergeCompletedLessonIds — the monotonic union that builds a
 * course's completed-lesson id list after each completion. Regression guard for
 * the bug where `result.completedLessonIds || prior` dropped prior ids when the
 * agent returned an empty array (`[] || x` is truthy), and for double-counting.
 */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { reset, settle, traces } from './helpers/fake-plato.js';
import mockAi from '../../server/src/lib/ai-mock.js';

const { mergeCompletedLessonIds, updateCourseProgressOnCompletionInBackground } = await import('../src/lib/courseProgressQueue.js');
const { clearCache, getCourseProgress, saveCourseProgress, savePreferences } = await import('../js/storage.js');
const { resetTraceSession } = await import('../src/lib/traceSession.js');

describe('mergeCompletedLessonIds', () => {
  it('adds the just-completed lesson to an empty prior list', () => {
    assert.deepEqual(mergeCompletedLessonIds([], ['A'], 'A'), ['A']);
  });

  it('does not double-count when the agent already includes the current lesson', () => {
    // Out-of-order story: complete A, then B; the agent returns the full set.
    assert.deepEqual(mergeCompletedLessonIds(['A'], ['A', 'B'], 'B'), ['A', 'B']);
  });

  it('keeps prior ids when the agent returns an empty array (the bug)', () => {
    // The bug: `result.completedLessonIds || prior` evaluated to `[]` because the
    // empty array is itself truthy, so `||` short-circuits to it and prior was
    // dropped → old result [B]. The union keeps A.
    assert.deepEqual(mergeCompletedLessonIds(['A'], [], 'B'), ['A', 'B']);
  });

  it('keeps prior ids when the agent omits the field entirely', () => {
    assert.deepEqual(mergeCompletedLessonIds(['A'], undefined, 'B'), ['A', 'B']);
  });

  it('unions a prior id the agent forgot to return (never loses completions)', () => {
    assert.deepEqual(mergeCompletedLessonIds(['A'], ['B'], 'B'), ['A', 'B']);
  });

  it('tolerates a missing lessonId without inserting undefined', () => {
    assert.deepEqual(mergeCompletedLessonIds(['A'], ['A'], undefined), ['A']);
  });

  it('tolerates malformed (non-array) prior / returned values', () => {
    assert.deepEqual(mergeCompletedLessonIds(null, null, 'A'), ['A']);
  });
});

describe('recording a completion when the unit note cannot be rewritten', () => {
  const course = { id: 'orientation', name: 'Orientation' };
  const lesson = { lessonId: 'sharing', name: 'Sharing', course };
  const complete = () => updateCourseProgressOnCompletionInBackground({}, lesson);
  beforeEach(() => { reset(); clearCache(); resetTraceSession(); });

  it('keeps the previous note and records the new lesson exactly once after an empty reply', async (t) => {
    await saveCourseProgress(course.id, { courseId: course.id, summary: 'Chosen a shortcut.', completedLessonIds: ['welcome'] });
    await savePreferences({ traceScopes: [lesson.lessonId] });
    t.mock.method(mockAi, 'invoke', async () => ({ content: [{ type: 'text', text: '{"summary":"   "}' }] }));
    await complete();
    await complete();
    await settle();
    clearCache();
    const stored = await getCourseProgress(course.id);
    assert.equal(stored.summary, 'Chosen a shortcut.');
    assert.deepEqual(stored.completedLessonIds, ['welcome', 'sharing']);
    for (const row of traces(lesson.lessonId).b) {
      const unchanged = row.steps.find(s => s.type === 'unitNoteUnchanged');
      assert.equal(unchanged.saved, true);
      assert.match(unchanged.why, /completed lesson was recorded/);
    }
    assert.equal(traces(lesson.lessonId).b.length, 2);
  });

  it('records the first completion even when the updater reply cannot be parsed', async (t) => {
    t.mock.method(mockAi, 'invoke', async () => ({ content: [{ type: 'text', text: 'unreadable' }] }));
    await complete();
    clearCache();
    const stored = await getCourseProgress(course.id);
    assert.equal(stored.summary, '');
    assert.deepEqual(stored.completedLessonIds, ['sharing']);
  });
});
