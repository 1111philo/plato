/**
 * Runs the real `run:` scripts of qa-report-type.yml and issue-intake.yml's
 * trust step under `bash -e` (what Actions uses when a step names no shell),
 * with a fake `gh` that records its calls and can fail on cue. No network.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** The `run: |` block of the step named `name`, dedented. */
function stepScript(workflow, name) {
  const lines = readFileSync(join(root, '.github/workflows', workflow), 'utf8').split('\n');
  const at = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(at >= 0, `step "${name}" in ${workflow}`);
  const runAt = lines.findIndex((l, i) => i > at && /^\s+run: \|\s*$/.test(l));
  const indent = lines[runAt].search(/\S/);
  const body = [];
  for (const l of lines.slice(runAt + 1)) {
    if (l.trim() && l.search(/\S/) <= indent) break;
    body.push(l);
  }
  const pad = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return body.map((l) => l.slice(pad)).join('\n');
}

let dir;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'qa-wf-'));
  // Fake gh: logs each call; FAKE_PATCH=fail|<type name>, FAKE_COMMENT=fail, FAKE_CLOSE=fail.
  writeFileSync(join(dir, 'gh'), `#!/usr/bin/env bash
echo "gh $*" >> "$CALLS"
case "$1 $2" in
  "api "*) [ "$FAKE_PATCH" = fail ] && { echo "HTTP 422" >&2; exit 1; }; echo "$FAKE_PATCH" ;;
  "issue comment") [ "$FAKE_COMMENT" = fail ] && { echo "HTTP 502" >&2; exit 1; } ;;
  "issue close") [ "$FAKE_CLOSE" = fail ] && { echo "HTTP 502" >&2; exit 1; } ;;
esac
exit 0
`);
  chmodSync(join(dir, 'gh'), 0o755);
});
after(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
function run(script, env) {
  const id = ++n;
  const calls = join(dir, `calls-${id}`);
  const output = join(dir, `output-${id}`);
  writeFileSync(join(dir, `step-${id}.sh`), script);
  const r = spawnSync('bash', ['-e', join(dir, `step-${id}.sh`)], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: `${dir}:${process.env.PATH}`, CALLS: calls, GITHUB_OUTPUT: output, ...env },
  });
  const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
  return { status: r.status, out: r.stdout + r.stderr, calls: read(calls).trim().split('\n').filter(Boolean), output: read(output) };
}

const body = (answer, rest = '\n\n### What happened?\n\nx') => `### What is this?\n\n${answer}${rest}`;
const BUG = "Something's broken (a bug)";
const IDEA = 'An idea (a feature request)';
const LOG = 'Logging a test session (nothing to fix)';

// The bodies these tests use carry no session context, so the link is the bare form.
const ANOTHER = '[File another from this session](https://github.com/1111philo/plato/issues/new?template=qa_report.yml): the lesson, which **plato** and your setup are filled in.';

