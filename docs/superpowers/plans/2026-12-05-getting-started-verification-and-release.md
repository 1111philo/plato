# Getting Started verification and release plan

**Goal.** Verify the grading and profile fixes on plato’s production model, determine whether the observed errors warrant architecture changes, and attach passing evidence to the exact code proposed for release.

The combined candidate `7097d65` already passed 671 client tests, 1,013 server tests, 157 mock-provider browser tests, and the 12 scripted profile checks. The original exports establish two instances of incorrect grading and show that later Coach inputs included the notes. The live work below measures recurrence and influence. [Combined candidate](https://github.com/henryperkins/plato/commit/7097d65dd3acf1681dce171ae94d5265c7e76852) · [Original fixtures and decision criteria](2026-12-04-getting-started-follow-up.md)

## 1. Make the comparison reproducible without credentials

**Owner:** evaluation tooling contributor on [draft #651](https://github.com/1111philo/plato/pull/651). This can start immediately, alongside arranging the runner in step 2.

- [ ] Promote the existing local `evals/scratch/qwen-getting-started-comparison/` sources to `scripts/qwen-getting-started-comparison/` on #651. Include `run.mjs`, `fixtures.mjs`, `multi-child.mjs`, `runtime.mjs`, `records.mjs`, `records.test.mjs`, `scripted.mjs`, `summarize.mjs`, and the README. Keep generated trials in ignored `evals/scratch/`. Update the repo-root defaults in the runner and its tests, the output-directory default, and the README’s ZIP and companion paths. Retain the predeclared H3 scoring rubric.
- [ ] From a fresh clone, use the worktree setup in the [original plan](2026-12-04-getting-started-follow-up.md). In the #651 worktree run the following after installing the profile checkout’s server dependencies. Use Node 24 and a new output directory for this rehearsal.

```sh
npm --prefix ../plato-gs-profile/server ci
PLATO_TEST_ROOT=../plato-gs-profile node --test \
  scripts/qwen-getting-started-comparison/records.test.mjs \
  scripts/profile-removal/profile-checks.test.mjs
node scripts/qwen-getting-started-comparison/run.mjs --mode scripted --lane all \
  --main ../plato-gs-baseline --draft ../plato-gs-grading --profile ../plato-gs-profile \
  --out evals/scratch/gs-scripted-rehearsal
```

- [ ] Read the manifest and results. The baseline, grading and profile revisions must be `d69d149`, `6e1a602` and `e7c3726`, respectively. Confirm all **55** planned records exist, with zero missing trials and zero execution errors. Inspect the expected scripted grading, screenshot-hold and removal outcomes. A zero exit status alone also permits an incorrect model decision. Commit the reviewed tooling and README to #651.

## 2. Run the live evaluations on their own commits

**Owner:** an operator with Node 24, a native Linux or WSL checkout with LF line endings, and authorized Bedrock Converse access in `us-east-2`. The app trials use `qwen.qwen3-vl-235b-a22b`. The official evaluation also uses an independent judge for applicable checks. This checkout has no Bedrock-enabled runner. GitHub’s `agent-evals` job reads committed evidence. [Evaluation workflow](../../../.github/workflows/agent-evals.yml) · [Judge model](../../../server/scripts/evals/lib/judge.js)

- [ ] Fetch upstream `main`, `playground` and the PR heads. Fetch `fix/profile-feedback-followup`, `fix/profile-preference-removal` and `test/getting-started-combined-followups` from the fork. Use a clean worktree per revision. Export `AWS_REGION=us-east-2`, install server dependencies in each worktree, and record the revision, base and model. Run official evaluations sequentially when worktrees share a parent directory because the harness reuses a baseline worktree there. [Fork branches](https://github.com/henryperkins/plato/branches)
- [ ] Run each row below. On **both profile heads**, first run `node "$PLAN/scripts/profile-removal/profile-checks.mjs" --bedrock .` from the target worktree, with `PLAN` set to the absolute #651 checkout. Read all five H4 removals, six P3 Coach-observation controls and the single *Behind* reply. Check the removal response, stored fields and summary, what the next Coach says, and whether *Behind* names the **Remove** button beside the note. If the companion fails, retain its index and transcripts, identify the failed check or call, and pause that candidate’s full run until reviewed. The other branch evaluations can proceed.

| Candidate | Revision | Evaluation after any companion checks | Expected fingerprint |
|---|---|---|---|
| [Profile #652](https://github.com/1111philo/plato/pull/652) | `e7c3726` | Unfiltered `full`, including H4 | `a8030c95e77d503f` |
| [Stacked profile fix](https://github.com/henryperkins/plato/pull/1) | `5c68a29` | Unfiltered `full`, compare retained and retracted claims with #652 | `d3a9075130994012` |
| [Grading #650](https://github.com/1111philo/plato/pull/650) | `6e1a602` | `moments`, four affected agents | `1e9c22320bc03e1e` |
| [Sync and trace #657](https://github.com/1111philo/plato/pull/657) | `eff7319` | `moments`, five affected agents | `f05ad94ef93ba8e1` |

- [ ] For `moments`, run `npm --prefix server run eval -- --affected --base origin/playground --level moments`. For `full`, run `npm --prefix server run eval -- --level full`. Read both `evals/results/<fingerprint>-<level>.json` and `evals/reading/<fingerprint>-<level>.md`. Check the provider, judge coverage and number of scored trials wherever the judge was expected. Record any unavailable verdicts. Verify upstream-targeted results with `node server/scripts/evals/check.js --base origin/playground --level <level> --json`. For the stacked row use `--base fork/fix/profile-preference-removal --level full`, with `fork` pointing to `henryperkins/plato`.
- [ ] Commit each reviewed artifact pair to the branch that produced it. Record the verdict, including any failed cases, and confirm the upstream hosted check. The fork’s Actions jobs were blocked before startup by a billing lock. Merging the stacked PR would advance the branch backing #652, so finish the pinned comparison first. The fork owner can restore CI, or, once #652 lands, the maintainer can submit the follow-up as a separate upstream draft against `playground`. Verify the chosen integration head.

## 3. Measure grading recurrence and note influence

**Owner:** evaluation operator, then a reviewer of the transcripts. This work can run independently of the four branch gates once step 1 and Bedrock access are ready.

- [ ] Repeat the step 1 comparison command with `--mode bedrock --region us-east-2` and a fresh `--out evals/scratch/gs-qwen-comparison`. Keep all three explicit worktrees and default trial counts. Retain the manifest, every per-trial transcript, previous attempts, `results.json` and `report.md`. Resume an interruption in the same directory only when the manifest matches. Report provider and parse errors separately from model decisions.
- [ ] Review **24 G2/G5 trials** on the baseline, six per input. Compare the greeting with an explicit send-key choice, and the attachment-error explanation with an explanation of page processing. Match each credited objective to the learner’s quoted evidence.
- [ ] Review **six multi-turn sessions** across baseline and #650. Use identical scripts for *Sharing* with attachments, *Sharing* by text, and L6. Record objectives, holds, displayed replies, completion turns, and whether L6 actually produced a second claim of 10 before the screenshot.
- [ ] Review **five H3 comparisons** on the baseline. For every generated note, read the related opener with and without the note and the unrelated opener. Score mentions and changes to the learner’s next task separately, including nonprofit internships. Review **ten native H4 trials** across baseline and #652 and **ten controls** on #652 for an unrelated preference and a remaining supporting note. Score stored deletion, retained evidence and subsequent Coach use separately.

## 4. Decide which architecture changes the evidence supports

**Owner:** product and engineering reviewers. Publish one decision per row on #651 with the fixture, counts, one illustrative synthetic transcript, and any remaining uncertainty. Keep the 45 Terra comparison trials identified by model.

| Proposal | Decision rule |
|---|---|
| Per-part rubrics | Defer if each G2/G5 input is graded correctly in at least 5 of 6 trials. If false credit recurs, inspect which part and quote earned credit. Repeat the failing pair with a focused wording change before prototyping structured enforcement. |
| Extra Assessor calls | If under-credit persists, replay *Welcome* with sufficient evidence across separate turns. Inspect the Coach claim and grading plan. Prototype another call only if the stall recurs and a Coach-side fix fails. |
| Profile provenance | Compare the updater’s reply, stored profile, summary and next Coach reply on both profile heads. Consider provenance if a misattributed claim still survives the follow-up. A change to whether Coach observations may set preferences needs a product decision informed by P3. |
| Structured unit handoffs | If the H3 note changes the actual task, repeat that opener with a stale detail and a corrected detail. Prototype a structured handoff if the note repeatedly directs the learner to the wrong work. |

## 5. Verify the release commit

**Owner:** release maintainer. Branch verification and transcript review supply the evidence for choosing what ships.

- [ ] Confirm the chosen commit contains the accepted grading, profile and sync fixes. The December 5 combined candidate is `7097d65` on the fork’s `test/getting-started-combined-followups` branch, fingerprint `6bedd6560b4d2c71`. If integration changes the code, record the new commit and fingerprint and verify that candidate.
- [ ] Run `npm --prefix server run eval -- --level full` on the exact candidate. Read the whole-lesson and chain results, commit the result JSON and reading pack, and run `node server/scripts/evals/check.js --base origin/main --level full --json`. Confirm `ok: true`, the expected fingerprint, and passing hosted checks on the release PR. Record unresolved findings in the release decision.
- [ ] Leave readiness and merge to the maintainer’s explicit release decision. Merging to `main` deploys to production. [Release automation](../../AUTOMATION.md)
