/**
 * .github/scripts/check-issue-template.mjs, used by issue-template-check.yml:
 * does an issue's body follow one of the repository's issue forms?
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { requiredFields, loadForms, sections, checkBody } from '../../../.github/scripts/check-issue-template.mjs';
import { buildIssueBody, assess } from '../../src/lib/agent-health-status.js';

const forms = loadForms();
const bug = forms.find((f) => f.name === 'Bug report');
const feature = forms.find((f) => f.name === 'Feature request');
const qa = forms.find((f) => f.name === 'QA report');
const body = (labels, answer = 'Something') => labels.map((l) => `### ${l}\n\n${answer}`).join('\n\n');

describe('issue template check', () => {
  it('reads the required fields of both forms', () => {
    assert.ok(bug && feature, 'both forms load');
    assert.ok(bug.fields.includes('What happened?') && bug.fields.includes('Steps to reproduce'));
    assert.ok(feature.fields.includes('What problem would this solve?'));
    assert.ok(!bug.fields.includes('Anything else?'), 'optional fields are not required');
    assert.ok(bug.fields.includes('Page address'), 'the page address is required, so a report says which plato it came from');
  });

  it('a body the form wrote passes, with optional sections left empty', () => {
    const b = `${body(bug.fields)}\n\n### Anything else?\n\n_No response_`;
    assert.deepEqual(checkBody(b, forms), { ok: true, form: 'Bug report' });
    assert.deepEqual(checkBody(body(feature.fields), forms), { ok: true, form: 'Feature request' });
  });

  it('a free-form body fails, naming the closest form and what it lacks', () => {
    const r = checkBody('The lesson completes too early. Please fix.', forms);
    assert.equal(r.ok, false);
    assert.ok(r.missing.length > 0);
  });

  it('a required section left empty or "_No response_" fails', () => {
    const [first, ...rest] = bug.fields;
    const r = checkBody(`### ${first}\n\n_No response_\n\n${body(rest)}`, forms);
    assert.deepEqual(r, { ok: false, form: 'Bug report', missing: [first] });
    assert.equal(checkBody(`### ${first}\n\n\n${body(rest)}`, forms).ok, false);
  });

  it('handles Windows line endings and an empty body', () => {
    assert.equal(checkBody(body(bug.fields).replace(/\n/g, '\r\n'), forms).ok, true);
    assert.equal(checkBody('', forms).ok, false);
    assert.equal(checkBody(null, forms).ok, false);
  });

  it('the scanner reads labels and required flags from a form', () => {
    const yaml = 'name: "Demo"\nbody:\n  - type: textarea\n    attributes:\n      label: First\n    validations:\n      required: true\n  - type: input\n    attributes:\n      label: Second\n  - type: dropdown\n    attributes:\n      label: \'Third\'\n    validations:\n      required: true\n';
    assert.deepEqual(requiredFields(yaml), { name: 'Demo', fields: ['First', 'Third'] });
    assert.deepEqual(Object.keys(sections('intro\n### A\nx\n### B\n')), ['A', 'B']);
  });

  it('the QA report form loads, leaves the issue type to its first answer and adds the qa label', () => {
    assert.ok(qa, 'QA form loads');
    assert.deepEqual(checkBody(body(qa.fields), [qa]), { ok: true, form: 'QA report' });
    const yaml = readFileSync(new URL('../../../.github/ISSUE_TEMPLATE/qa_report.yml', import.meta.url), 'utf8');
    assert.ok(!/^type:/m.test(yaml), 'no fixed issue type: qa-report-type.yml sets it from the first answer');
    assert.ok(!/^title:/m.test(yaml), 'no [QA] title prefix: the qa label already marks it');
    assert.match(yaml, /^labels:\n\s+- qa$/m, 'the qa label drives the Slack post and the type workflow');
  });

  it("the QA report form follows Blake's review: one question decides bug, idea or session log", () => {
    const yaml = readFileSync(new URL('../../../.github/ISSUE_TEMPLATE/qa_report.yml', import.meta.url), 'utf8');
    assert.deepEqual(qa.fields, ['What is this?', 'Which plato?', 'Where in plato?', 'What happened?']);
    assert.match(yaml, /label: What is this\?\n\s+options:\n\s+- Something's broken \(a bug\)\n\s+- An idea \(a feature request\)\n\s+- Logging a test session \(nothing to fix\)\n/);
    assert.match(yaml, /\*\*Found two things\? File two reports\.\*\*/, 'one finding per report');
    assert.match(yaml, /description: What you did and saw \(for a session log, how it went\)\./);
    assert.match(yaml, /description: For a bug; skip for an idea or a log\./);
    assert.match(yaml, /description: For a bug or an idea\. If a lesson's text, .+ Skip for a log\./, 'lesson content covers all three answers');
    assert.ok(!qa.fields.includes('What did you expect to happen?'), 'expected is skippable, so optional');
    for (const gone of ['Bug to report', 'Feature request', 'Steps to reproduce']) {
      assert.ok(!yaml.includes(`label: ${gone}`), `${gone} is not on the form`);
    }
  });

  it('the QA report form asks what it is first, then runs from most to least important', () => {
    const yaml = readFileSync(new URL('../../../.github/ISSUE_TEMPLATE/qa_report.yml', import.meta.url), 'utf8');
    const order = [...yaml.matchAll(/^\s+label: (.+)$/gm)].map((m) => m[1].trim());
    assert.deepEqual(order, [
      'What is this?', 'Which lesson?', 'Which plato?', 'Where in plato?', 'Use case', 'What happened?', 'What did you expect to happen?',
      'Data Trace (optional, most helpful for problems in a lesson)', 'Could updating lesson content fix this?', 'Screenshots',
      'Page address', 'Device', 'Browser and version', 'Anything else?',
    ]);
  });

  it('a Coach health report from Admin Home’s button passes; the old blank-issue body didn’t (#696)', () => {
    const health = forms.find((f) => f.name === 'Coach health report');
    assert.deepEqual(health?.fields, ['What the report says', 'Which plato?']);
    const report = { generatedAt: 'now', model: 'm', version: 'v', windows: { '7d': { coach: { per100Turns: { coach_objectives_unverified: 15.1 } } }, '30d': {} }, signals: {} };
    const issue = buildIssueBody(report, assess(report), { short: true });
    // What GitHub writes when the prefilled form is submitted.
    const submitted = `### What the report says\n\n${issue}\n\n### Which plato?\n\nhttps://plato.courses\n\n### Anything you noticed?\n\n_No response_`;
    assert.deepEqual(checkBody(submitted, forms), { ok: true, form: 'Coach health report' });
    assert.equal(checkBody(issue, forms).ok, false, 'the blank-issue body #696 had');
  });
});
