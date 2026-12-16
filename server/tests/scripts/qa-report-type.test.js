/**
 * .github/scripts/qa-report-type.mjs, used by qa-report-type.yml and the
 * Slack message: a QA report's first answer as bug, idea or log.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { reportKind, firstAnswer, KINDS } from '../../../.github/scripts/qa-report-type.mjs';
import { qaMessage } from '../../../.github/scripts/qa-slack-message.mjs';
import { sections } from '../../../.github/scripts/check-issue-template.mjs';

const report = (answer) => `### What is this?\n\n${answer}\n\n### Which plato?\n\nPlayground`;

describe('QA report type', () => {
  it('maps each of the form\'s answers', () => {
    assert.equal(reportKind(report("Something's broken (a bug)")), 'bug');
    assert.equal(reportKind(report('An idea (a feature request)')), 'idea');
    assert.equal(reportKind(report('Logging a test session (nothing to fix)')), 'log');
  });

  it('anything else is nothing: no answer, no section, or typed text', () => {
    assert.equal(reportKind(report('_No response_')), null);
    assert.equal(reportKind(''), null);
    assert.equal(reportKind('### What happened?\n\nbug'), null);
    assert.equal(reportKind(report('bug; rm -rf /')), null, 'only the exact options count');
  });

  it("knows exactly the form's three options", () => {
    const yaml = readFileSync(new URL('../../../.github/ISSUE_TEMPLATE/qa_report.yml', import.meta.url), 'utf8');
    const block = yaml.slice(yaml.indexOf('label: What is this?'), yaml.indexOf('validations:', yaml.indexOf('label: What is this?')));
    const options = [...block.matchAll(/^\s+- (.+)$/gm)].map((m) => m[1]);
    assert.deepEqual(options, Object.keys(KINDS), 'form options and the workflow stay in sync');
  });

  it('inherited property names are not answers', () => {
    for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf']) {
      assert.equal(reportKind(report(name)), null, name);
    }
    const cli = spawnSync(process.execPath, [new URL('../../../.github/scripts/qa-report-type.mjs', import.meta.url).pathname],
      { env: { ...process.env, ISSUE_BODY: report('toString') }, encoding: 'utf8' });
    assert.equal(cli.stdout, '\n', 'the workflow gets nothing to act on');
  });

  it('only the first What is this? counts, so pasted text cannot turn a bug into a closed log', () => {
    const pasted = `${report("Something's broken (a bug)")}\n\n### What happened?\n\nI pasted my notes:\n\n### What is this?\n\nLogging a test session (nothing to fix)`;
    assert.equal(reportKind(pasted), 'bug');
    assert.match(qaMessage({ number: 5, body: pasted }).blocks[0].text.text, /^🐞 Bug · /, 'Slack agrees with the workflow');
    assert.equal(firstAnswer('### Which plato?\n\nPlayground'), '', 'no question, no answer');
  });

  it('reads Windows line endings and stray spaces the same way', () => {
    assert.equal(reportKind(report('An idea (a feature request)').replace(/\n/g, '\r\n')), 'idea');
    assert.equal(reportKind('### What is this?  \n\n  Logging a test session (nothing to fix)  \n'), 'log');
  });

  it("the shared section parser treats __proto__ and constructor as plain headings", () => {
    const found = sections('### __proto__\nx\n### constructor\ny');
    assert.deepEqual(Object.keys(found), ['__proto__', 'constructor']);
    assert.equal(found.__proto__, 'x\n');
    assert.equal(({}).x, undefined, 'nothing leaks onto Object.prototype');
    assert.equal(sections('### A\nb').toString, undefined, 'no inherited keys');
  });
});
