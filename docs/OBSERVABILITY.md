# Error Reporting & Alerting

How **plato** notices when something is wrong, and the framework for adding new
checks. Read this before adding any new error detection or alert.

## Why this exists

A write-size bug silently lost learner conversations in prod for **8 days**
before anyone noticed (#195). The errors were in the logs the whole time —
nothing was watching the right way. The fixes (#197, #198, #199) closed the
gap. This doc keeps it closed: it gives a **decision framework** so new error
reporting is added deliberately and consistently, not ad hoc.

## The pipeline

Every error flows through the same layers:

1. **`server/src/lib/logger.js`** — emits events keyed by a stable snake_case
   `code` (e.g. `unhandled_error`). `code` is the unit everything else groups
   and counts by. The global `onError` handler in `server/src/index.js` logs
   any uncaught throw as `unhandled_error` with `{ path, method, error }`.
2. **`GET /v1/admin/logs`** — merges the in-process ring buffer with
   CloudWatch and aggregates into `groups` by `code` (count, first/last seen,
   a sample). `server/src/lib/cloudwatch-logs.js` pulls and normalizes the
   CloudWatch side.
3. **Consumers** read that endpoint:
   - **plato-pilot** (`pilot.yml`, once per weekday) — reviews every error
     code in the daily report.
   - **log-watch** (`log-watch.yml`, every 2h) — the *alarm*: raises a
     GitHub issue the moment a critical-class error appears.

No consumer needs AWS credentials — they all read the admin endpoint.

## The three tiers

Not every error deserves the same response. Classify first, then act.

### Tier A — Critical: irrecoverable harm

Learner data is **lost or corrupted** — the user cannot get it back.

- Examples: a failed write to `/v1/sync` (lost conversation or lesson
  progress); a write that corrupts a stored record.
- Treatment: **alarm per occurrence**, fast cadence — even a count of 1 is
  worth a page. Speed matters; the harm compounds every minute it continues.
- Mechanism: a detector in **`scripts/log-watch.js`**.

### Tier B — Degraded: recoverable failure, or a trend

Something failed, but the user can retry or recover — *or* it's a volume
signal rather than a single event.

- Examples: a spike in AI-provider errors (the coach didn't answer — the
  learner retries); login failures climbing; a brand-new error code
  appearing; timeouts trending up.
- Treatment: **threshold / trend based, never per-occurrence.** One recoverable
  failure is normal; a *spike* is the signal.
- Mechanism: the **pilot's daily report** already lists every code with
  counts — that is usually enough. Build a dedicated faster check only if
  daily is too slow for that specific signal.

### Tier C — Noise: expected or benign

Not a problem at all.

- Examples: `"Request aborted"` on the AI endpoint (the learner closed the
  tab mid-response); expected 4xx (validation rejections, 401s); Node process
  warnings; Lambda `START`/`END`/`REPORT` lines.
- Treatment: **never alarm.** Filter it out so it doesn't pollute the report
  or bury real errors.
- Mechanism: a filter in `cloudwatch-logs.js` (`isProcessWarning` /
  `isLifecycleLine` are the examples), or don't log it as an `error` in the
  first place — use `logger.warn`, or don't log it.

## Decision guide

You have a new error or failure condition. Ask, in order:

1. **Is the harm irrecoverable** — is a learner's data lost or corrupted? →
   **Tier A.** Add a log-watch detector.
2. **Is it a real failure the user recovers from, or a volume/trend signal?** →
   **Tier B.** The daily pilot report likely covers it; add a threshold check
   only if you need it faster.
3. **Is it expected or benign?** → **Tier C.** Filter it out.

When unsure between A and B, ask: *if this fires once, has someone definitely
lost something?* Yes → A. No → B.

## Codes added in the launch release

| Code | Level | Tier | Means |
|---|---|---|---|
| `migration_applied` | warn | — | a data migration ran (`{ scanned, updated, skipped, errors }`); `errors > 0` is retried next cold start |
| `migrations_failed`, `migrations_startup_budget_exceeded` | error / warn | B | the runner failed or ran past its 20 s startup budget |
| `migration_failed` | error | B | one migration finished with item errors (`migration`, counts); it isn't recorded as applied, so it retries on the next cold start |
| `job_completed` | warn | — | a background job finished, with its counts |
| `job_failed`, `job_unknown`, `job_dispatch_failed` | error | B | a background job threw, wasn't registered, or couldn't be invoked |
| `sso_start_failed`, `sso_callback_failed` | error | B | a single sign-on attempt couldn't start or finish (`provider`, `reason`: a code such as `discovery_failed`, `token_exchange_failed`, `id_token_invalid`, `identity_refused`; never a token or claim; a refused token exchange adds `detail`, the provider's own error code, e.g. `invalid_client AADSTS7000215` for a wrong or expired client secret). A burst means the provider or its config is broken: check the client secret's expiry first |
| `sso_link_notice_failed` | warn | — | the "sign-in was connected" email couldn't be sent; the link itself succeeded |
| `schedule_check_failed` | error | B | the traffic-driven schedule check (`lib/schedule.js`) threw |
| `learner_email_failed` | error | B | SES refused a reminder or digest; its claim was released for the next run |
| `waitlist_confirmation_failed` | error | B | the wait-list confirmation didn't send (the join still succeeded) |
| `waitlist_removed_email_failed` | error | B | the "removed from the wait list" email didn't send (the entry was still removed) |
| `ai_stream_failed` | error | B | an AI reply stream failed (Bedrock error, throttle, or the 115 s timeout; `code` says which); the learner sees an error, a busy service holds Send with a countdown, and the turn isn't saved |
| `ai_invoke_failed` | error | B | a non-streamed AI call failed (background agents: learner profile, unit notes, lesson creation, extractors); the caller gets a typed error (`code`: throttled / overloaded / timeout / failed) |
| `ai_rate_limited` | warn | B | one user went over the AI proxy's per-user limit (30 calls a minute or 4 in flight, per container); they got a 429 with `retryAfterMs`. Many at once means a script, or limits set too low |
| `email_template_invalid` | error | B | a stored email template that needs a link button has no `{{link}}` in its body (or has one in the subject); **plato** sent its default copy instead (`{ template, problem }`). Fix the template in Admin → Notifications → Automations |
| `coach_tags_recovered` | warn | B | a coach reply came without `[PROGRESS]` or `[KB_UPDATE]` and the tag-repair call filled it in (reported by the client via `POST /v1/ai/events`); the rate is the model's tag-drop rate |
| `coach_tags_unrecovered` | warn | B | the same, but the repair didn't help: that turn recorded no progress (or no checklist/notes). A rising count means the coach prompt or model needs attention |
| `coach_completion_held` | warn | B | the coach scored a lesson 10, but the grading check (#584) didn't find every objective in the learner's own words, so the lesson stayed open and the coach replied again. A steady trickle is the check working; a spike after a prompt or model change means the coach is over-crediting again (or the assessor got stricter: compare with `server/scripts/coach-eval.js`) |
| `coach_objectives_unverified` | warn | B | the coach checked off an objective the check didn't back up, so it stayed unchecked (no completion was claimed) |
| `coach_assessment_failed` | warn | B | the grading check itself failed (Bedrock error, no JSON after a repair and a retry), so nothing new was checked off and any completion waited for the next turn (fail closed). Should be rare; a rising count means learners can't finish lessons |
| `coach_assessment_failed_open` | warn | B | the grading check failed on a second completing turn in a row for that lesson, so the coach's grading stood (no learner is stuck behind a broken check). Each one is a completion nobody verified: review the conversation |
| `coach_draft_rewritten` | warn | B | a coach reply wrote the learner's answer for them (a 20+ word sample passage) and was rewritten as a question before grading. The rate is how often the coach drafts |
| `coach_draft_kept` | warn | B | the same, but the rewrite still drafted (it's kept, so the reply doesn't switch back) or failed (the first reply stands), or, asked for only because code cut a sample, wasn't clean (the first reply stands, cut); the grading check still won't count copied text. A high share of `kept` to `rewritten` means the guard isn't changing the coach's behavior |
| `coach_wording_repeated` | warn | B | a learner's message was mostly the coach's own wording sent back (a pasted hint or example), so the coach was told not to praise or count it. A rising count means learners are copying the coach's text, often because it's writing answers into its hints |
| `conversation_too_long` | warn | A | a lesson's conversation is past the 340 KB budget even after trimming, so new turns aren't saved (progress still is). Reported by the client; the record is never sent |
| `sync_item_too_large` | error | **A** | a learner record (e.g. a long conversation) was refused for size; log-watch pages on it |
| `completion_without_conversation` | warn | B | `PUT /v1/sync` refused a lessonKB write that would complete a lesson with no coach conversation stored (S5; `{ custom, messagesRecord }`, no ids). A real client doesn't send these; a few is someone trying, a spike after a deploy is a client bug |
| `completion_check_failed` | warn | B | the conversation read behind that check failed, so the completion was let through (fail open) |
| `email_not_allowlisted` | warn | C | a notification email was skipped by `EMAIL_ALLOWLIST` (expected on non-prod) |
| `email_suppressed` | warn | C | an email wasn't sent because SES has the address on its bounce/complaint list (`{ template, reason }`, no address). The admin sees it in Admin → Users; a burst after a bulk invite means a bad list |
| `email_suppression_check_failed` | warn | B | **plato** couldn't ask SES about the suppression list (`{ op, error }`), so it sent anyway (fail open). Logged once per container; usually a missing `ses:*SuppressedDestination*` permission |
| `email_suppression_remove_failed` | error | B | an admin's "Remove from the bounce list" failed at SES; they saw an error and can retry |

## How to add a check

### Step 0 — always: give the error a meaningful `code`

Everything groups by `code`. If your error currently falls into the
`unhandled_error` catch-all and you need to act on it specifically, either:

- emit an explicit `logger.error('descriptive_snake_code', { ... })` at the
  failure site, **or**
- make sure the `meta` (e.g. `path`, `method`) is specific enough to
  fingerprint it — log-watch's data-loss detector keys off `unhandled_error`
  *plus* `method` + `path`, because a failed write is unambiguous from those.

### Tier A — add a log-watch detector

In `scripts/log-watch.js`, a detector is a pure function
`(logs) => matchingGroups[]`. The existing one:

```js
export function dataLossGroups(logs) {
  return (logs?.groups || []).filter((g) => {
    if (g.code !== 'unhandled_error') return false;
    const m = g.sample?.meta || {};
    const method = String(m.method || '').toUpperCase();
    return (method === 'PUT' || method === 'POST')
      && String(m.path || '').startsWith('/v1/sync');
  });
}
```

To add a new Tier A check:

1. Write a detector with a **precise** signature (specific code + meta match).
   A loose signature ("any `unhandled_error`") is the cry-wolf trap — see
   anti-goals below.
2. Wire it into `main()`: collect its hits, and on a non-empty result raise a
   GitHub issue (reuse the dedup pattern — one open issue per class).
3. Mirror the same signature in `scripts/pilot-report.js`'s "Data-loss watch"
   callout and the **severity interrupt** in `pilot.yml`, so the pilot also
   prioritizes it above the issue queue.

With more than one detector, refactor `log-watch.js` to iterate a list of
detectors rather than hard-coding each — but one detector doesn't need that.

### Tier B — usually nothing; or a threshold check

The pilot's daily "Errors by code" report already surfaces counts, first/last
seen, and a sample for every code. That is the Tier B mechanism. Only if a
specific Tier B signal needs sub-daily detection, add a **threshold** detector
to log-watch — one that fires when a count exceeds a baseline, not on every
occurrence — and give its issue a label distinct from `data-loss`.

### Tier C — add a filter

If a benign log line is showing up as an error, filter it in
`cloudwatch-logs.js` (follow `isProcessWarning`). If **plato** itself logs the
benign condition, downgrade it to `logger.warn` or stop logging it.

## Agent health (Tier B, rates)

How often the AI agents need **plato**'s help is a trend, not an error, so it
isn't read from the logs: `server/src/lib/agent-health.js` keeps one counter
record per UTC day (`_stats` / `health:<YYYY-MM-DD>` in the sync-data table,
atomic adds; `db.incrementCounters` / `db.getCounters`). It counts:

- every AI proxy call by agent, its typed failures, and, for a coach reply
  (`X-Plato-Agent: coach`, `X-Plato-Purpose: reply`, sent by
  `client/js/orchestrator.js`), one coach **turn** and its reply time bucket;
- every client event above (`/v1/ai/events`);
- public-lesson starts and completions (`applyActivityEffects`), with the
  exchanges a completion took.

`GET /v1/health/agents` is **public**: it publishes rates over the last 7 and
30 days, never counts. A rate whose base is too small (under 200 coach turns
or AI calls, under 30 lesson starts and completions) is left out, so a quiet
week can't point at one learner, and totals don't reveal an install's size.
Cached an hour per container.

**One verdict, two readers.** The report's `status` judges the 7-day rates
against `server/src/lib/agent-health-thresholds.json`
(`server/src/lib/agent-health-status.js`, pure, so the weekly script imports it
too): `healthy`, `attention` (one or more past its limit) or `unknown` (too
little activity to measure), with how many measured checks are within.

- **Admin Home** shows only that: "14 of 15 checks within their limits", so
  coach health is never something only engineers can see. The itemized rates
  aren't on the dashboard; they're for engineers. When something is past its
  limit, the card links to the open `agent-health` issue if engineers are
  already tracking it (read from GitHub's public API, no token, only when
  something is past; `AGENT_HEALTH_REPO`, default `1111philo/plato`, `off` for
  none). Otherwise it offers **Report to engineers**: the repo's **Coach health
  report** issue form (`.github/ISSUE_TEMPLATE/coach_health.yml`), prefilled
  with the itemized rates (`status.issue`) and the install's address, filed
  with the admin's own GitHub account. **plato** holds no GitHub token. It's a
  form, not a blank issue, so `issue-template-check` accepts it (#696).
- The weekly [agent-health workflow](AUTOMATION.md#agent-health-agent-healthyml)
  opens or updates that issue itself, so a rate past its limit is reported
  even if no admin looks.

Counters are written only in Lambda or on the SQLite dev backend
(`countersEnabled`): tests and scripts load the DynamoDB backend with the
production table names, so they never write. A counter write is best-effort
and never fails a request.

To add a rate: count it in `agent-health.js` (an allow-listed key), publish it
in `summarize` with a minimum base, describe it in `DEFINITIONS` or
`COACH_SIGNALS`, and give it a threshold with its reason in
`server/src/lib/agent-health-thresholds.json` (a test fails if a coach signal has
none).

## Anti-goals (never violate)

- **Don't let the critical alarm fire on non-critical signals.** A `data-loss`
  issue that turns out to be a closed tab teaches everyone to ignore the
  label — and then the alarm is worthless. Precision is the whole point.
- **Don't alarm per-occurrence on anything recoverable or routine.** That is
  Tier B at most.
- **Don't log expected conditions (validation 4xx, aborted requests) as
  `error`.** They pollute the report and the ring buffer.
- **Don't add a detector with a loose signature.** Scope it to a precise
  `code` + path/meta match.

## Key files

- `server/src/lib/logger.js` — structured logger; `code` conventions.
- `server/src/lib/cloudwatch-logs.js` — CloudWatch retrieval + noise filters.
- `server/src/routes/admin.js` — `GET /v1/admin/logs` (the `view=groups` aggregation).
- `scripts/log-watch.js` + `.github/workflows/log-watch.yml` — the alarm (Tier A).
- `scripts/pilot-report.js` — the pilot's daily report, incl. the data-loss callout.
- `server/src/lib/agent-health.js` + `GET /v1/health/agents` — agent-health counters and the public rates.
- `server/src/lib/agent-health-status.js` + `agent-health-thresholds.json` — the one verdict (card and weekly issue).
- `client/src/pages/admin/CoachHealthCard.jsx` + `client/src/lib/coachHealth.js` — the Admin Home card and its Report to engineers link.
- `scripts/agent-health.js` + `.github/workflows/agent-health.yml` — the weekly agent-health check.
- `.github/workflows/pilot.yml` — the severity interrupt in the picking order.
