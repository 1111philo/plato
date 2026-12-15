#!/usr/bin/env node
/**
 * agent-health — the weekly check on how plato's AI agents are doing.
 *
 * Reads the public GET /v1/health/agents (rates over the last 7 and 30
 * days; server/src/lib/agent-health.js), compares the 7-day rates with
 * scripts/agent-health-thresholds.json, and keeps ONE open GitHub issue
 * labelled `agent-health`:
 *   - a rate past its threshold, no open issue → open one;
 *   - still past, issue open → update its body and comment what changed;
 *   - all back within, issue open → comment and close it.
 *
 * Every issue says what is measured, over what window, how the threshold
 * was set, and that the fix may be the metric or the evaluations rather
 * than plato. It isn't labelled `ready-for-pilot`: a person decides first.
 *
 * No AWS credentials and no sign-in: the endpoint is public.
 *
 * Env:
 *   PLATO_API_URL  — base URL of the deployed app (e.g. https://plato.courses)
 *   GH_TOKEN       — for the `gh` CLI (set by the workflow)
 *   DRY_RUN=1      — print the issue instead of touching GitHub
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const LABEL = 'agent-health';
const THRESHOLDS = JSON.parse(readFileSync(new URL('./agent-health-thresholds.json', import.meta.url), 'utf8'));

const AI_LABELS = {
  errorsPer100Calls: 'AI calls that failed, per 100 calls (every agent)',
  callsPerTurn: 'AI calls for each coach reply (every agent)',
};
const LESSON_LABELS = {
  completionsPer100Starts: 'Public-lesson completions per 100 starts',
  medianExchanges: 'Median exchanges to complete a public lesson',
  pastLimitPer100Completions: 'Completions past the exchange limit, per 100',
};

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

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
export function buildIssueBody(report, rows, { url } = {}) {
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
    `**plato**'s weekly agent-health check read the public report at ${url ? `\`${url}\`` : '`/v1/health/agents`'} (generated ${report?.generatedAt || 'unknown'}; model \`${report?.model || 'unknown'}\`, release ${report?.version || 'unknown'}).`,
    'It shows how often the AI agents needed **plato**’s help, as rates over the last 7 and 30 days (UTC days), for every learner on this install. It holds no counts and nothing about any learner or lesson.',
    '',
    `${past.length} rate${past.length === 1 ? ' is' : 's are'} past its threshold over the last 7 days:`,
    '',
    table(past),
    '',
    '## Before changing plato',
    '',
    '> [!WARNING]',
    '> **This may not be a problem with plato.** A rate past its threshold says the numbers moved, not why. Before changing a prompt or the coach, an agent or engineer reading this should check, in order:',
    '> 1. **The metric.** Does the counter count what its description says? (`server/src/lib/agent-health.js`; the client events in `server/src/routes/ai.js`.) A new client, a renamed purpose, or a change in what reports an event moves a rate with no change in quality.',
    '> 2. **The threshold.** Was it set from numbers that still hold? (`scripts/agent-health-thresholds.json` says where each came from.) A new model, new lessons or new learners can make an old threshold wrong.',
    '> 3. **The evaluations.** Do they test the situation this rate is about? If production says the coach does something the evaluations say it doesn’t, the evaluations are missing a case (`server/scripts/evals/`, `docs/AGENT_EVALS.md`). Add the case first; it shows whether a fix works.',
    '> 4. Only then **plato** itself, with an evaluation run before and after.',
    '>',
    '> Fixing the metric, the threshold or the tests is a valid outcome of this issue. Say which, with the numbers, when closing it.',
    '',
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
    `_Opened and kept current by \`.github/workflows/agent-health.yml\` (\`scripts/agent-health.js\`). It closes this issue itself when every rate is back within its threshold._`,
  ].filter((l) => l !== null).join('\n');
}

export function issueTitle(rows) {
  const past = rows.filter((r) => r.past);
  return `Agent health: ${past.length} rate${past.length === 1 ? '' : 's'} past threshold (${past.map((r) => r.key).join(', ')})`;
}

function ensureLabel() {
  try {
    gh(['label', 'create', LABEL, '--color', 'D4C5F9', '--description', 'The weekly agent-health check: a rate past its threshold (may need a metric or test fix, not a product fix)']);
  } catch { /* already exists */ }
}

async function main() {
  const apiUrl = (process.env.PLATO_API_URL || '').replace(/\/$/, '');
  if (!apiUrl) throw new Error('PLATO_API_URL is required');
  const url = `${apiUrl}/v1/health/agents`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`GET /v1/health/agents → ${res.status}`);
  const report = await res.json();
  const rows = assess(report);
  const past = rows.filter((r) => r.past);
  console.log(`agent-health: ${rows.filter((r) => r.week != null).length} rates published, ${past.length} past threshold.`);

  if (process.env.DRY_RUN) {
    console.log(past.length ? `${issueTitle(rows)}\n\n${buildIssueBody(report, rows, { url })}` : 'Nothing past threshold.');
    return;
  }

  const open = JSON.parse(gh(['issue', 'list', '--label', LABEL, '--state', 'open', '--json', 'number']) || '[]');
  if (!past.length) {
    if (open.length) {
      gh(['issue', 'comment', String(open[0].number), '--body', `Every published rate is back within its threshold (report generated ${report.generatedAt}). Closing.`]);
      gh(['issue', 'close', String(open[0].number)]);
      console.log(`agent-health: closed #${open[0].number}.`);
    }
    return;
  }
  const body = buildIssueBody(report, rows, { url });
  if (open.length) {
    const n = String(open[0].number);
    gh(['issue', 'edit', n, '--title', issueTitle(rows), '--body', body]);
    gh(['issue', 'comment', n, '--body', `Still past threshold this week (report generated ${report.generatedAt}): ${past.map((r) => `\`${r.key}\` ${r.week}`).join(', ')}. The body is updated.`]);
    console.log(`agent-health: updated #${n}.`);
    return;
  }
  ensureLabel();
  const out = gh(['issue', 'create', '--title', issueTitle(rows), '--body', body, '--label', LABEL]);
  console.log(`agent-health: opened ${out.trim()}`);
}

// Allow `import` for unit tests without running main().
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('agent-health failed:', err.message);
    process.exit(1);
  });
}
