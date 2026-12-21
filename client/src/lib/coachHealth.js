/**
 * The Admin Home coach-health card's "Report to engineers" link: the repo's
 * Coach health report form (.github/ISSUE_TEMPLATE/coach_health.yml),
 * prefilled with the itemized rates the server wrote
 * (GET /v1/health/agents `status.issue`) and this install's address. No
 * token: the admin files it with their own GitHub account. Opening the form,
 * not a blank issue, is what keeps issue-template-check from labelling it
 * needs-template (#696).
 */
export const FORM = 'coach_health.yml';
// GitHub's new-issue links stop working past about 8 KB.
const MAX_URL = 7500;

export function reportUrl(status, origin) {
  const repo = status?.tracking?.repo;
  if (!repo || !status.issue) return null;
  // Form fields are prefilled by their `id`.
  const make = (report) => `https://github.com/${repo}/issues/new?${new URLSearchParams({
    template: FORM, title: status.issue.title, labels: 'agent-health', report, ...(origin ? { install: origin } : {}),
  })}`;
  const full = make(status.issue.body);
  if (full.length <= MAX_URL) return full;
  const brief = `Past their limits over the last 7 days: ${status.past.map((p) => `\`${p.key}\` ${p.week} (limit ${p.kind === 'max' ? '≤' : '≥'} ${p.limit})`).join(', ')}.`;
  return make(brief);
}
