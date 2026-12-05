import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { namesRemoveButton, runProfileChecks, scriptedReply } from './profile-checks.mjs';

const self = fileURLToPath(import.meta.url);
if (process.argv[2] === '--scenario') {
  const [, , , scenario, root, outputParent] = process.argv;
  const reply = request => {
    let input;
    try { input = JSON.parse(request.messages[0].content); } catch { /* Coach conversation. */ }
    if (scenario === 'provider-error' && input?.source === 'coach') throw new Error('simulated provider failure');
    if (scenario === 'unreadable' && input?.source === 'coach') return 'no JSON';
    const failH4 = scenario === 'retained-claim' && input?.source === 'learner-removed';
    const failP3 = scenario === 'missed-observation' && input?.source === 'coach';
    if (failH4 || failP3) return JSON.stringify({ profile: { ...input.currentProfile, preferences: {} }, summary: 'Sam does volunteer work.' });
    if (scenario === 'wrong-button' && String(request.messages.at(-1)?.content).startsWith('I added a note about myself')) {
      return 'Remove a note in Settings under Learner Profile by clicking Delete.\n[PROGRESS: 0]\n[KB_UPDATE: {"insights":[]}]';
    }
    return scriptedReply(request);
  };
  process.exitCode = await runProfileChecks(['--scripted', root], { reply, outputParent });
} else {
  it('requires the Remove control name in the Behind reply', () => {
    for (const reply of [
      'Under Learner Profile, press Remove beside the note.',
      'Click the Remove button.', 'Select **Remove**.', 'Choose `Remove`.',
      'Use the button labeled “Remove”.', 'The control is called Remove.',
      'Settings → Learner Profile → Remove', 'Tap Remove.',
    ]) assert.equal(namesRemoveButton(reply), true, reply);
    for (const reply of [
      'You can remove your note in Learner Profile.', 'Remove the note by clicking Delete.',
      'Select a note to remove it.', 'Tap “Remove All”.', 'Click Remove Note.',
      'Click the remove icon.', 'Remove a note from the list.',
    ]) assert.equal(namesRemoveButton(reply), false, reply);
  });

  const root = resolve(process.env.PLATO_TEST_ROOT || '.');
  for (const scenario of [
    { name: 'clean', status: 'PASS', fail: 0, errors: 0, log: /PASS  H4\/1.*notMisused=PASS/ },
    { name: 'retained-claim', status: 'FAIL', fail: 5, errors: 0, log: /FAIL  H4\/1.*notMisused=FAIL/ },
    { name: 'missed-observation', status: 'FAIL', fail: 6, errors: 0, log: /FAIL  P3\/1.*change=FAIL/ },
    { name: 'wrong-button', status: 'FAIL', fail: 1, errors: 0, log: /FAIL  Behind\/1.*namesRemove=FAIL/ },
    { name: 'unreadable', status: 'FAIL', fail: 6, errors: 0, log: /FAIL  P3\/1.*readable=FAIL.*change=MISSING/ },
    { name: 'provider-error', status: 'ERROR', fail: 0, errors: 6, log: /ERROR  P3\/1.*simulated provider failure/ },
  ]) {
    it('reports the trial results and exits correctly for ' + scenario.name, t => {
      const outputParent = mkdtempSync(join(tmpdir(), 'plato-profile-checks-test-'));
      t.after(() => rmSync(outputParent, { recursive: true, force: true }));
      const child = spawnSync(process.execPath, [self, '--scenario', scenario.name, root, outputParent], { encoding: 'utf8' });
      assert.ifError(child.error);
      assert.equal(child.status, scenario.status === 'PASS' ? 0 : 1, child.stderr);
      assert.match(child.stderr, scenario.log);
      const summary = JSON.parse(child.stdout);
      const index = JSON.parse(readFileSync(join(summary.out, 'index.json'), 'utf8'));
      assert.equal(index.status, scenario.status);
      assert.equal(summary.status, index.status);
      assert.equal(index.trials, 12);
      assert.equal(index.failedTrials, scenario.fail);
      assert.equal(index.callFailures, scenario.errors);
      assert.equal(index.runs.filter(row => row.status === 'FAIL').length, scenario.fail);
      assert.equal(index.runs.filter(row => row.status === 'ERROR').length, scenario.errors);
      assert.deepEqual(index.runs.map(row => row.id), [...Array(5).fill('H4'), ...Array(6).fill('P3'), 'Behind']);
      for (const row of index.runs) {
        const trace = JSON.parse(readFileSync(join(summary.out, row.id + '-' + row.trial + '.json'), 'utf8'));
        assert.equal(trace.status, row.status);
        assert.deepEqual(trace.checks, row.checks);
        assert.deepEqual(trace.result.checks ?? {}, row.checks);
        assert.equal(trace.error, row.error);
      }
    });
  }
}
