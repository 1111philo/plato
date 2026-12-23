/**
 * Agent health: how often plato's AI agents need help, published as rates.
 *
 * Counters, not logs. Each day has one record (`_stats` / `health:<YYYY-MM-DD>`)
 * whose counters are bumped atomically (`db.incrementCounters`):
 * - every AI proxy call, by agent (from the client's `X-Plato-Agent` header):
 *   `call_<agent>`, `err_<agent>`, `errcode_<code>`; a coach reply
 *   (`X-Plato-Purpose: reply`) is a `turn`, timed into `ms_<bucket>`;
 * - every client event (`/v1/ai/events`): `ev_<code>`;
 * - public lessons started and completed (`started`, `completed`), and the
 *   exchanges a completion took (`ex_<n>`, `ex_21` for 21 or more).
 *
 * `agentHealthReport()` reads the last 30 records (a key-range query, no
 * scan of learner data) and turns them into rates per 100 coach turns, per
 * 100 AI calls, or per 100 lesson starts. It never publishes counts: a rate
 * whose base is too small to say anything (MIN_TURNS, MIN_LESSONS) is left
 * out, so a quiet day can't point at one learner's lesson, and totals don't
 * reveal how many learners an install has. `GET /v1/health/agents` serves it,
 * public, cached CACHE_MS per container.
 *
 * Best-effort throughout: a failed counter write is swallowed, never failing
 * or delaying a learner's request beyond the write itself.
 */
import defaultDb from './db.js';
import { LLM } from './ai-provider.js';
import { MAX_EXCHANGES } from './lesson-limits.js';
import { healthStatus, LABEL } from './agent-health-status.js';

export const STATS_USER = '_stats';
export const DAY_PREFIX = 'health:';
export const MIN_TURNS = 200;
export const MIN_LESSONS = 30;
export const CACHE_MS = 60 * 60 * 1000;
export const WINDOWS = { '7d': 7, '30d': 30 };

/** The agents the counters name (the prompt files in client/prompts/); anything else counts as `other`. */
export const AGENTS = [
  'coach', 'assessor', 'claim-check', 'learner-profile-update',
  'course-progress-update', 'lesson-creator', 'lesson-extractor', 'knowledge-base-editor', 'knowledge-base-extractor',
];
/** Typed AI errors (ai-limits.js classifyAiError). */
const ERROR_CODES = ['throttled', 'overloaded', 'timeout', 'failed', 'rate_limited'];
/** Coach reply time buckets, upper bounds in seconds; the last is open. */
export const MS_BUCKETS = [2, 5, 10, 20, 40];

/**
 * What each published coach rate means. The keys are the client events
 * (routes/ai.js CLIENT_EVENTS); the issue the weekly check opens quotes these.
 */
export const COACH_SIGNALS = {
  coach_tags_recovered: 'The reply came without its hidden progress score or notes, and plato asked again.',
  coach_tags_unrecovered: 'Asked again, the reply still had no score, so plato kept the last one.',
  coach_draft_rewritten: 'The reply wrote the learner’s answer for them, and plato had it rewritten.',
  coach_draft_kept: 'The reply wrote the learner’s answer, and the rewrite did too, so plato removed the draft.',
  coach_wording_repeated: 'The learner sent the coach’s own words back, and plato asked for their own.',
  coach_completion_held: 'The coach said the lesson was done, but the Assessor didn’t find every objective shown, so plato held it open.',
  coach_objectives_unverified: 'The coach checked off an objective the Assessor didn’t find in the learner’s words, and plato took it back.',
  coach_assessment_failed: 'The Assessor’s check failed (no answer, or one plato couldn’t read).',
  coach_assessment_failed_open: 'The Assessor failed on a turn that would complete the lesson, so plato held it.',
  conversation_too_long: 'The conversation went past the size plato sends to the model, so older turns were left out.',
};

const safe = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40);
const agentKey = (agent) => (AGENTS.includes(agent) ? safe(agent) : 'other');
const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

/**
 * Counters are written only where plato is actually serving: in Lambda, or
 * on the SQLite dev backend. Tests and local scripts load this module with
 * the DynamoDB backend and the default (production) table names, so they
 * must never write.
 */
export const countersEnabled = () => !!process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.DB_BACKEND === 'sqlite';

