/**
 * .github/scripts/qa-report-type.mjs, used by qa-report-type.yml and the
 * Slack message: a QA report's first answer as bug, idea or log.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reportKind, KINDS } from '../../../.github/scripts/qa-report-type.mjs';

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
});
