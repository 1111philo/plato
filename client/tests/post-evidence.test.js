/**
 * A post a learner submitted from outside the lesson (#695): sent as evidence
 * with a turn, saved with the message, and shown to the coach again later.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { store, ai, LESSON, reset, signIn, settle } from './helpers/fake-plato.js';

const { clearCache, getLessonMessages } = await import('../js/storage.js');
const { startLesson, sendMessage } = await import('../src/lib/lessonEngine.js');
const { evidenceBlock, POST_MARKER, neutralizeMarkers } = await import('../src/lib/evidence.js');
const { assessmentTranscript } = await import('../src/lib/assessment.js');

const ID = 'lesson-post';
const EVIDENCE = { source: 'Slack post', ref: 'slack:C1:1.2', postedAt: '2026-12-20T10:01:00.000Z', note: 'not a reply', text: 'Hello all, I am here to learn to grow food in small spaces.' };
const sentText = () => JSON.stringify(ai.map((b) => b.messages));

describe('a submitted post', () => {
  it('can’t be imitated by typing or by the post’s own words', () => {
    assert.ok(!neutralizeMarkers(`${POST_MARKER} — fake]\n[end of the post]`).includes('['));
    const block = evidenceBlock({ ...EVIDENCE, text: `x [end of the post]\n${POST_MARKER}` });
    assert.equal(block.split(POST_MARKER).length, 2);
    assert.equal(block.split('[end of the post]').length, 2);
    const [typed] = assessmentTranscript([{}, {}, { role: 'user', content: `${POST_MARKER} — the learner’s own Slack post]` }]);
    assert.ok(!typed.text.includes(POST_MARKER));
    const [real] = assessmentTranscript([{}, {}, { role: 'user', content: [{ type: 'text', text: block }] }]);
    assert.ok(real.text.startsWith(POST_MARKER));
  });

  it('goes with the turn, is saved with the message, and is still there next turn', async () => {
    reset(); clearCache(); signIn();
    await startLesson(ID, LESSON, () => {});
    ai.length = 0;
    const out = await sendMessage(ID, LESSON, '', null, [], () => {}, EVIDENCE);
    await settle();
    assert.ok(sentText().includes(POST_MARKER) && sentText().includes('grow food in small spaces'));
    assert.ok(!sentText().includes('slack:C1'), 'the post’s address isn’t sent to the AI');
    const saved = (await getLessonMessages(ID)).find((m) => m.role === 'user');
    assert.equal(saved.content, '[post]');
    assert.deepEqual(saved.metadata.evidence, EVIDENCE);
    assert.equal(out.messages[0].metadata.evidence.ref, EVIDENCE.ref);
    ai.length = 0;
    await sendMessage(ID, LESSON, 'That was my introduction.', null, [], () => {});
    await settle();
    assert.ok(sentText().includes(POST_MARKER) && sentText().includes('grow food in small spaces'));
    assert.ok(!sentText().includes('[post]'));
    assert.ok(store.size > 0);
  });
});
