# **plato** Automation — CI/CD & agentic workflows

How **plato**'s GitHub Actions ecosystem works: the agentic workflows (pilot,
intake, review, revise), the data-loss alarm, deploy dispatch, branch
protection, and versioning. For the *error-reporting* side of monitoring (tiers,
how to add a detector), see [`OBSERVABILITY.md`](OBSERVABILITY.md) — this doc
does not repeat it.

## Claude workflow auth (Bedrock OIDC)

`pilot.yml`, `code-review.yml`, `issue-intake.yml`, and `revise.yml` all use
**AWS Bedrock via OIDC**. Each job has `id-token: write`, runs
`aws-actions/configure-aws-credentials@v4` to assume
`${{ secrets.AWS_BEDROCK_ROLE_ARN }}` in `us-east-2`, then passes
`use_bedrock: "true"` to `anthropics/claude-code-action@v1`. Models are pinned
via `--model` in `claude_args` to Bedrock cross-region inference profiles:
`us.anthropic.claude-sonnet-4-5-20250929-v1:0` for review/pilot,
`us.anthropic.claude-haiku-4-5-20251001-v1:0` for intake/revise. The role is
`arn:aws:iam::380610849750:role/plato-gha-bedrock-agents` (the dase account,
same as prod **plato**), trusted for `pull_request` and `main` only and allowed only
these two models. Each workflow sets its own `role-session-name`
(`plato-<workflow>`), so Bedrock invocation logs and CloudTrail show which
workflow spent what. These calls count toward the Agentic Development budget. Bedrock cross-region inference profiles route across
us-east-1/us-east-2/us-west-2, so model access must be granted in all three
regions on the role's account. No `ANTHROPIC_API_KEY` or
`CLAUDE_CODE_OAUTH_TOKEN` secrets are used.

> A PR that modifies a `claude-code-action` workflow file fails that workflow's
> own validation — it requires an admin-bypass merge.

## plato-pilot (`pilot.yml`)

> **Off since 2026-12-21.** `plato-pilot` and `plato-pilot-revise` are disabled
> in the repo's Actions settings (Blake: people decide how to triage, nothing
> writes code from an issue automatically). Issue intake labels clear issues
> `ready-for-review` instead of `ready-for-pilot`, so even re-enabled, the pilot
> would find nothing to pick up until its picking order is pointed at a label
> again. The description below is how it worked when it was on.

