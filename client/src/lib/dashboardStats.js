// The Admin dashboard's lesson stats for a filtered group of people. The
// server sends everyone's totals, plus each person's share
// (`GET /v1/admin/stats/lessons?include=people`, `people` rows in
// `peopleColumns` order); this adds up the shares of the people who match,
// into the same shape as the server's totals, so the dashboard's sections
// show it unchanged. Pure; tested against the server's own computation
// (server/tests/routes/admin.test.js).

const round1 = (n) => +n.toFixed(1);
const pct = (part, whole) => (whole > 0 ? round1((part / whole) * 100) : null);

/**
 * `stats`: the server's response (totals, constants, `peopleColumns`,
 * `people`). `includes(userId)`: whether a person is in the filtered group.
 * `learners`: the learner accounts in the filtered group (the engagement
 * denominator, as on the server: learners only, staff excluded). A person in
 * the group with no row has started nothing.
 */
export function statsForPeople(stats, includes, learners) {
  const at = Object.fromEntries((stats.peopleColumns || []).map((k, i) => [k, i]));
  const rows = (stats.people || []).filter((r) => includes(r[at.userId]));
  const sum = (k) => rows.reduce((n, r) => n + (r[at[k]] || 0), 0);
  const withinTarget = sum('withinTarget');
  const overTarget = sum('overTarget');
  const exchangesWithin = sum('exchangesWithin');
  const exchangesOver = sum('exchangesOver');
  const durations = sum('durations');
  const totalCompletions = withinTarget + overTarget;
  const lessonsAvailable = stats.lessonsAvailable || 0;
  const learnerIds = new Set(learners);
  const learnerRows = rows.filter((r) => learnerIds.has(r[at.userId]));
  const activeLearners = learnerIds.size;
  const learnersStarted = learnerRows.length;
  const learnersCompletedHalf = lessonsAvailable > 0 ? learnerRows.filter((r) => r[at.completed] / lessonsAvailable > 0.5).length : 0;
  return {
    ...stats,
    totalCompletions,
    withinTarget,
    overTarget,
    extendedLessons: sum('extended'),
    avgExchangesPerCompletion: totalCompletions ? round1((exchangesWithin + exchangesOver) / totalCompletions) : null,
    avgExchangesWithinTarget: withinTarget ? round1(exchangesWithin / withinTarget) : null,
    avgExchangesOverTarget: overTarget ? round1(exchangesOver / overTarget) : null,
    avgDurationMinutes: durations ? round1(sum('durationMinutes') / durations) : null,
    activeLessons: sum('active'),
    activeLearners,
    learnersStarted,
    learnersCompletedHalf,
    pctStarted: pct(learnersStarted, activeLearners),
    pctCompletedHalf: pct(learnersCompletedHalf, activeLearners),
  };
}

/** The saved filters, keeping only the values the current filters still offer (a deleted group or field drops out). */
export function savedFiltersFor(saved, facets) {
  const out = {};
  for (const f of facets) {
    const want = Array.isArray(saved?.[f.key]) ? saved[f.key] : [];
    const kept = want.filter((v) => f.options.some((o) => o.value === v));
    if (kept.length) out[f.key] = kept;
  }
  return out;
}
