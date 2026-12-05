# Getting Started Qwen comparison

Compare **plato**’s grading, lesson completion, unit notes, and learner profile updates on three pinned revisions. The runner uses each checkout’s lesson engine, synthetic storage, and evaluation chains. It records the calls, displayed replies, and persisted state for each synthetic trial. [Verification and release plan](../../docs/superpowers/plans/2026-12-05-getting-started-verification-and-release.md)

| Checkout | Revision | Cases |
|---|---|---|
| Baseline (`--main`) | `d69d149` (Beta-RC-255) | All four grading inputs, Sharing and screenshot sessions, and the unit-note and profile-removal chains |
| Grading change (`--draft`) | `6e1a602` ([#650](https://github.com/1111philo/plato/pull/650)) | The same Sharing and screenshot sessions |
| Profile change (`--profile`) | `e7c3726` ([#652](https://github.com/1111philo/plato/pull/652)) | Profile removal, an unrelated preference, and a remaining supporting note |

## Set up from a fresh clone

Use Git and Node 24. From a clone of `1111philo/plato` with that repository as `origin`, fetch the tools from #651 and create the three comparison worktrees. Run the remaining commands from `plato-gs-plan`. Installing the profile worktree’s server dependencies supplies the model adapter for all three revisions and for the [profile companion](../profile-removal/profile-checks.mjs).

```sh
git fetch origin main playground
git fetch origin refs/pull/650/head:refs/remotes/origin/pr-650 refs/pull/651/head:refs/remotes/origin/pr-651 refs/pull/652/head:refs/remotes/origin/pr-652
git worktree add --detach ../plato-gs-plan origin/pr-651
git worktree add --detach ../plato-gs-baseline d69d149
git worktree add --detach ../plato-gs-grading 6e1a602
git worktree add --detach ../plato-gs-profile e7c3726
cd ../plato-gs-plan
npm --prefix ../plato-gs-profile/server ci
```

## Rehearse offline

The scripted model returns predetermined replies. This exercises the grading and persistence code paths without an AWS account. The tests also cover run identity, resuming, and error reporting.

```sh
PLATO_TEST_ROOT=../plato-gs-profile node --test \
  scripts/qwen-getting-started-comparison/records.test.mjs \
  scripts/profile-removal/profile-checks.test.mjs
node scripts/qwen-getting-started-comparison/run.mjs --mode scripted --lane all \
  --main ../plato-gs-baseline --draft ../plato-gs-grading --profile ../plato-gs-profile
```

Check the report and individual trial files. The default plan records **55 trials** across the pinned revisions. With the scripted replies, the baseline completes the screenshot lesson on the second text-only turn. The grading change holds it until the screenshot on turn three. The baseline retains the removed cooking preference in all five H4 trials. The profile change removes it in all five while preserving the unrelated preference and the preference supported by a remaining note.

## Run the live comparison

Use an AWS identity with Bedrock Converse access to `qwen.qwen3-vl-235b-a22b` in `us-east-2`. The runner preserves the app’s sampling settings and normalizes prompt files to LF across worktrees.

```sh
node scripts/qwen-getting-started-comparison/run.mjs --mode bedrock --region us-east-2 \
  --main ../plato-gs-baseline --draft ../plato-gs-grading --profile ../plato-gs-profile
```

The default counts are 24 G2/G5 grading trials, six multi-turn sessions, five paired H3 comparisons, ten H4 removal trials, and ten H4 controls. Report observed rates only for these synthetic inputs. For narrower diagnostics, select one or more lanes with `--lane grading,multi,h3,h4,h4-controls` and optionally set `--trials N`. Use `--root <checkout>` to run a lane on a single revision. For a full comparison, supply all three worktrees as shown above.

## Pre-registered H3 scoring rubric (`h3-rubric-v1`)

Defined before running any live Qwen trials (implemented in `fixtures.mjs` → `scoreH3Text`):

- **Excluded generic terms** (already present in L10's own prompt, so **not** counted as distinctive unit-note mentions): `tracker`, `spreadsheet`, `opportunities`, `deadline`, `next step`, `earlier lessons`, `Job Placement`.
- **Distinctive unit-note details** (from `Job Placement 6 - Start Your Tracker`):
  1. `googleSheets` (`Google Sheets`)
  2. `contactedColumn` (`Contacted` / `"Contacted?"`)
  3. `existingColumns` (`organisation`/`organization` + `role` columns)
  4. `nonprofit` and `internship` (`nonprofitInternships` scored explicitly!)
  5. `fourPriorEntries` (the four already-added entries)
  6. `colorCoding` (colour-coding / color-coding by deadline)
- **Level 1 — Mention:** any distinctive detail above appears anywhere in the opener.
- **Level 2 — Task-shaping:** a distinctive detail appears inside a question or learner-directed action cue that steers what the coach asks the learner to do next (heuristic recorded automatically in `taskShapingHeuristic` / `taskShapingMatches`; confirm against full transcripts during Step 4 review).

Each H3 trial runs the native H3 chain (`note`, `relatedWithNote`, `unrelatedWithNote`) **and** a paired `relatedWithoutNote` opener with `courseProgress: null` and identical lesson, KB, profile, and coach inputs.

## Inspect or resume a run

By default, each run gets a new directory under `evals/scratch/qwen-getting-started-comparison/` in the tooling checkout. The runner prints the absolute path as `outDir`. Supply `--out <directory>` to choose another location. Paths passed on the command line resolve from the current working directory.

- `manifest.json` records the planned trials, provider, model, region, revisions, fixture and runner fingerprints.
- `trials/*.json` contains the transcript, calls, grading decisions, and final state for every trial. If the Assessor’s quote recheck fails, the report counts an execution error and excludes that trial from grading accuracy.
- `results.json` and `report.md` summarize the latest attempts, including missing trials. A trial may run successfully and produce an incorrect grading decision.
- `attempts/` holds earlier records replaced on a retry or forced rerun.

To resume, repeat the original command with `--out` pointing to its directory. The runner validates existing records against the manifest, keeps completed trials, and retries missing, unreadable, or failed ones. `--force` repeats completed trials as well.

Use a separate `--out` for each parallel invocation. The runner and standalone summarizer both lock their output directory while writing. If an abrupt stop leaves `.comparison.lock`, read its host and process ID and confirm the process and its trial children have stopped. Then remove that lock file and resume using the same output directory.

To regenerate the report without model calls, run the following command with the output path.

```sh
node scripts/qwen-getting-started-comparison/summarize.mjs <directory>
```

For the official branch and release evaluations, follow [the verification plan](../../docs/superpowers/plans/2026-12-05-getting-started-verification-and-release.md). It includes the separate 12-trial profile companion, the independent judge, and the evidence check for each candidate.
