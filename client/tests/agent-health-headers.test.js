/**
 * Agent health (server/src/lib/agent-health.js): every AI request names its
 * agent, and each learner message makes exactly one coach call with purpose
 * 'reply' (the server counts that as one coach turn, the base of every
 * published coach rate). Names only, and only header-safe text.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { aiHeaders, LESSON, reset, signIn, settle } from './helpers/fake-plato.js';

const { clearCache } = await import('../js/storage.js');
const { startLesson, sendMessage } = await import('../src/lib/lessonEngine.js');

describe('AI requests name their agent for the health counters', () => {
  it('every request names an agent; one coach reply per learner message', async () => {
    reset(); clearCache(); signIn();
    const noop = () => {};
    const ID = 'health-lesson';
    await startLesson(ID, LESSON, noop);
    const afterStart = aiHeaders.length;
    assert.equal(aiHeaders.filter((h) => h.get('X-Plato-Purpose') === 'reply').length, 0, 'the opener is not a turn');
    const messages = ['My first answer.', 'MOCK_NOTAGS second', 'A third answer with more detail.'];
    for (const m of messages) await sendMessage(ID, LESSON, m, null, [], noop);
    await settle();
    assert.ok(aiHeaders.length > afterStart);
    for (const h of aiHeaders) {
      assert.match(h.get('X-Plato-Agent') || '', /^[a-z-]+$/, 'every request names its agent');
      assert.match(h.get('X-Plato-Purpose') || '', /^[\x20-\x7e]*$/, 'header-safe');
    }
    const turns = aiHeaders.filter((h) => h.get('X-Plato-Agent') === 'coach' && h.get('X-Plato-Purpose') === 'reply');
    assert.equal(turns.length, messages.length, 'rewrites and tag repairs are not turns');
  });
});