/** Add `deltas` to today's counters. Never throws. */
export async function count(deltas, { db = defaultDb, now = Date.now(), enabled = countersEnabled() } = {}) {
  if (!enabled) return;
  const clean = {};
  for (const [k, v] of Object.entries(deltas || {})) if (/^[a-z0-9_]{1,60}$/.test(k) && Number.isFinite(v) && v) clean[k] = v;
  if (!Object.keys(clean).length) return;
  try {
    await db.incrementCounters(STATS_USER, `${DAY_PREFIX}${dayOf(now)}`, clean);
  } catch { /* best-effort */ }
}

/** The counters for one AI proxy call. `ms` only for a coach reply. */
export function callDeltas({ agent, purpose, ok, errorCode, ms }) {
  const a = agentKey(agent);
  const d = { [`call_${a}`]: 1 };
  if (!ok) {
    d[`err_${a}`] = 1;
    d[`errcode_${ERROR_CODES.includes(errorCode) ? errorCode : 'failed'}`] = 1;
  }
  if (agent === 'coach' && purpose === 'reply') {
    d.turn = 1;
    if (ok && Number.isFinite(ms)) {
      const i = MS_BUCKETS.findIndex((b) => ms <= b * 1000);
      d[`ms_${i === -1 ? `gt${MS_BUCKETS.at(-1)}` : `le${MS_BUCKETS[i]}`}`] = 1;
    }
  }
  return d;
}

/** The counters for a lesson's completion, by the exchanges it took. */
export function completionDeltas(exchanges) {
  const n = Number.isInteger(exchanges) && exchanges > 0 ? Math.min(exchanges, 21) : null;
  return { completed: 1, ...(n ? { [`ex_${n}`]: 1 } : {}) };
}

const sum = (days, key) => days.reduce((t, d) => t + (Number(d[key]) || 0), 0);
const per100 = (n, base) => Math.round((n * 1000) / base) / 10;

/** The exchange count at quantile `q` of the completions' histogram. */
function exchangeQuantile(days, q) {
  const counts = Array.from({ length: 21 }, (_, i) => sum(days, `ex_${i + 1}`));
  const total = counts.reduce((a, b) => a + b, 0);
  if (!total) return null;
  let seen = 0;
  for (let i = 0; i < counts.length; i++) {
    seen += counts[i];
    if (seen >= total * q) return i + 1;
  }
  return 21;
}

/** The reply-time bucket at quantile `q`, as its upper bound ("≤ 5 s"). */
function timeQuantile(days, q) {
  const keys = [...MS_BUCKETS.map((b) => `ms_le${b}`), `ms_gt${MS_BUCKETS.at(-1)}`];
  const counts = keys.map((k) => sum(days, k));
  const total = counts.reduce((a, b) => a + b, 0);
  if (!total) return null;
  let seen = 0;
  for (let i = 0; i < counts.length; i++) {
    seen += counts[i];
    if (seen >= total * q) return i < MS_BUCKETS.length ? `≤ ${MS_BUCKETS[i]} s` : `> ${MS_BUCKETS.at(-1)} s`;
  }
  return null;
}

/** One window's rates from its daily counter records. Pure. */
export function summarize(days) {
  const turns = sum(days, 'turn');
  const calls = AGENTS.concat('other').reduce((t, a) => t + sum(days, `call_${agentKey(a)}`), 0);
  const namedCalls = AGENTS.reduce((t, a) => t + sum(days, `call_${agentKey(a)}`), 0);
  const started = sum(days, 'started');
  const completed = sum(days, 'completed');
  const out = { coach: null, ai: null, lessons: null };
  if (turns >= MIN_TURNS) {
    out.coach = {
      per100Turns: Object.fromEntries(Object.keys(COACH_SIGNALS).map((code) => [code, per100(sum(days, `ev_${code}`), turns)])),
      replyTime: { median: timeQuantile(days, 0.5), p95: timeQuantile(days, 0.95) },
    };
  }
  if (calls >= MIN_TURNS) {
    const byAgent = {};
    for (const a of AGENTS) {
      const n = sum(days, `call_${agentKey(a)}`);
      if (n >= MIN_TURNS) byAgent[a] = per100(sum(days, `err_${agentKey(a)}`), n);
    }
    out.ai = {
      errorsPer100Calls: per100(AGENTS.concat('other').reduce((t, a) => t + sum(days, `err_${agentKey(a)}`), 0), calls),
      byCode: Object.fromEntries(ERROR_CODES.map((c) => [c, per100(sum(days, `errcode_${c}`), calls)])),
      byAgent,
      // Named calls only: a client that names no agent (a tab loaded before
      // the counters) never counts its coach replies as turns either, so
      // its calls would only inflate this (#696: 2.15 with them, 1.88 without).
      callsPerTurn: turns >= MIN_TURNS ? Math.round((namedCalls * 100) / turns) / 100 : null,
    };
  }
  if (started >= MIN_LESSONS && completed >= MIN_LESSONS) {
    const over = Array.from({ length: 21 - MAX_EXCHANGES }, (_, i) => sum(days, `ex_${MAX_EXCHANGES + 1 + i}`)).reduce((a, b) => a + b, 0);
    out.lessons = {
      completionsPer100Starts: per100(completed, started),
      medianExchanges: exchangeQuantile(days, 0.5),
      pastLimitPer100Completions: per100(over, completed),
    };
  }
  return out;
}

