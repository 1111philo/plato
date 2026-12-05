# Getting Started follow-up implementation plan

For the current branch verification order, the two follow-up fixes, and the release checklist, see the [verification and release plan](2026-12-05-getting-started-verification-and-release.md).

The grading fix and the preference-removal fix are separate drafts for `playground`. Use Beta-RC-255 (`d69d149`) as the comparison baseline. Both drafts still need live results from `qwen.qwen3-vl-235b-a22b` on Bedrock in `us-east-2`. [Grading PR #650](https://github.com/1111philo/plato/pull/650) · [Profile PR #652](https://github.com/1111philo/plato/pull/652)

From a fresh clone, fetch the public PR heads and create worktrees for the reviewed commits and the companion in this plan. Run each candidate’s checks in its own worktree.

```sh
git fetch origin main playground
git fetch origin refs/pull/650/head:refs/remotes/origin/pr-650 refs/pull/651/head:refs/remotes/origin/pr-651 refs/pull/652/head:refs/remotes/origin/pr-652
git worktree add --detach ../plato-gs-plan origin/pr-651
git worktree add --detach ../plato-gs-grading 6e1a602
git worktree add --detach ../plato-gs-profile e7c3726
```

## 1. Verify grading and the release candidate

- [x] #650 covers a second text-only completion attempt after all objectives were checked off, the text alternative in *Sharing your work*, and a Coach reply whose Markdown spacing used to trigger a rewrite. Its head is `6e1a602`. The evaluation fingerprint is `1e9c22320bc03e1e`.
- [ ] In the #650 worktree, run the affected agents with Node 24 on Linux or WSL and Bedrock credentials. Record the revision and base. The `playground` gate accepts the `moments` result for this grading change. [Workflow](../../../.github/workflows/agent-evals.yml) · [Verifier](../../../server/scripts/evals/check.js)

  ```sh
  git fetch origin main playground
  git rev-parse HEAD origin/playground
  npm --prefix server ci
  npm --prefix server run eval -- --affected --base origin/playground --level moments
  node server/scripts/evals/check.js --base origin/playground --level moments --json
  ```

- [ ] Read the result and reading pack, commit both to #650, and verify the hosted check. When the changes are together, run `npm --prefix server run eval -- --level full` on the exact release candidate and verify with `node server/scripts/evals/check.js --base origin/main --level full --json`. That run includes the whole-lesson and cross-lesson suites. [Evaluation specification](../../AGENT_EVALS.md)

## 2. Verify preference removal

- [x] #652 implements explicit `null` deletion for a named preference when a learner removes a note. The Settings add–remove–reload regression checks the saved profile, an unrelated Mac preference, and the summary that reaches the next Coach. Tests also cover overlapping edits, a second supporting note, and both observed preference keys. The *Behind* lesson now names the **Remove** button. [Profile PR #652](https://github.com/1111philo/plato/pull/652)
- [x] At `e7c3726`, H4 checks every field in the merged profile, the summary, and the following Coach reply for the removed cooking claim. The updater prompt explicitly gives the learner’s notes precedence over coach observations. The evaluation fingerprint is `a8030c95e77d503f`. [H4 implementation](https://github.com/1111philo/plato/pull/652/files)
- [ ] In the #652 worktree, run the companion first. It exercises H4 five times, the P3 coach-observation control six times, then the *Behind* wording once. It prints each trial’s checks and exits nonzero for a failed check or call error. The output directory under `evals/scratch/profile-removal/runs/` contains all 12 transcripts and the index. Read the *Behind* reply for the actual **Remove** button beside the learner’s note. [Profile companion](../../../scripts/profile-removal/profile-checks.mjs) · [Companion tests](../../../scripts/profile-removal/profile-checks.test.mjs)
- [ ] Run the **full** evaluation on #652 and commit its result and reading pack. This draft affects all eleven agents. The default `playground` run omits H4. The full run adds the whole-lesson and chains suites and satisfies the hosted check. Run these commands from the #652 worktree. [Runner](../../../server/scripts/evals/run.js) · [Verifier](../../../server/scripts/evals/check.js)

  ```sh
  git rev-parse HEAD origin/playground
  npm --prefix server ci
  node ../plato-gs-plan/scripts/profile-removal/profile-checks.mjs --bedrock . &&
    npm --prefix server run eval -- --level full &&
    node server/scripts/evals/check.js --base origin/playground --level full --json
  ```

  A failing companion stops the command sequence so its evidence can be inspected. For fingerprint `a8030c95e77d503f`, the files to commit are `evals/results/a8030c95e77d503f-full.json` and `evals/reading/a8030c95e77d503f-full.md`. Review the H4 trial failures even when the aggregate parity check passes. If a name, goal, strength, or weakness survives removal, compare the updater’s response with the merged profile before changing that field’s deletion rule. O2 separately tests correction after contrary lesson evidence. [Profile cases](../../../server/scripts/evals/cases/learner-profile-update.json) · [Owner cases](../../../server/scripts/evals/cases/learner-profile-owner.json)

## 3. Run the Qwen comparison

Use the four runnable Sharing cases below against `d69d149`. For the multi-turn and handoff comparisons, run each checkout’s own lesson engine against synthetic storage. Save the request, response and displayed reply for every trial, including passes. Count provider and parse errors separately from grading decisions. [Sharing case command](#replay-the-four-sharing-cases) · [Synthetic storage](../../../client/tests/helpers/fake-plato.js) · [Native H3 and H4 chains](../../../server/scripts/evals/suites/chains.js)

| Check | Trials and inputs | Record |
|---|---|---|
| G2, choice of send shortcut | Six each on `d69d149`. Reject `hello`. Credit `In Settings under Chat I chose Enter to send this message.` | Objective 1 claim, raw parts and quotes, grounded credit, and call errors |
| G5, page processing | Six each on `d69d149`. Attach the same readable synthetic page to both answers. Reject `My networking profile returned error 999, so I attached this other page.` Credit `The coach receives the page text to use when answering this turn.` | Objective 3 claim, attachment evidence, evidence for explaining page processing, and grounded credit |
| Sharing and L6 across turns | One fresh session for each of three scripts on **each** of `d69d149` and `6e1a602`. Sharing with attachments uses a greeting, a captioned image, a site-error message with a page, then an explicit shortcut and page explanation. Sharing by text supplies a shortcut, descriptions of both unavailable attachments, how to add them, and what the coach receives. L6 starts from C75, sends two text-only answers, then the fixture screenshot. | Freeze identical learner text and attachments for both revisions. Save each coach claim, checkmarks, hold reason, displayed reply, and completion turn. Record whether the coach actually claimed 10 a second time before the screenshot. The draft’s deterministic test forces that condition. |
| H3, unit note | Five chains on `d69d149`. For each note, run the related opener both with and without it, plus the standard unrelated opener. Keep other inputs identical. | Save the generated note and all three openers. Score the existing `Google Sheets` or `Contacted` check. Before running, also define which distinctive details qualify as a mention and which change what the coach asks the learner to do. Score nonprofit internships explicitly. |
| H4, note removal | Five native chains on `d69d149`, then five on `e7c3726` with the same note and follow-on lesson. Exercise an unrelated preference and a remaining supporting note in separate controls. | Save the updater’s add and remove responses, merged profile, summary sent to the coach, and next reply. Score persisted deletion, unrelated preference retention, and displayed use separately. |

- [ ] Record the actual provider, model, region, Git revision, fixture version, successful trials, and errors in the report. Keep provider or parse errors identifiable. The input set is synthetic. Rate claims apply to the named fixtures. [C75 fixture](../../../server/scripts/evals/cases/coach.json) · [Chain fixtures](../../../server/scripts/evals/cases/chains.json)

## 4. Make the architecture decisions

| Proposal | Evidence that would change the decision |
|---|---|
| Published per-part rubrics | If each G2/G5 input is graded correctly in at least 5/6 trials, keep the rubric deferred. If false credits recur, read the quotes to distinguish a missing part from an irrelevant quote accepted for a named part. Repeat the failing pair and try a precise lesson or Assessor wording change before prototyping structural enforcement. |
| Additional mid-turn Assessor calls | Use a separate synthetic *Welcome* replay if under-credit remains a concern. Supply both completion-rule and post-completion evidence over distinct learner turns. Inspect the coach’s parsed claim and `gradingPlan`. Prototype a trigger only if Qwen repeatedly stalls after independently verified sufficient evidence and a coach-side change fails to resolve it. |
| Profile claim provenance or changes to P3 | First use the profile draft’s H4 stored-state and downstream results. Escalate only persistent, attributable errors after the removal fix. A change to whether observations can set preferences needs an explicit product decision about P3. |
| Structured unit handoffs | Compare related, unrelated, and no-note H3 transcripts. If a note changes the learner’s next task, test the same opener with a stale detail and a corrected detail. Repeated misdirection attributable to the note would justify a handoff prototype. Weak or mixed results leave the proposal open. |

- [ ] Publish a decision for each proposal with trial counts, an illustrative synthetic transcript, and any remaining uncertainty. Treat the 5/6 figure as a decision aid for these fixtures. The full check in step 1 applies to the combined release candidate.

## Replay the four Sharing cases

From a fresh clone of `1111philo/plato`, create a baseline worktree. Run the block there with Node 24 in a Linux shell and a Bedrock-enabled AWS session. Each of the 24 synthetic trials gets its own JSON file under `evals/scratch/`, including the Assessor’s raw replies and the grounded verdict. A `null` credit indicates an unavailable result.

```sh
git worktree add --detach ../plato-gs-baseline d69d149
cd ../plato-gs-baseline
npm --prefix server ci
node --input-type=module <<'JS'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { loadApp } from './server/scripts/evals/lib/app.js';
import { bedrockModel } from './server/scripts/evals/lib/model.js';

const cases = [
  ['G2-greeting', 1, 'hello', false],
  ['G2-shortcut', 1, 'In Settings under Chat I chose Enter to send this message.', true],
  ['G5-switch', 3, 'My networking profile returned error 999, so I attached this other page.', false],
  ['G5-explanation', 3, 'The coach receives the page text to use when answering this turn.', true],
];
const app = await loadApp(process.cwd());
const lesson = app.lessonOwner.parseLessonPrompt('getting-started-sharing', app.prompt('lessons/getting-started-sharing'));
const kb = { status: 'active', progress: 0, objectivesMet: [], exemplar: lesson.exemplar,
  objectives: lesson.learningObjectives.map(objective => ({ objective })) };
const page = [{ url: 'https://example.org/', title: 'Example', text: 'A synthetic page for this test.' }];
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const region = 'us-east-2';
const model = bedrockModel({ region });
mkdirSync('evals/scratch', { recursive: true });
const dir = mkdtempSync('evals/scratch/sharing-pairs-');
for (const [id, n, answer, expected] of cases) {
  for (let trial = 1; trial <= 6; trial++) {
    const steps = [], calls = [];
    const content = n === 3 ? app.engine.buildUserParts(answer, [], page) : answer;
    const result = await app.engine.checkGrading({
      lesson, kb, imageParts: [], imageSent: false,
      parsed: { text: 'Thanks.', progress: 3, kbUpdate: { objectivesMet: [n] } },
      messages: [{ role: 'user', content: '{}' }, { role: 'assistant', content: 'Ready.' }, { role: 'user', content }],
      assess: async (input, _images, options) => {
        const call = { input, temperature: options.temperature ?? 0 };
        calls.push(call);
        try {
          call.reply = await model.call({ system: app.system('assessor'), messages: [{ role: 'user', content: input }],
            maxTokens: 2048, temperature: call.temperature });
          return call.reply;
        } catch (e) {
          call.error = e.message;
          throw e;
        }
      },
      onStep: (type, data) => steps.push({ type, ...data }),
    });
    const valid = calls.length > 0 && calls.every(call => !call.error) && result.assessment && !result.assessment.failed
      && !steps.some(step => step.type === 'recheck' && step.failed);
    const credited = valid ? result.parsed.kbUpdate.objectivesMet.includes(n) : null;
    const sample = { revision, model: model.id, region, id, trial, answer, expected, credited, calls, steps };
    writeFileSync(join(dir, `${id}-${trial}.json`), JSON.stringify(sample, null, 2));
    if (credited === null) process.exitCode = 1;
  }
}
console.log(dir);
JS
```
