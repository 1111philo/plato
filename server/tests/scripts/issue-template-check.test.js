/**
 * .github/scripts/check-issue-template.mjs, used by issue-template-check.yml:
 * does an issue's body follow one of the repository's issue forms?
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { requiredFields, loadForms, sections, checkBody } from '../../../.github/scripts/check-issue-template.mjs';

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

  it('the QA report form loads, leaves the issue type blank and adds the qa label', () => {
    assert.ok(qa, 'QA form loads');
    assert.ok(qa.fields.includes('What happened?') && qa.fields.includes('Page address'));
    assert.deepEqual(checkBody(body(qa.fields), [qa]), { ok: true, form: 'QA report' });
    const yaml = readFileSync(new URL('../../../.github/ISSUE_TEMPLATE/qa_report.yml', import.meta.url), 'utf8');
    assert.ok(!/^type:/m.test(yaml), 'no issue type: QA reports leave it blank');
    assert.match(yaml, /^labels:\n\s+- qa$/m, 'the qa label drives the Slack post');
  });
});
