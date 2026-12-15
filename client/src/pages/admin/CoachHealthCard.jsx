import { useEffect, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Brand } from '../../components/Brand.jsx';
import { reportUrl } from '../../lib/coachHealth.js';

/**
 * Coach health (Admin Home): one number, how many of the coach-health checks
 * are within their limits over the last 7 days, from the public
 * GET /v1/health/agents (`status`, server/src/lib/agent-health-status.js).
 * The itemized rates go to engineers: a link to the GitHub issue they're
 * already tracking, or a prefilled "Report to engineers" issue.
 */

const STATES = {
  healthy: { badge: 'Healthy', card: 'border-green-300 bg-green-50 ring-2 ring-green-200', pill: 'bg-green-200 text-green-900' },
  attention: { badge: 'Needs a look', card: 'border-yellow-300 bg-yellow-50 ring-2 ring-yellow-200', pill: 'bg-yellow-200 text-yellow-900' },
  unknown: { badge: 'Too early to say', card: '', pill: 'bg-muted text-muted-foreground' },
};

export default function CoachHealthCard() {
  const [status, setStatus] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    // `no-cache`: the report is public, cacheable for an hour, and a copy from
    // before `status` existed would otherwise leave the card blank.
    fetch('/v1/health/agents', { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        if (!live) return;
        if (data?.status?.state) setStatus(data.status);
        else setFailed(true);
      })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);

  if (!status && !failed) return null;
  const look = STATES[status?.state] || STATES.unknown;
  const issue = status?.tracking?.issue;
  const report = status?.state === 'attention' && !issue ? reportUrl(status, window.location.origin) : null;
  const issuesList = status?.tracking?.repo && !status.tracking.known
    ? `https://github.com/${status.tracking.repo}/issues?q=${encodeURIComponent('is:issue is:open label:agent-health')}`
    : null;

  return (
    <section aria-labelledby="coach-health-heading">
      <h2 id="coach-health-heading" className="text-lg font-semibold mt-8 mb-4">Coach health</h2>
      <Card className={failed ? '' : look.card}>
        <CardContent>
          {failed ? (
            <p className="text-sm text-muted-foreground">Coach health is unavailable right now.</p>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-2">
                <div>
                  <div className="text-4xl font-bold">
                    {status.measured ? `${status.within} of ${status.measured}` : '—'}
                  </div>
                  <div className="text-sm text-muted-foreground mt-1">checks within their limits, last 7 days</div>
                </div>
                <span className={`text-[10px] uppercase tracking-wide font-semibold px-2 py-0.5 rounded ${look.pill}`}>{look.badge}</span>
              </div>
              {status.state === 'unknown' && (
                <p className="text-sm mt-2">Not enough activity yet to measure. It fills in as learners use <Brand />.</p>
              )}
              {status.state === 'attention' && (
                <>
                  <p className="text-sm mt-2">
                    Past {status.past.length === 1 ? 'its limit' : 'their limits'}: {status.past.map((p) => p.label).join('; ')}
                  </p>
                  {issue ? (
                    <p className="text-sm mt-2">
                      Engineers are tracking this in{' '}
                      <a href={issue.url} target="_blank" rel="noopener noreferrer" className="underline">GitHub issue #{issue.number}</a>.
                    </p>
                  ) : report ? (
                    <p className="text-sm mt-3">
                      <a href={report} target="_blank" rel="noopener noreferrer"
                        className="inline-flex items-center rounded-md bg-primary px-3 py-1.5 text-primary-foreground font-medium no-underline hover:opacity-90">
                        Report to engineers
                      </a>
                      {issuesList && (
                        <>
                          {' '}or{' '}
                          <a href={issuesList} target="_blank" rel="noopener noreferrer" className="underline">check open reports</a>
                        </>
                      )}
                    </p>
                  ) : null}
                </>
              )}
              <p className="text-xs text-muted-foreground mt-3">
                Each check is a rate of how often the AI needed <Brand />’s help.{' '}
                <a href="/v1/health/agents" className="underline">Every rate</a> is public.
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