describe('qa-report-type.yml', () => {
  const script = stepScript('qa-report-type.yml', 'Set the type, or log and close');
  const env = (answer, more = {}) => ({ REPO: '1111philo/plato', NUMBER: '702', GH_TOKEN: 'x', ISSUE_BODY: body(answer), ...more });

  it('sets Bug and is quiet when GitHub applies it', () => {
    const r = run(script, env(BUG, { FAKE_PATCH: 'Bug' }));
    assert.equal(r.status, 0);
    assert.deepEqual(r.calls, [
      "gh api repos/1111philo/plato/issues/702 --method PATCH -f type=Bug --jq .type.name // \"\"",
      `gh issue comment 702 --repo 1111philo/plato --body Found something else in the same session? ${ANOTHER}`,
    ]);
    assert.ok(!/::(warning|notice)/.test(r.out), r.out);
  });

  it('warns when GitHub answers but the type did not change', () => {
    const r = run(script, env(IDEA, { FAKE_PATCH: '' }));
    assert.equal(r.status, 0);
    assert.match(r.out, /::warning::Asked for the Feature issue type, but the issue's type is 'none'/);
  });

  it('leaves the report open untyped when GitHub refuses the type', () => {
    const r = run(script, env(BUG, { FAKE_PATCH: 'fail' }));
    assert.equal(r.status, 0);
    assert.match(r.out, /::notice::Couldn't set the Bug issue type; the report stays open untyped\./);
    assert.ok(!r.calls.some((c) => c.startsWith('gh issue close')), 'never closes a bug');
  });

  it('logs and closes a session', () => {
    const r = run(script, env(LOG));
    assert.equal(r.status, 0);
    assert.deepEqual(r.calls, [
      `gh issue comment 702 --repo 1111philo/plato --body Logged, thanks. ${ANOTHER}`,
      'gh issue close 702 --repo 1111philo/plato --reason completed',
    ]);
  });

  it('still closes a session when the comment fails', () => {
    const r = run(script, env(LOG, { FAKE_COMMENT: 'fail' }));
    assert.equal(r.status, 0);
    assert.match(r.out, /::warning::Couldn't post the "Logged, thanks\." comment; closing the report anyway\./);
    assert.equal(r.calls.at(-1), 'gh issue close 702 --repo 1111philo/plato --reason completed');
  });

  it('fails the run when the session cannot be closed', () => {
    const r = run(script, env(LOG, { FAKE_CLOSE: 'fail' }));
    assert.notEqual(r.status, 0, 'a log left open should be visible as a failed run');
  });

  it('a pasted "What is this?" later in a bug report does not close it', () => {
    const pasted = body(BUG, `\n\n### What happened?\n\nnotes:\n\n### What is this?\n\n${LOG}`);
    const r = run(script, { ...env(BUG, { FAKE_PATCH: 'Bug' }), ISSUE_BODY: pasted });
    assert.equal(r.status, 0);
    assert.equal(r.calls.length, 2);
    assert.match(r.calls[0], /type=Bug/);
    assert.doesNotMatch(r.calls.join('\n'), /issue close/);
  });

  it('does nothing without a recognized answer', () => {
    for (const answer of ['_No response_', 'toString', 'bug']) {
      const r = run(script, env(answer));
      assert.equal(r.status, 0);
      assert.deepEqual(r.calls, [], answer);
    }
  });
});

describe('issue-intake.yml trust step', () => {
  const script = stepScript('issue-intake.yml', 'Check the author is a maintainer');
  const env = (more) => ({ EVENT: 'issues', ACTION: 'opened', ISSUE_NUMBER: '704', REPO: 'o/r', ISSUE_AUTHOR: 'maintainer', FAKE_PATCH: 'admin', QA_LABEL: 'true', ACTOR: 'shar', ...more });
  // The fake gh answers the repo-permission lookup with FAKE_PATCH.

  it("skips a maintainer's QA session log when it opens", () => {
    const r = run(script, env({ ISSUE_BODY: body(LOG) }));
    assert.equal(r.status, 0);
    assert.equal(r.output, 'ok=false\n');
    assert.match(r.out, /QA session log; qa-report-type closes it/);
  });

  it('also with Windows line endings', () => {
    const r = run(script, env({ ISSUE_BODY: body(LOG).replace(/\n/g, '\r\n') }));
    assert.equal(r.output, 'ok=false\n');
  });

  it('still triages QA bugs and ideas, reopened logs, and unlabeled issues', () => {
    for (const more of [
      { ISSUE_BODY: body(BUG) },
      { ISSUE_BODY: body(IDEA) },
      { ISSUE_BODY: body(BUG, `\n\n### What happened?\n\n### What is this?\n\n${LOG}`) },
      { ISSUE_BODY: body(LOG), ACTION: 'reopened' },
      { ISSUE_BODY: body(LOG), QA_LABEL: 'false' },
    ]) {
      const r = run(script, env(more));
      assert.equal(r.status, 0);
      assert.equal(r.output, 'ok=true\n', JSON.stringify(more));
    }
  });

  it('authors without write access are still left for a maintainer', () => {
    for (const role of ['read', 'triage', '']) {
      const r = run(script, env({ ISSUE_BODY: body(BUG), FAKE_PATCH: role }));
      assert.equal(r.output, 'ok=false\n', role);
      assert.match(r.out, /without write access/);
    }
  });
});
