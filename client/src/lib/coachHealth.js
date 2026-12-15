/**
 * The Admin Home coach-health card's "Report to engineers" link: GitHub's
 * new-issue page, prefilled with the itemized rates the server wrote
 * (GET /v1/health/agents `status.issue`). No token: the admin files it
 * with their own GitHub account.
 */
// GitHub's new-issue links stop working past about 8 KB.
const MAX_URL = 7500;

export function reportUrl(status, origin) {
  const repo = status?.tracking?.repo;
  if (!repo || !status.issue) return null;
  const where = origin ? `\n\nReported from ${origin} (public report: ${origin}/v1/health/agents).` : '';
  const make = (body) => `https://github.com/${repo}/issues/new?${new URLSearchParams({ title: status.issue.title, body: body + where, labels: 'agent-health' })}`;
  const full = make(status.issue.body);
  if (full.length <= MAX_URL) return full;
  const brief = `Past their limits over the last 7 days: ${status.past.map((p) => `\`${p.key}\` ${p.week} (limit ${p.kind === 'max' ? '≤' : '≥'} ${p.limit})`).join(', ')}.`;
  return make(brief);
}
