/**
 * Coach health status: the published rates judged against their thresholds.
 * Pure (no database, no AWS), so the weekly check (scripts/agent-health.js)
 * imports it without the server's dependencies, and both it and the Admin
 * Home card read the same verdict from GET /v1/health/agents.
 *
 * The card shows one number (how many checks are within their limits); the
 * itemized rates go to engineers, in the weekly issue or the prefilled
 * "Report to engineers" issue.
 */
import { readFileSync } from 'node:fs';

export const LABEL = 'agent-health';
export const THRESHOLDS = JSON.parse(readFileSync(new URL('./agent-health-thresholds.json', import.meta.url), 'utf8'));

const AI_LABELS = {
  errorsPer100Calls: 'AI calls that failed, per 100 calls (every agent)',
  callsPerTurn: 'AI calls for each coach reply (every agent)',
};
const LESSON_LABELS = {
  completionsPer100Starts: 'Public-lesson completions per 100 starts',
  medianExchanges: 'Median exchanges to complete a public lesson',
  pastLimitPer100Completions: 'Completions past the exchange limit, per 100',
};

/**
 * Every published rate with its threshold: [{ group, key, label, week, month, limit, kind, why, past }].
 * A rate the report left out (too small a base) is listed with week null and never past. Pure.
 */
export function assess(report, thresholds = THRESHOLDS) {
  const week = report?.windows?.['7d'] || {};
  const month = report?.windows?.['30d'] || {};
  const rows = [];
  const add = (group, key, label, w, m, t) => {
    if (!t) return;
    const kind = t.max != null ? 'max' : 'min';
    const limit = t.max ?? t.min;
    const past = w != null && (kind === 'max' ? w > limit : w < limit);
    rows.push({ group, key, label, week: w ?? null, month: m ?? null, limit, kind, why: t.why || '', past });
  };
  for (const [code, t] of Object.entries(thresholds.coach || {})) {
    add('coach', code, report?.signals?.[code] || code, week.coach?.per100Turns?.[code], month.coach?.per100Turns?.[code], t);
  }
  for (const [key, t] of Object.entries(thresholds.ai || {})) add('ai', key, AI_LABELS[key] || key, week.ai?.[key], month.ai?.[key], t);
  for (const [key, t] of Object.entries(thresholds.lessons || {})) add('lessons', key, LESSON_LABELS[key] || key, week.lessons?.[key], month.lessons?.[key], t);
  return rows;
}

const UNIT = { coach: 'per 100 coach replies', ai: '', lessons: '' };
const show = (v) => (v == null ? '—' : String(v));
const cell = (s) => String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The issue's body. Pure. */
export function buildIssueBody(report, rows, { url, short = false } = {}) {
  const past = rows.filter((r) => r.past);
  const table = (list) => [
    '| What | 7 days | 30 days | Threshold | Why this threshold |',
    '|---|---|---|---|---|',
    ...list.map((r) => `| ${cell(r.label)}${UNIT[r.group] ? ` (${UNIT[r.group]})` : ''} | **${show(r.week)}** | ${show(r.month)} | ${r.kind === 'max' ? '≤' : '≥'} ${r.limit} | ${cell(r.why)} |`),
  ].join('\n');
  const thin = Object.entries(report?.windows?.['7d'] || {}).filter(([, v]) => v == null).map(([k]) => k);
  return [
    '## What this reports',
    '',
    `${short ? 'An admin reported this from **plato**’s Admin Home. It comes from' : '**plato**\'s weekly agent-health check read'} the public report at ${url ? `\`${url}\`` : '`/v1/health/agents`'} (generated ${report?.generatedAt || 'unknown'}; model \`${report?.model || 'unknown'}\`, release ${report?.version || 'unknown'}).`,
    'It shows how often the AI agents needed **plato**’s help, as rates over the last 7 and 30 days (UTC days), for every learner on this install. It holds no counts and nothing about any learner or lesson.',
    '',
    `${past.length} rate${past.length === 1 ? ' is past its threshold' : 's are past their thresholds'} over the last 7 days:`,
    '',
    table(past),
    '',
    '## Before changing plato',
    '',
    '> [!WARNING]',
    '> **This may not be a problem with plato.** A rate past its threshold says the numbers moved, not why. Before changing a prompt or the coach, an agent or engineer reading this should check, in order:',
    '> 1. **The metric.** Does the counter count what its description says? (`server/src/lib/agent-health.js`; the client events in `server/src/routes/ai.js`.) A new client, a renamed purpose, or a change in what reports an event moves a rate with no change in quality.',
    '> 2. **The threshold.** Was it set from numbers that still hold? (`server/src/lib/agent-health-thresholds.json` says where each came from.) A new model, new lessons or new learners can make an old threshold wrong.',
    '> 3. **The evaluations.** Do they test the situation this rate is about? If production says the coach does something the evaluations say it doesn’t, the evaluations are missing a case (`server/scripts/evals/`, `docs/AGENT_EVALS.md`). Add the case first; it shows whether a fix works.',
    '> 4. Only then **plato** itself, with an evaluation run before and after.',
    '>',
    '> Fixing the metric, the threshold or the tests is a valid outcome of this issue. Say which, with the numbers, when closing it.',
    '',
    ...(short ? [] : [
      '## Every rate',
      '',
      '<details><summary>All published rates and thresholds</summary>',
      '',
      table(rows),
      '',
      thin.length ? `Not published for the last 7 days (too few to say): ${thin.join(', ')}.` : '',
      '',
      `Definitions: ${Object.values(report?.definitions || {}).map((d) => cell(d)).join(' ')}`,
      '',
      '</details>',
      '',
    ]),
    short
      ? '_Filed from Admin Home. Every rate, with its definition, is in the public report; the weekly check (`.github/workflows/agent-health.yml`) keeps one open `agent-health` issue, so if one is already open, add this there._'
      : `_Opened and kept current by \`.github/workflows/agent-health.yml\` (\`scripts/agent-health.js\`). It closes this issue itself when every rate is back within its threshold._`,
  ].filter((l) => l !== null).join('\n');
}

export function issueTitle(rows) {
  const past = rows.filter((r) => r.past);
  return `Agent health: ${past.length} rate${past.length === 1 ? '' : 's'} past threshold (${past.map((r) => r.key).join(', ')})`;
}

/**
 * The single verdict: { state, measured, within, past }, from the 7-day rates.
 * state: 'healthy' (every measured check within), 'attention' (one or more
 * past), 'unknown' (too little activity to measure any). Pure.
 */
export function healthStatus(report, thresholds = THRESHOLDS) {
  const rows = assess(report, thresholds);
  const measured = rows.filter((r) => r.week != null);
  const past = measured.filter((r) => r.past);
  const state = !measured.length ? 'unknown' : past.length ? 'attention' : 'healthy';
  const out = {
    state, measured: measured.length, within: measured.length - past.length,
    past: past.map(({ group, key, label, week, limit, kind }) => ({ group, key, label, week, limit, kind })),
  };
  if (past.length) out.issue = { title: issueTitle(rows), body: buildIssueBody(report, rows, { short: true }) };
  return out;
}
