import { useEffect, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';

/**
 * Coach health (Admin Home): how often the AI agents needed plato's help,
 * from the public GET /v1/health/agents (server/src/lib/agent-health.js).
 * Rates only, for every learner (the dashboard's filters don't apply), and
 * a rate with too small a base shows as —.
 */
const AI_ROWS = [
  ['errorsPer100Calls', 'AI calls that failed, per 100 calls'],
  ['callsPerTurn', 'AI calls for each coach reply'],
];
const LESSON_ROWS = [
  ['completionsPer100Starts', 'Completions per 100 lesson starts'],
  ['medianExchanges', 'Median exchanges to complete'],
  ['pastLimitPer100Completions', 'Completions past the exchange limit, per 100'],
];

const show = (v) => (v == null ? '—' : String(v));
// The server's descriptions name plato in plain text; the brand is bold in the UI.
const withBrand = (text) => String(text).split(/\b(plato)\b/).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));

function Rows({ title, rows }) {
  return (
    <>
      <tr><th scope="rowgroup" colSpan={3} className="pt-4 pb-1 text-left font-semibold">{title}</th></tr>
      {rows.map(([key, label, week, month]) => (
        <tr key={key} className="border-t">
          <th scope="row" className="py-1.5 pr-4 text-left font-normal">{withBrand(label)}</th>
          <td className="py-1.5 px-2 text-right tabular-nums">{show(week)}</td>
          <td className="py-1.5 pl-2 text-right tabular-nums">{show(month)}</td>
        </tr>
      ))}
    </>
  );
}

export default function CoachHealthSection() {
  const [report, setReport] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetch('/v1/health/agents')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data) => { if (live) setReport(data); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);

  if (failed) return null;
  const w = report?.windows || {};
  const week = w['7d'] || {};
  const month = w['30d'] || {};
  const coachRows = Object.entries(report?.signals || {}).map(([code, means]) => [code, means, week.coach?.per100Turns?.[code], month.coach?.per100Turns?.[code]]);
  const timeRows = [
    ['median', 'Coach reply time, median', week.coach?.replyTime?.median, month.coach?.replyTime?.median],
    ['p95', 'Coach reply time, slowest 5%', week.coach?.replyTime?.p95, month.coach?.replyTime?.p95],
  ];
  const aiRows = AI_ROWS.map(([key, label]) => [key, label, week.ai?.[key], month.ai?.[key]]);
  const lessonRows = LESSON_ROWS.map(([key, label]) => [key, label, week.lessons?.[key], month.lessons?.[key]]);

  return (
    <section aria-labelledby="coach-health-heading">
      <h2 id="coach-health-heading" className="text-lg font-semibold mt-8 mb-1">Coach health</h2>
      <p className="text-sm text-muted-foreground mb-4">
        How often the AI needed <strong>plato</strong>’s help, for every learner. Public at{' '}
        <a href="/v1/health/agents" className="underline">/v1/health/agents</a>.
        {report?.model ? ` Model: ${report.model}${report.version ? `, ${report.version}` : ''}.` : ''}
      </p>
      <Card>
        <CardContent>
          {!report ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Coach health over the last 7 and 30 days. A dash means too few to say.</caption>
                <thead>
                  <tr>
                    <th scope="col" className="text-left font-medium text-muted-foreground">What happened</th>
                    <th scope="col" className="px-2 text-right font-medium text-muted-foreground whitespace-nowrap">7 days</th>
                    <th scope="col" className="pl-2 text-right font-medium text-muted-foreground whitespace-nowrap">30 days</th>
                  </tr>
                </thead>
                <tbody>
                  <Rows title="Per 100 coach replies" rows={coachRows} />
                  <Rows title="Reply time" rows={timeRows} />
                  <Rows title="AI calls" rows={aiRows} />
                  <Rows title="Lessons (public only)" rows={lessonRows} />
                </tbody>
              </table>
              <p className="text-xs text-muted-foreground mt-3">— means too few in that window to say.</p>
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
