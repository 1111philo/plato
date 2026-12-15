/**
 * .github/scripts/qa-split.mjs, used by qa-split.yml: a QA report's optional
 * Bug / Feature request answers drafted as their own issues.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { qaDrafts } from '../../../.github/scripts/qa-split.mjs';
import { loadForms, checkBody } from '../../../.github/scripts/check-issue-template.mjs';

const forms = loadForms();
const bugForm = forms.find((f) => f.name === 'Bug report');
const featureForm = forms.find((f) => f.name === 'Feature request');
const qa = (extra = {}) => Object.entries({
  'Which plato?': 'Playground',
  'Where in plato?': 'A lesson (the chat with the coach)',
  'Which lesson?': 'Foundations 3 - Organization',
  'Use case': 'Challenged learner',
  'What happened?': 'The coach switched to Spanish.',
  'What did you expect to happen?': 'English replies.',
  'Could updating lesson content fix this?': '_No response_',
  'Bug to report': '_No response_',
  'Feature request': '_No response_',
  'Page address': 'https://plato.courses/lessons/x',
  Device: 'Computer',
  ...extra,
}).map(([k, v]) => `### ${k}\n\n${v}`).join('\n\n');
const draft = (extra, kind) => qaDrafts({ number: 702, url: 'https://github.com/1111philo/plato/issues/702', body: qa(extra) }).find((d) => d.kind === kind);

describe('QA split drafts', () => {
  it('drafts nothing when neither box is filled in', () => {
    assert.deepEqual(qaDrafts({ number: 702, body: qa() }), []);
    assert.deepEqual(qaDrafts({ number: 702, body: '' }), []);
  });

  it('a bug answer becomes a bug report that follows the bug form', () => {
    const d = draft({ 'Bug to report': 'Save button does nothing on the lesson page.\nSecond line.' }, 'bug');
    assert.equal(d.title, 'Save button does nothing on the lesson page.');
    assert.equal(d.type, 'Bug');
    assert.deepEqual(d.labels, ['from-qa']);
    assert.deepEqual(checkBody(d.body, [bugForm]), { ok: true, form: 'Bug report' });
    assert.match(d.body, /### Steps to reproduce\n\n_The QA form doesn't ask for steps\. See QA report #702/);
    assert.match(d.body, /### Anything else\?\n\nDrafted from QA report #702 \(https:\/\/github\.com\/1111philo\/plato\/issues\/702\)\./);
    assert.match(d.body, /- Which lesson\? Foundations 3 - Organization/);
    assert.match(d.body, /What the tester saw:\n\nThe coach switched to Spanish\./);
  });

  it('a feature answer becomes a feature request that follows the feature form', () => {
    const d = draft({ 'Feature request': 'Let learners retry one objective.' }, 'feature');
    assert.equal(d.type, 'Feature');
    assert.deepEqual(checkBody(d.body, [featureForm]), { ok: true, form: 'Feature request' });
    assert.match(d.body, /### Who is it for\?\n\n_Not asked on the QA form; set this when triaging\._/);
  });

  it('a QA report without a page address still gives a complete bug report', () => {
    const d = draft({ 'Bug to report': 'Save does nothing', 'Page address': '_No response_' }, 'bug');
    assert.deepEqual(checkBody(d.body, [bugForm]), { ok: true, form: 'Bug report' }, "the bug form's required Page address is filled with a note");
    assert.match(d.body, /### Page address\n\n_Not given in QA report #702 \(which plato: Playground\)\._/);
    assert.equal(new URL(d.prefillUrl).searchParams.get('page'), null, 'the note is never prefilled, so the New issue page asks for a real URL');
    const withUrl = draft({ 'Bug to report': 'Save does nothing' }, 'bug');
    assert.equal(new URL(withUrl.prefillUrl).searchParams.get('page'), 'https://plato.courses/lessons/x');
  });

  it('prefill links carry only real answers, never the not-collected notes', () => {
    const u = new URL(draft({ 'Bug to report': 'Save does nothing' }, 'bug').prefillUrl);
    assert.equal(u.searchParams.get('steps'), null, 'the bug form will ask the person for steps');
    assert.equal(u.searchParams.get('lesson-content'), null);
    const f = new URL(draft({ 'Feature request': 'Retry one objective' }, 'feature').prefillUrl);
    assert.equal(f.searchParams.get('solution'), null);
    assert.equal(f.searchParams.get('problem'), 'Retry one objective');
  });

  it('both boxes give two drafts, bug first', () => {
    const ds = qaDrafts({ number: 702, body: qa({ 'Bug to report': 'A', 'Feature request': 'B' }) });
    assert.deepEqual(ds.map((d) => d.kind), ['bug', 'feature']);
  });

  it("a tester's @mention can't ping anyone through a draft", () => {
    const d = draft({ 'Bug to report': 'ask @bbertucc and @1111philo/maintainers' }, 'bug');
    assert.ok(!/@[\w-]/.test(d.body + d.title), 'every @ is followed by a zero-width space');
    assert.match(d.body, /@\u200bbbertucc/);
  });

  it('prefill links open the right form and stay under the URL limit', () => {
    const d = draft({ 'Bug to report': 'x'.repeat(5000) }, 'bug');
    const u = new URL(d.prefillUrl);
    assert.equal(u.pathname, '/1111philo/plato/issues/new');
    assert.equal(u.searchParams.get('template'), 'bug_report.yml');
    assert.ok(u.searchParams.get('what-happened').length <= 1200);
    assert.equal(u.searchParams.get('expected'), 'English replies.');
    assert.ok(d.prefillUrl.length < 8000, `${d.prefillUrl.length} characters`);
    const f = draft({ 'Feature request': 'Retry one objective' }, 'feature');
    assert.equal(new URL(f.prefillUrl).searchParams.get('template'), 'feature_request.yml');
  });
});
