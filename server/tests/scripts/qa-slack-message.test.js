/**
 * .github/scripts/qa-slack-message.mjs, used by qa-issue-slack.yml:
 * the Slack message posted for a QA report.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { qaMessage } from '../../../.github/scripts/qa-slack-message.mjs';

const body = [
  '### Which plato?', '', 'Playground', '',
  '### Where in plato?', '', 'A lesson (the chat with the coach)', '',
  '### Use case', '', 'Challenged learner', '',
  '### What happened?', '', 'The coach answered in Spanish.', '',
  '### Which lesson?', '', 'AI Leadership 2 - Agentic AI Fundamentals', '',
  '### Page address', '', 'https://plato.courses/lessons/foundations-3', '',
  '### Device', '', 'Computer', '',
  '### Browser and version', '', '_No response_',
].join('\n');
const base = { title: '[QA] Coach switches language', url: 'https://github.com/1111philo/plato/issues/9', number: 9, author: 'sabina', body };
const text = (msg) => JSON.stringify(msg.blocks);

describe('QA Slack message', () => {
  it('lays out the form fields, skipping unanswered ones', () => {
    const msg = qaMessage(base);
    assert.equal(msg.blocks[0].text.text, 'New QA report #9 · AI Leadership 2 - Agentic AI Fundamentals');
    assert.equal(qaMessage({ ...base, body: '' }).blocks[0].text.text, 'New QA report #9', 'no lesson, plain header');
    const fields = msg.blocks[2].fields.map((f) => f.text);
    assert.deepEqual(fields, [
      '*Where*\nPlayground · A lesson (the chat with the coach)',
      '*Tested as*\nChallenged learner',
      '*Page*\nhttps://plato.courses/lessons/foundations-3',
      '*Device*\nComputer',
      '*Reported by*\nsabina',
    ]);
    assert.match(text(msg), /What happened\?\*\\nThe coach answered in Spanish\./);
    assert.ok(!text(msg).includes('_No response_'));
    assert.ok(!text(msg).includes('Also includes'), 'no bug or feature answered, no extra line');
    assert.match(text(msg), /Expected result, screenshots and the Data Trace are on the issue\./);
  });

  it('says when the report also carries a bug or a feature request', () => {
    const both = qaMessage({ ...base, body: `${body}\n\n### Bug to report\n\nSave button does nothing\n\n### Feature request\n\nLet me retry a step` });
    assert.match(text(both), /\*Also includes:\* a bug report and a feature request/);
    const bugOnly = qaMessage({ ...base, body: `${body}\n\n### Bug to report\n\nSave button does nothing\n\n### Feature request\n\n_No response_` });
    assert.match(text(bugOnly), /\*Also includes:\* a bug report"/);
  });

  it('escapes reporter text so it cannot ping or fake a link', () => {
    const msg = qaMessage({ ...base, title: '<!channel> & <http://evil|click>', body: '### What happened?\n\n<!here>' });
    const all = text(msg) + msg.text;
    assert.ok(!all.includes('<!channel>') && !all.includes('<!here>') && !all.includes('<http://evil'));
    assert.ok(all.includes('&lt;!channel&gt; &amp; &lt;http://evil|click&gt;'));
  });

  it('clips long answers and still works with an empty body', () => {
    const long = qaMessage({ ...base, body: `### What happened?\n\n${'x'.repeat(2000)}` });
    assert.ok(long.blocks.at(-2).text.text.length < 600);
    assert.match(long.blocks.at(-2).text.text, /…$/);
    const empty = qaMessage({ ...base, body: '' });
    assert.equal(empty.blocks[2].fields.length, 1, 'only the reporter is known');
  });
});
