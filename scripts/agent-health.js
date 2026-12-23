#!/usr/bin/env node
/**
 * agent-health — the weekly check on how plato's AI agents are doing.
 *
 * Reads the public GET /v1/health/agents (rates over the last 7 and 30
 * days; server/src/lib/agent-health.js), compares the 7-day rates with
 * server/src/lib/agent-health-thresholds.json (agent-health-status.js, the
 * same verdict the Admin Home card shows), and keeps ONE open GitHub issue
 * labelled `agent-health`:
 *   - a rate past its threshold, no open issue → open one;
 *   - still past, issue open → update its body and comment what changed;
 *   - all back within, issue open → comment and close it.
 *
 * Every issue says what is measured, over what window, how the threshold
 * was set, and that the fix may be the metric or the evaluations rather
 * than plato. It isn't labelled `ready-for-review` by the script: a person decides.
 *
 * No AWS credentials and no sign-in: the endpoint is public.
 *
 * Env:
 *   PLATO_API_URL  — base URL of the deployed app (e.g. https://plato.courses)
 *   GH_TOKEN       — for the `gh` CLI (set by the workflow)
 *   DRY_RUN=1      — print the issue instead of touching GitHub
 */
import { execFileSync } from 'node:child_process';
import { LABEL, assess, buildIssueBody, issueTitle } from '../server/src/lib/agent-health-status.js';

export { LABEL, assess, buildIssueBody, issueTitle };

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// GitHub rejects a label description over 100 characters, and then the issue
// can't be opened with the label (the first manual run, 2026-12-21).
export const LABEL_DESCRIPTION = 'Weekly agent-health check: a rate past its limit (the fix may be the metric or tests)';

function ensureLabel() {
  try {
    gh(['label', 'create', LABEL, '--color', 'D4C5F9', '--description', LABEL_DESCRIPTION]);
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