const DEFINITIONS = {
  window: 'Each window ends now: the last 7 or 30 days, by UTC day.',
  coach: `Per 100 coach replies to a learner (not the opener, not rewrites). Shown only with at least ${MIN_TURNS} replies in the window.`,
  ai: `Failed AI calls, per 100 calls, across every agent; by agent only with at least ${MIN_TURNS} of its calls. callsPerTurn: AI calls for each coach reply, all agents; calls that name no agent (from an app loaded before these counters) are left out, since their replies aren't counted either.`,
  lessons: `Public lessons only. completionsPer100Starts compares completions and starts in the same window, so it lags for lessons still under way. Exchanges: learner messages before completion; past the limit means more than ${MAX_EXCHANGES}. Shown only with at least ${MIN_LESSONS} starts and completions.`,
  replyTime: 'How long a coach reply took on the server, from the request to the last word, as the bucket it fell in.',
};

/**
 * Where coach health is reported to engineers: the GitHub repo whose open
 * `agent-health` issue the Admin Home card links to (AGENT_HEALTH_REPO,
 * default plato's own; `off` for none).
 */
export const HEALTH_REPO_DEFAULT = '1111philo/plato';
export function healthRepo() {
  const r = process.env.AGENT_HEALTH_REPO ?? HEALTH_REPO_DEFAULT;
  return r !== 'off' && /^[\w.-]+\/[\w.-]+$/.test(r) ? r : null;
}

/**
 * Are engineers already tracking it? The repo's open `agent-health` issue,
 * read from GitHub's public API (no token). `known: false` when it couldn't
 * be checked; the card then offers the report and the issue list both.
 */
export async function trackingIssue({ repo = healthRepo(), fetchImpl = globalThis.fetch, enabled = countersEnabled() } = {}) {
  if (!repo || !enabled) return { repo, known: false, issue: null };
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/issues?labels=${LABEL}&state=open&per_page=5`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'plato-agent-health' },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { repo, known: false, issue: null };
    const list = await res.json();
    const open = Array.isArray(list) ? list.find((i) => !i.pull_request) : null;
    return { repo, known: Array.isArray(list), issue: open ? { number: open.number, url: open.html_url } : null };
  } catch {
    return { repo, known: false, issue: null };
  }
}

let cached = null;

/** The published report. Cached CACHE_MS per container. */
export async function agentHealthReport({ db = defaultDb, now = Date.now(), version = null, fresh = false, fetchImpl } = {}) {
  if (!fresh && cached && now - cached.at < CACHE_MS) return cached.report;
  const from = dayOf(now - (WINDOWS['30d'] - 1) * 86400000);
  const records = await db.getCounters(STATS_USER, DAY_PREFIX);
  const days = records
    .map((r) => ({ ...(r.counts || {}), day: r.dataKey.slice(DAY_PREFIX.length) }))
    .filter((d) => d.day >= from);
  const windows = {};
  for (const [name, n] of Object.entries(WINDOWS)) {
    const since = dayOf(now - (n - 1) * 86400000);
    windows[name] = summarize(days.filter((d) => d.day >= since));
  }
  const report = { generatedAt: new Date(now).toISOString(), model: LLM, version, windows, signals: COACH_SIGNALS, definitions: DEFINITIONS };
  // One verdict for the Admin Home card and the weekly issue; GitHub is only
  // asked when something is past its limit.
  report.status = healthStatus(report);
  if (report.status.state === 'attention') report.status.tracking = await trackingIssue(fetchImpl ? { fetchImpl } : {});
  cached = { at: now, report };
  return report;
}

/** For tests. */
export function clearAgentHealthCache() { cached = null; }
