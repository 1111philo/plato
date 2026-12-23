/**
 * .github/scripts/qa-another-link.mjs: the "File another from this session"
 * link qa-report-type.yml posts on each QA report.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { anotherLink, CARRY } from '../../../.github/scripts/qa-another-link.mjs';

const form = readFileSync(new URL('../../../.github/ISSUE_TEMPLATE/qa_report.yml', import.meta.url), 'utf8');
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const body = (pairs) => pairs.map(([h, a]) => `### ${h}\n\n${a}`).join('\n\n');

describe('QA report: File another from this session', () => {
  it('carries only fields the form has, under the headings GitHub writes for them', () => {
    for (const [id, heading] of Object.entries(CARRY)) {
      assert.match(form, new RegExp(`id: ${id}\\n\\s+attributes:\\n\\s+label: ${escapeRegExp(heading)}\\n`), id);
    }
  });

  it('prefills the session context and nothing else; blank answers are left out', () => {
    const url = new URL(anotherLink('o/r', body([
      ['What is this?', "Something's broken (a bug)"],
      ['Which lesson?', 'AI Leadership 2 - Agentic AI Fundamentals'],
      ['Which plato?', 'Playground'],
      ['Where in plato?', 'A lesson (the chat with the coach)'],
      ['Use case', '_No response_'],
      ['What happened?', 'The coach looped.'],
      ['Device', 'Computer'],
      ['Browser and version', 'Chrome 131'],
    ])));
    assert.equal(url.origin + url.pathname, 'https://github.com/o/r/issues/new');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      template: 'qa_report.yml', lesson: 'AI Leadership 2 - Agentic AI Fundamentals', site: 'Playground',
      area: 'A lesson (the chat with the coach)', device: 'Computer', browser: 'Chrome 131',
    });
  });

  it('a later heading with the same name (typed by the reporter) doesn’t replace the answer', () => {
    const url = new URL(anotherLink('o/r', body([['Which plato?', 'Playground'], ['What happened?', 'x'], ['Which plato?', 'evil']])));
    assert.equal(url.searchParams.get('site'), 'Playground');
  });
});