Runs weekday mornings (ET). A once-weekday fix-proposer — **not** a monitor (the
monitor is log-watch, below). Per run, it reads `/tmp/pilot-report.md` (KPIs,
error codes, open pilot PRs as a **blocklist of issues with an open PR**, pilot
merge-rate track record, tier-classified `ready-for-pilot` issues with each
issue's author surfaced as `(by @login)` or `_(self-filed)_`), then picks ONE
signal or SKIPs.

**Severity interrupt** (evaluated before the picking order): a data-loss-class
server error — `unhandled_error` / 5xx on a `PUT`/`POST` write to `/v1/sync`
(surfaced by the report's Data-loss watch callout) — outranks the entire issue
queue regardless of count. The pilot fixes it or escalates with a loud
`SKIP: ESCALATING …` line, never defers it silently. This exists because a
400 KB write-size bug lost learner conversations for 8 days while the pilot
worked one-line copy issues (#195).

**Strict picking order** (top-down — first match wins, no jumping ahead because
something later looks higher-impact):

1. community-authored `ready-for-pilot` issue (author ≠ `plato-pilot`),
   tier-ranked then oldest-first;
2. self-filed `ready-for-pilot` issue;
3. high-count server error on a learner-facing surface;
4. KPI signal.

Volume is not a tie-breaker against authored issues — a one-line community issue
beats a 50-instance error — **except** a data-loss-class error, which the
severity interrupt lifts above everything.

When the pick is issue-driven, the agent commits with a
`Co-Authored-By: <issue-author> <login@users.noreply.github.com>` trailer so
GitHub credits the issue author. Tiers: 1 (learner experience: exemplars, coach,
profiles) → 5 (DevOps). Every pilot PR body must include a Triage table
(Signal / Source / Tier / Decision / Why) plus a `User impact: low/medium/high`
line.

The blocklist is built from **every open PR** that references an issue via
`Fixes/Closes/Resolves #N`, not just `plato-pilot`-labeled PRs — so a
maintainer-authored PR claiming a `ready-for-pilot` issue blocks the pilot from
racing it (closing the dup-gap that produced #160). A pre-agent step emits the
blocklist to `/tmp/pilot-blocklist.txt`; a post-agent step closes any PR that
references a blocked issue (hard dup-gate). A final step auto-escalates looping
issues: when ≥2 closed-unmerged pilot PRs reference the same `ready-for-pilot`
issue, the step removes the label, adds `needs-info`, and posts a comment asking
the reporter to clarify.

**Anti-goals (never violate):** no hard lesson cutoffs, no pacing directive
tightening, `extendedLessons` is informational only.

> Pilot revision commits can stack: the pilot's "Address review feedback" can
> stack on top without reverting — always check the cumulative diff against base.

## log-watch (`log-watch.yml`)

Runs every 2 hours — **plato**'s **data-loss alarm**, separate from the pilot.
`scripts/log-watch.js` logs into the admin API, reads
`GET /v1/admin/logs?view=groups`, and if any `unhandled_error` group's sample is
a `PUT`/`POST` to `/v1/sync` (a learner-data write failing server-side) it opens
a GitHub issue labelled `data-loss` + `ready-for-review`. Idempotent: while a
`data-loss` issue is open it suppresses duplicates — close the issue once the
failure is fixed. No AWS credentials (the endpoint proxies CloudWatch); uses the
same `PLATO_API_URL` / `PLATO_ADMIN_EMAIL` / `PLATO_ADMIN_PASSWORD` secrets as
the pilot. Exists because a write-size bug lost learner conversations for 8 days
unnoticed (#195). See [`OBSERVABILITY.md`](OBSERVABILITY.md) for the tier model
and how to add a detector.

## agent-health (`agent-health.yml`)

Runs weekly (Mondays 14:17 UTC) and on demand. `scripts/agent-health.js` reads
the **public** `GET /v1/health/agents` (rates over the last 7 and 30 days, no
counts; see [Agent health](OBSERVABILITY.md#agent-health-tier-b-rates)),
compares the 7-day rates with `server/src/lib/agent-health-thresholds.json`, and keeps
**one** open issue labelled `agent-health`: opened when a rate is past its
threshold, its body updated (plus a comment) while one stays past, closed with
a comment when every rate is back within. Each issue says what is measured,
over what window, from which model and release, and why each threshold is
what it is, and warns that the fix may be the **metric, the threshold or the
evaluations** rather than **plato**. It is not labelled `ready-for-review` by the script: a
person decides first. No AWS credentials and no sign-in; it uses the
`PLATO_API_URL` secret. `DRY_RUN=1 PLATO_API_URL=… node scripts/agent-health.js`
prints the issue without touching GitHub.

## Issue forms (`issue-template-check.yml`)

GitHub applies the issue forms (`.github/ISSUE_TEMPLATE/`) only on github.com's
**New issue** page. An issue opened through the API or `gh issue create`, for
example by someone's agent, can skip them; `blank_issues_enabled: false` only
hides the blank option in the chooser. There's no GitHub setting that enforces
forms.

`issue-template-check.yml` runs when an issue is opened, edited or reopened by
someone who isn't on the team (no triage, write, maintain or admin role on the
repo, looked up through the collaborator-permission API; bots are skipped). `.github/scripts/check-issue-template.mjs`
compares the body with the forms: it follows one when every required field
appears as a `### <label>` heading with an answer (not empty, not `_No response_`).
If not, the workflow adds the `needs-template` label and posts one note naming
the closest form and its missing sections. It never closes the issue, and it
removes the label when an edit fixes the body. No AI is involved. Tests:
`server/tests/scripts/issue-template-check.test.js`.

The bug report requires a **Page address**: the full URL from the browser, so a
report says which **plato** it came from (plato.courses, playground, or another
install).

Issue intake already ignores issues from people who aren't maintainers, so the
label doesn't change what the intake agent does.

## QA reports (`qa-report-type.yml`, `qa-issue-slack.yml`)

The **QA report** form (`.github/ISSUE_TEMPLATE/qa_report.yml`) adds the `qa`
label and starts with one required question, **What is this?**: Something's
broken (a bug), An idea (a feature request), or Logging a test session (nothing
to fix). A line at the top asks for one finding per report. The rest runs from
most to least important: which lesson, which **plato** (production, playground,
another install) and where in it, the tester's use case, what happened, what was
expected (for a bug), an optional Data Trace, whether lesson content could fix
it, screenshots, an optional page address, device and browser. Forms can't show
fields conditionally, so each description covers all three answers. There is no
Steps to reproduce and no title prefix.

When a QA report opens, `qa-report-type.yml` reads the first answer (with
`.github/scripts/qa-report-type.mjs`, which recognizes only the form's own
options, under the first "What is this?" heading, so a heading pasted further
down can't change it): a bug gets the **Bug** issue type and an idea gets
**Feature**, and both are then triaged like any other issue; a session log gets
a "Logged, thanks." comment and is closed as completed, so it stays searchable
under `label:qa` without sitting open. Issue types are an organization feature:
if setting one fails, or GitHub answers without applying it (the workflow checks
the type it gets back), the report stays open and the run says so. A session log
is closed even if its comment fails; if closing fails, the run fails. Issue
intake skips a session log when it opens (there's nothing to triage); a reopened
one goes through intake like any issue. No AI.

One finding per report, so each comment also carries a **File another from this
session** link (`.github/scripts/qa-another-link.mjs`): the QA form, prefilled
by field id with this report's lesson, which **plato**, where, use case, device
and browser. What happened, traces and screenshots are never carried over.

When an issue gets the `qa` label, `qa-issue-slack.yml` posts every report,
session logs included, to #ai-leaders-qatesting through the
`SLACK_QA_WEBHOOK_URL` secret (a Slack incoming webhook): what it is (🐞 Bug, 💡
Idea or 📝 Session) and the lesson in the header, then the title and link, where
(**plato** and area), use case, page, device, reporter and what happened, built
by `.github/scripts/qa-slack-message.mjs` from the form's sections and escaped
for Slack. No secret, no post: the job exits cleanly. No AI.

Like every `issues` workflow, both run from the default branch, so they start
working once they reach `main`. Tests:
`server/tests/scripts/qa-report-type.test.js`, `qa-slack-message.test.js`,
`qa-workflows.test.js` (runs both workflows' scripts against a fake `gh`,
failures included) and the QA cases in `issue-template-check.test.js`.

## Issue intake (`issue-intake.yml` + `issue-intake-sweep.yml`)

`issue-intake.yml` runs on every newly opened issue and classifies it as either
`ready-for-review` or `needs-info` (or `needs-decomposition`, or closes spam).
`ready-for-review` only says the issue is clear enough to act on: **a person on
the team decides what happens next**, and nothing picks it up automatically.
(Before 2026-12-21 the label was `ready-for-pilot` and fed plato-pilot.) To
qualify, the issue
must name something concrete: an exact string/copy change, a specific error
message or screenshot, or a named component plus observed-vs-expected behavior.
Vague reports go to `needs-info` with ≤3 clarifying questions — a false-positive
`needs-info` is cheap, a false-positive `ready-for-review` sends people work they
can't act on.
Non-bug issues get no label, no comment. Idempotent via the labels.

**Maintainers only.** The agent only reads issues and replies whose authors
have **write, maintain or admin** on the repo (the same bar
claude-code-action holds the actor to; triage isn't enough). The first step
looks each author's role up (`repos/…/collaborators/<login>/permission`); for
the sweep and rescan's bot dispatches it also looks up the issue's newest
non-bot reply. It doesn't read the event's `author_association`: for a member
whose org membership is private, GitHub reports `CONTRIBUTOR` there, and until
2026-12-21 that skipped every maintainer's issue. Intake's labels and comments
steer what the team works on, so text from outside the project must not be
able to steer them by prompt injection. Issues from anyone
else get no automatic triage; a maintainer can
run the workflow by hand (`gh workflow run issue-intake.yml -f
issue_number=<n>`) or label it themselves. A QA session log (the QA report
form's "Logging a test session" answer) is skipped when it opens, since
`qa-report-type.yml` closes it; a reopen still runs intake. The workflow's
actions are pinned to commit SHAs.

**Backstop:** `issue-intake-sweep.yml` runs every 6 hours. If an on-open intake
run *fails* (e.g. a transient `claude-code-action` internal error, which is what
left #193 un-triaged and invisible to the pilot), the issue keeps no intake label
and falls silent. `scripts/intake-sweep.js` finds open, human-authored,
label-less issues older than an hour and re-dispatches `issue-intake.yml` on each
via its `workflow_dispatch` input; self-healing, since a successful re-run adds
the label and drops the issue from the next sweep.

The sweep's re-dispatch runs as the `github-actions[bot]` actor, so
`issue-intake.yml` must keep `github-actions` in `allowed_bots` — otherwise
`claude-code-action` rejects every retry as a "non-human actor" and the backstop
becomes a silent no-op (this is also the only path that triages issues from
reporters without repo write access, whose on-open run `claude-code-action`
blocks by design).

## Auto code review (`code-review.yml`)

Runs on every PR (opened + synchronize) and posts a review as `claude[bot]`,
docs-only PRs included: it has no paths filter, because `review` is a required
check and a PR it skipped could never merge (#640 sat blocked that way).
Reviews are per-commit idempotent: the guard step queries existing reviews and
skips when a `claude[bot]` review already exists for the current head sha. New
commits (different sha) — including `revise.yml`'s fixup pushes — still get
reviewed. The job still completes when skipped so the required `review` status
check is satisfied. The reviewer prompt instructs the agent to submit exactly
ONE `gh pr review` call. Reviewers must call out live-user impact explicitly and
end every review body with a one-line `User impact:` summary — because merges
auto-deploy to prod, the review is the last human-free checkpoint. The
review context (PR metadata, diff, changed files, test output) and the prompt
are written to `.review/` inside the checkout: the reviewer's Read tool is
limited to the working directory, and a context file in `/tmp` was denied,
so some runs quit after a few turns without reviewing. If the first attempt
posts nothing, the job runs the reviewer once more, and a final verify step
fails the job if there's still no review for the head commit. Only one automated reviewer should be active at a time; if the hosted
Claude GitHub App is also installed with auto-review enabled, disable it there to
prevent duplicate reviews.

## Tests, lint, and accessibility (`test.yml`, `lint.yml`, `a11y.yml`)

Run on every PR (drafts included) and on pushes to `main` / `playground`, on
Node 24 to match the Lambda runtime.
- **`test.yml`**: `npm test` for client and server. The server job fetches
  the `Beta-RC-232` tag for the upgrade gate
  (`server/tests/migrations/upgrade-from-rc232.test.js`).
- **`lint.yml`**: ESLint for both.
- **`a11y.yml`**: the Playwright + axe suite in `e2e/` against a fresh
  `dev-sqlite` with `AI_PROVIDER=mock`. It fails on any serious or critical
  WCAG 2.1 A/AA violation on any page or dialog, or a broken keyboard flow.
  On failure the Playwright report is uploaded as an artifact.

## Agent evaluations (`agent-evals.yml`, `.githooks/pre-push`)

The tests in `docs/AGENT_EVALS.md` run against the real model (Bedrock, us-east-2). Built in `server/scripts/evals/`; see its README.

**They run automatically, on the developer's machine.** `npm install` in `server/` sets `core.hooksPath` to `.githooks/`. The pre-push hook:
- works out whether the push changes anything the evaluations cover (the coverage map, `server/scripts/evals/lib/watch.js`: prompts, prompt assembly, the orchestrator, the lesson engine and assessment, authoring and profile code, constants, `converse.js`, `ai-provider.js`, the harness);
- if it does and there are no passing results for the commit, runs the affected agents (every agent, at full level, when pushing `playground`), commits the results to `evals/`, and asks for a second push;
- stops the push on a failure.

It uses the developer's AWS login. `EVAL_SKIP=1 git push` skips it once.

**The check, `agent-evals.yml`, on every PR, never calls the model.**
- It recomputes the version fingerprint (git blob ids of the covered files at the PR's head).
- It fails unless `evals/results/<fingerprint>-<level>.json` exists, passed, and covers the affected agents.
- A PR into `main` needs the full level, every agent.

GitHub Actions can't call the model (`plato-gha-bedrock-agents` allows only two Claude models), so nothing here needed an IAM change. `agent-evals` is a required check on `main` and `playground` (Blake, 2026-11-24; below), so a PR that changes what the evaluations cover can't merge without passing results for its exact version.

## Deploy dispatch & environments

Deploy workflows live only in the private fork (UIC-OSF/plato-deploy),
not in the public repo. Deploys are automated via `repository_dispatch`: pushing
to `main` triggers `.github/workflows/trigger-deploy.yml`, which fires a
`deploy-prod` dispatch to the private fork; pushing to `playground` fires
`deploy-playground`. The private fork's `deploy.yml` / `deploy-playground.yml`
listen for those events, check this repo out at the dispatched SHA, and run SAM
deploy.

**Deploy freeze.** Setting the repository variable `DEPLOY_FREEZE=true` stops
the automatic prod deploy on push to `main` (the workflow logs a warning and
exits). A manual run (`workflow_dispatch`) still deploys, for a deliberate fix
or rollback. Use it around event days (`docs/RUNBOOK_EVENT_DAY.md`).

One-time setup: a `DEPLOY_DISPATCH_TOKEN` secret on this repo (fine-grained PAT
with `contents:write` on the deploy fork). Manual deploy: run `Trigger Deploy`
here via `workflow_dispatch` with a `target` input (`prod` / `playground` /
`both`), or run `Deploy to AWS` / `Deploy to Playground` directly from the
private fork's Actions tab with an optional `ref` input.

- **prod** (`plato` stack) — plato.courses, auto-deploys on push to `main`.
  The retired `learn.ai-leaders.org` hostname now 301s to plato.courses via
  Porkbun URL forwarding (path + query preserved), so old links and invite
  emails still land in the right place.
- **playground** (`plato-playground` stack) — playground.ai-leaders.org,
  auto-deploys on push to `playground`.

### Renaming the deploy fork breaks OIDC

The deploy job assumes `arn:aws:iam::380610849750:role/plato-deploy` via OIDC,
and that role's trust policy matches on the token's `sub` claim. **Renaming the
fork silently breaks every deploy** with `Not authorized to perform
sts:AssumeRoleWithWebIdentity` — the `test` job still passes, so only the deploy
step fails. Update the role's `StringLike` condition on
`token.actions.githubusercontent.com:sub` to match.

Two traps when fixing it:

- **The `sub` may carry immutable numeric IDs, not the repo name** — e.g.
  `repo:UIC-OSF@250423191/plato-deploy@1198593358:ref:refs/heads/main`, not
  `repo:UIC-OSF/plato-deploy:...`. A pattern built from the new *name* won't
  match. Read the actual claim from CloudTrail rather than guessing:
  ```bash
  aws cloudtrail lookup-events --region us-east-2 \
    --lookup-attributes AttributeKey=EventName,AttributeValue=AssumeRoleWithWebIdentity \
    --max-results 5 --output json \
    | python3 -c "import sys,json;[print(json.loads(e['CloudTrailEvent']).get('errorCode','SUCCESS'), (json.loads(e['CloudTrailEvent']).get('requestParameters') or {}).get('subjectFromWebIdentityToken')) for e in json.load(sys.stdin)['Events']]"
  ```
  `GET /repos/{owner}/{repo}/actions/oidc/customization/sub` also reports the
  prefix in use, but CloudTrail shows what the token actually presented.
- **Re-running the failed job doesn't help.** A re-run replays the *original*
  OIDC token, minted before the fix. Fire a fresh `repository_dispatch` instead.

For the full deploy procedure, SSM parameters, and backup layers, see
[`DEPLOY.md`](DEPLOY.md).

## Branch protection

`main` and `playground` are ruleset-protected (Settings → Rules → Rulesets →
"Protect main and playground"): required PR + 1 approving review + passing
`review` status check from the Code Review workflow + passing `agent-evals`
(the agent evaluations' check, `.github/workflows/agent-evals.yml`: it passes
on any PR that doesn't change what the evaluations cover); no force pushes;
no deletion. A PR from a branch without that workflow file never reports
`agent-evals`, so until the harness is on a branch's base, merge with the
admin bypass.

**Bypass mode**: "Pull requests only" — repository admins **cannot push directly**
to protected branches (even for emergencies), but can merge PRs without waiting
for approvals. This enforces the PR workflow while preserving emergency merge
capability.

This ensures every change to production:
- Goes through a PR (no direct pushes)
- Gets code-reviewed by the Bedrock workflow
- Runs the full CI suite (lint, tests, CodeQL)
- Carries passing agent evaluations when it changes a prompt, prompt assembly, the lesson engine or the model

### Emergency hotfix procedure

For urgent production fixes:

1. Create a branch: `git checkout -b hotfix/brief-description`
2. Make your fix and commit
3. Push and open a PR: `gh pr create --title "Hotfix: ..." --body "..."`
4. **Merge immediately** (bypass mode lets you merge without waiting for review)
5. The code review workflow will run post-merge for audit

The ruleset blocks direct pushes but doesn't block merges — you retain emergency
override via the merge button, just not via `git push origin main`.

## Versioning

Version is tag-based (`Beta-RC-X`). On push to main,
`.github/workflows/version-bump.yml` creates the next `Beta-RC-N` git tag +
GitHub release. There's no `version.json` tracked in git — the deploy workflow
generates it from the latest tag before packaging Lambda. Local dev: no
version.json means the admin sidebar hides the version label; that's intentional.
