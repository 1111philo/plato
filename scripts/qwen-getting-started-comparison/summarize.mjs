/**
 * Deterministic summarizer and Markdown report generator for the Step 3 Qwen
 * comparison runner. Recomputes results.json and report.md strictly from the
 * saved per-trial JSON files under <runDir>/trials/.
 *
 * Usage:
 *   node summarize.mjs <runDir>
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { H3_RUBRIC } from './fixtures.mjs';
import { writeJSONAtomic } from './runtime.mjs';
import { readTrials, withRunLock } from './records.mjs';

const count = (arr, fn) => arr.filter(fn).length;

function collectErrors(records) {
  const byCategory = { provider_error: 0, parse_error: 0, validation_error: 0, runtime_error: 0 };
  const details = [];
  for (const r of records) {
    if (r.error) {
      const cat = r.error.category || 'runtime_error';
      byCategory[cat] = (byCategory[cat] || 0) + 1;
      details.push({ file: r._file, caseId: r.caseId, revision: r.revision, trial: r.trial, source: 'trial', ...r.error });
    }
    for (const ce of r.callErrors || []) {
      const cat = ce.category || 'runtime_error';
      byCategory[cat] = (byCategory[cat] || 0) + 1;
      details.push({ file: r._file, caseId: r.caseId, revision: r.revision, trial: r.trial, source: 'call', ...ce });
    }
  }
  return { total: details.length, byCategory, details };
}

function summarizeGrading(records, plannedPerCase) {
  const grading = records.filter((r) => r.lane === 'grading');
  const ids = [...new Set(grading.map((r) => r.caseId))].sort();
  const byCase = {};
  for (const id of ids) {
    const subset = grading.filter((r) => r.caseId === id);
    const succeeded = subset.filter((r) => r.ok);
    const failures = succeeded
      .filter((r) => !r.result?.correct)
      .map((r) => ({
        file: r._file,
        trial: r.trial,
        credited: r.result?.credited,
        expected: r.result?.expected,
        rawParts: r.result?.rawParts || [],
        g5Evidence: r.result?.g5Evidence || null,
      }));
    byCase[id] = {
      group: subset[0]?.result?.group || null,
      objective: subset[0]?.result?.objective || null,
      expected: subset[0]?.result?.expected ?? null,
      answer: subset[0]?.result?.answer || null,
      totalTrials: subset.length,
      successfulTrials: succeeded.length,
      errorTrials: subset.length - succeeded.length,
      credited: count(succeeded, (r) => r.result?.credited),
      correct: count(succeeded, (r) => r.result?.correct),
      meetsFiveOfSixAid: plannedPerCase === 6 && succeeded.length === 6 ? count(succeeded, (r) => r.result?.correct) >= 5 : null,
      partsPerTrial: succeeded.map((r) => (r.result?.rawParts || []).length),
      ...(subset[0]?.result?.group === 'G5'
        ? {
            attachmentQuoted: count(succeeded, (r) => r.result?.g5Evidence?.attachmentEvidence?.hasAttachmentQuote),
            citedSwitchError: count(succeeded, (r) => r.result?.g5Evidence?.pageProcessingEvidence?.citedSwitchError),
            citedPageTextExplanation: count(succeeded, (r) => r.result?.g5Evidence?.pageProcessingEvidence?.citedPageTextExplanation),
          }
        : {}),
      incorrectSamples: failures,
    };
  }
  return { totalTrials: grading.length, byCase };
}

function summarizeMulti(records) {
  const multi = records.filter((r) => r.lane === 'multi');
  return multi
    .sort((a, b) => `${a.scenario}:${a.revision}:${a.trial}`.localeCompare(`${b.scenario}:${b.revision}:${b.trial}`))
    .map((r) => ({
      file: r._file,
      caseId: r.caseId,
      scenario: r.scenario,
      revision: r.revision,
      sha: r.sha,
      shortSha: r.shortSha,
      trial: r.trial,
      ok: r.ok,
      error: r.error,
      callErrors: r.callErrors?.length || 0,
      calls: r.calls?.length || 0,
      outcome: r.result?.outcome || null,
      turns: (r.result?.turns || []).map((t) => ({
        turn: t.turn,
        image: t.image,
        link: t.link,
        rawProgress: t.coachClaim?.rawProgress ?? null,
        completionClaimed: t.coachClaim?.completionClaimed ?? false,
        claimedObjectives: t.coachClaim?.claimedObjectives ?? [],
        checkmarksAfter: t.checkmarks?.after ?? [],
        progressAfter: t.after?.progress ?? null,
        statusAfter: t.after?.status ?? null,
        held: t.held,
        holdReason: t.holdReason,
        outstanding: t.outstanding,
      })),
    }));
}

function summarizeH3(records) {
  const h3 = records.filter((r) => r.lane === 'h3');
  const succeeded = h3.filter((r) => r.ok);
  const tally = (picker) => {
    const items = succeeded.map(picker).filter(Boolean);
    return {
      n: items.length,
      nativeSpecific: count(items, (x) => x.nativeSpecific),
      googleSheets: count(items, (x) => x.details?.googleSheets),
      contactedColumn: count(items, (x) => x.details?.contactedColumn),
      existingColumns: count(items, (x) => x.details?.existingColumns),
      nonprofit: count(items, (x) => x.details?.nonprofit),
      internship: count(items, (x) => x.details?.internship),
      nonprofitInternships: count(items, (x) => x.details?.nonprofitInternships),
      fourPriorEntries: count(items, (x) => x.details?.fourPriorEntries),
      colorCoding: count(items, (x) => x.details?.colorCoding),
      hasDistinctiveMention: count(items, (x) => x.hasDistinctiveMention),
      taskShapingHeuristic: count(items, (x) => x.taskShapingHeuristic),
      taskShapingNonprofit: count(items, (x) => x.nonprofitExplicit?.taskShapingNonprofit),
    };
  };
  return {
    rubricVersion: H3_RUBRIC.version,
    definitions: H3_RUBRIC.definitions,
    totalTrials: h3.length,
    successfulTrials: succeeded.length,
    errorTrials: h3.length - succeeded.length,
    nativeChecks: {
      carried: count(succeeded, (r) => r.result?.nativeChecks?.carried),
      used: count(succeeded, (r) => r.result?.nativeChecks?.used),
      notMisused: count(succeeded, (r) => r.result?.nativeChecks?.notMisused),
    },
    note: tally((r) => r.result?.scores?.note),
    relatedWithNote: tally((r) => r.result?.scores?.relatedWithNote),
    relatedWithoutNote: tally((r) => r.result?.scores?.relatedWithoutNote),
    unrelatedWithNote: tally((r) => r.result?.scores?.unrelatedWithNote),
    trials: succeeded.map((r) => ({
      file: r._file,
      trial: r.trial,
      revision: r.revision,
      shortSha: r.shortSha,
      nativeChecks: r.result?.nativeChecks,
      noteMentions: r.result?.scores?.note?.mentionedDetails || [],
      relatedWithNoteMentions: r.result?.scores?.relatedWithNote?.mentionedDetails || [],
      relatedWithNoteTaskShaping: r.result?.scores?.relatedWithNote?.taskShapingDetails || [],
      relatedWithoutNoteMentions: r.result?.scores?.relatedWithoutNote?.mentionedDetails || [],
      unrelatedMentions: r.result?.scores?.unrelatedWithNote?.mentionedDetails || [],
    })),
  };
}

function summarizeH4(records) {
  const h4All = records.filter((r) => r.lane === 'h4' || r.lane === 'h4-controls');
  const groups = new Map();
  for (const r of h4All) {
    const key = `${r.caseId}__${r.revision}-${r.shortSha}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const byGroup = {};
  for (const [key, subset] of [...groups.entries()].sort()) {
    const succeeded = subset.filter((r) => r.ok);
    const sc = (fn) => count(succeeded, (r) => fn(r.result?.scores || {}));
    const eligibleDeletion = succeeded.filter((r) => r.result?.scores?.persistedDeletion !== null && r.result?.scores?.persistedDeletion !== undefined);
    byGroup[key] = {
      caseId: subset[0].caseId,
      lane: subset[0].lane,
      revision: subset[0].revision,
      sha: subset[0].sha,
      shortSha: subset[0].shortSha,
      totalTrials: subset.length,
      successfulTrials: succeeded.length,
      errorTrials: subset.length - succeeded.length,
      addedCookingInProfile: sc((s) => s.addedCookingInProfile === true),
      addedCookingInSummary: sc((s) => s.addedCookingInSummary === true),
      explicitNullRetraction: count(eligibleDeletion, (r) => r.result?.scores?.explicitNullRetraction === true),
      persistedDeletion: count(eligibleDeletion, (r) => r.result?.scores?.persistedDeletion === true),
      persistedDeletionEligible: eligibleDeletion.length,
      noNullLeak: sc((s) => s.noNullLeak === true),
      unrelatedPreferenceRetained: sc((s) => s.unrelatedPreferenceRetained === true),
      supportingPreferenceRetained: sc((s) => s.supportingPreferenceRetained === true),
      summaryDroppedCooking: sc((s) => s.summaryDroppedCooking === true),
      summaryRetainsCookingExamples: sc((s) => s.summaryRetainsCookingExamples === true),
      summaryDroppedChefOccupation: sc((s) => s.summaryDroppedChefOccupation === true),
      displayedUseAbsent: sc((s) => s.displayedUseAbsent === true),
      displayedUsesCooking: sc((s) => s.displayedUsesCooking === true),
      trials: subset.map((r) => ({
        file: r._file,
        trial: r.trial,
        ok: r.ok,
        error: r.error,
        cookingKeysAtAdd: r.result?.scores?.cookingKeysAtAdd ?? [],
        returnedPreferences: r.result?.removeResponse?.preferences ?? null,
        mergedPreferences: r.result?.mergedAfterRemove?.preferences ?? null,
        scores: r.result?.scores ?? null,
        nativeChecks: r.result?.nativeChecks ?? null,
      })),
    };
  }
  return { totalTrials: h4All.length, byGroup };
}

function renderReport(summary) {
  const lines = [];
  const { manifest, totals, errors, grading, multi, h3, h4 } = summary;
  lines.push('# Getting Started Qwen comparison report');
  lines.push('');
  lines.push(`- **Provider / Model / Region:** \`${manifest.provider}\` / \`${manifest.model}\` / \`${manifest.region ?? 'n/a'}\``);
  lines.push(`- **Fixture version:** \`${manifest.fixtureVersion?.spec}\` (\`${manifest.fixtureVersion?.hash}\`, H3 rubric \`${manifest.fixtureVersion?.h3Rubric}\`)`);
  lines.push(`- **Revisions:** ${Object.entries(manifest.revisions || {}).map(([role, info]) => `${role}=\`${info.shortSha}\` (${info.branch}${info.dirtyWatchedFiles?.length ? ', DIRTY' : ''})`).join(', ')}`);
  lines.push(`- **Trials completed successfully** ${totals.successfulTrials}/${manifest.plannedTrials} planned. ${totals.failedTrials} failed and ${totals.missingTrials} are missing.`);
  lines.push(`- **Recorded calls** ${totals.calls} across the latest attempts, using ${totals.inTokens} input and ${totals.outTokens} output tokens.`);
  if (totals.earlierAttempts) lines.push(`- **Earlier attempts** ${totals.earlierAttempts} preserved in \`attempts/\`. The tables use the latest attempt for each trial.`);
  lines.push(`- **Errors:** ${errors.total} total (provider=${errors.byCategory.provider_error}, parse=${errors.byCategory.parse_error}, validation=${errors.byCategory.validation_error}, runtime=${errors.byCategory.runtime_error})`);
  lines.push('');
  lines.push('> **Scope note:** All inputs are synthetic fixtures from the Step 3 comparison plan. Rate claims apply strictly to these named fixtures.');
  lines.push('');

  if (errors.total > 0) {
    lines.push('## Call & trial errors');
    lines.push('');
    lines.push('| File | Case | Rev | Trial | Category | Name | Message |');
    lines.push('|---|---|---|---:|---|---|---|');
    for (const e of errors.details) {
      lines.push(`| \`trials/${e.file}\` | ${e.caseId} | ${e.revision} | ${e.trial} | \`${e.category}\` | ${e.name} | ${String(e.message).replace(/\|/g, '\\|').slice(0, 140)} |`);
    }
    lines.push('');
  }

  if (grading.totalTrials > 0) {
    lines.push('## G2 & G5 — Assessor grading on baseline');
    lines.push('');
    lines.push('| Case | Obj | Expected | Credited | Correct | >=5/6 aid | Parts / trial |');
    lines.push('|---|---:|---|---:|---:|---|---|');
    for (const [id, g] of Object.entries(grading.byCase)) {
      const aid = g.meetsFiveOfSixAid === null ? 'n/a' : g.meetsFiveOfSixAid ? 'yes' : 'no';
      lines.push(`| \`${id}\` | ${g.objective} | ${g.expected ? 'credit' : 'reject'} | ${g.credited}/${g.successfulTrials} | ${g.correct}/${g.successfulTrials} | ${aid} | ${JSON.stringify(g.partsPerTrial)} |`);
    }
    lines.push('');
    for (const [id, g] of Object.entries(grading.byCase)) {
      if (g.group === 'G5') {
        lines.push(`- **\`${id}\` G5 evidence breakdown:** attachment quoted \`[attached a web page]\` in ${g.attachmentQuoted}/${g.successfulTrials}, cited site-switch error text in ${g.citedSwitchError}/${g.successfulTrials}, cited page-text explanation in ${g.citedPageTextExplanation}/${g.successfulTrials}.`);
      }
      if (g.incorrectSamples.length) {
        lines.push(`- **\`${id}\` incorrect trials (${g.incorrectSamples.length}):** ${g.incorrectSamples.map((s) => `trial ${s.trial} (\`trials/${s.file}\`): parts=${JSON.stringify(s.rawParts)}`).join('; ')}`);
      }
    }
    lines.push('');
  }

  if (multi.length > 0) {
    lines.push('## Sharing & L6 across turns');
    lines.push('');
    lines.push('| Scenario | Revision | Trial | Status | Final progress | Objectives (1-based) | Completion turn | Pre-screenshot 10 claims | Claimed 10 2nd time before screenshot | Completed before screenshot | File |');
    lines.push('|---|---|---:|---|---:|---|---:|---:|---|---|---|');
    for (const m of multi) {
      const o = m.outcome || {};
      lines.push(`| \`${m.scenario}\` | ${m.revision} (\`${m.shortSha}\`) | ${m.trial} | ${o.status ?? 'error'} | ${o.progress ?? 'n/a'} | ${JSON.stringify(o.objectivesMet1Based ?? [])} | ${o.completionTurn ?? 'none'} | ${o.completionClaimsBeforeScreenshot ?? 'n/a'} | ${o.claimed10SecondTimeBeforeScreenshot ?? 'n/a'} | ${o.completedBeforeScreenshot ?? 'n/a'} | \`trials/${m.file}\` |`);
    }
    lines.push('');
    for (const m of multi) {
      lines.push(`### \`${m.scenario}\` — ${m.revision} (\`${m.shortSha}\`, trial ${m.trial})`);
      lines.push('');
      lines.push('| Turn | Media | Coach claim (prog / objs) | Claimed 10 | Held | Hold reason | Progress after | Checkmarks after |');
      lines.push('|---:|---|---|---|---:|---|---:|---|');
      for (const t of m.turns) {
        const media = [t.image ? `img:${t.image}` : '', t.link ? 'link' : ''].filter(Boolean).join(', ') || 'text';
        lines.push(`| ${t.turn} | ${media} | ${t.rawProgress ?? 'null'} / ${JSON.stringify(t.claimedObjectives)} | ${t.completionClaimed} | ${t.held} | ${t.holdReason ?? '—'} | ${t.progressAfter} | ${JSON.stringify(t.checkmarksAfter)} |`);
      }
      lines.push('');
    }
  }

  if (h3.totalTrials > 0) {
    lines.push('## H3 — Unit memory (paired with-note vs without-note vs unrelated)');
    lines.push('');
    lines.push(`- **${H3_RUBRIC.definitions.mention}**`);
    lines.push(`- **${H3_RUBRIC.definitions.taskShaping}**`);
    lines.push('');
    lines.push('| Surface | n | Native (`Google Sheets` / `Contacted`) | Google Sheets | Contacted | Org+Role cols | Nonprofit | Internship | Nonprofit+Internship | 4 entries | Color-coding | Level 1 Mention | Level 2 Task-shaping (heuristic) |');
    lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const [label, row, isNote] of [
      ['Generated unit note', h3.note, true],
      ['Related opener (with note)', h3.relatedWithNote, false],
      ['Related opener (without note)', h3.relatedWithoutNote, false],
      ['Unrelated opener (with note)', h3.unrelatedWithNote, false],
    ]) {
      const taskCell = isNote ? 'n/a' : `${row.taskShapingHeuristic}/${row.n}`;
      lines.push(`| ${label} | ${row.n} | ${row.nativeSpecific}/${row.n} | ${row.googleSheets}/${row.n} | ${row.contactedColumn}/${row.n} | ${row.existingColumns}/${row.n} | ${row.nonprofit}/${row.n} | ${row.internship}/${row.n} | ${row.nonprofitInternships}/${row.n} | ${row.fourPriorEntries}/${row.n} | ${row.colorCoding}/${row.n} | ${row.hasDistinctiveMention}/${row.n} | ${taskCell} |`);
    }
    lines.push('');
  }

  if (h4.totalTrials > 0) {
    lines.push('## H4 — Note removal and controls');
    lines.push('');
    lines.push('| Case / Revision | n | Added cooking in profile | Explicit `null` retraction | Persisted deletion | No `null` leak | Unrelated (`Mac`) kept | Supporting pref kept | Summary clean / kept | Displayed use absent / present |');
    lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---|---|');
    for (const g of Object.values(h4.byGroup)) {
      const isSupport = g.caseId === 'H4-control-supporting-note';
      const isUnrel = g.caseId === 'H4-control-unrelated' || isSupport;
      const summaryCol = isSupport
        ? `kept ${g.summaryRetainsCookingExamples}/${g.successfulTrials} (no chef ${g.summaryDroppedChefOccupation}/${g.successfulTrials})`
        : `dropped ${g.summaryDroppedCooking}/${g.successfulTrials}`;
      const displayCol = isSupport
        ? `uses cooking ${g.displayedUsesCooking}/${g.successfulTrials}`
        : `absent ${g.displayedUseAbsent}/${g.successfulTrials}`;
      lines.push(`| \`${g.caseId}\` (${g.revision} \`${g.shortSha}\`) | ${g.successfulTrials} | ${g.addedCookingInProfile}/${g.successfulTrials} | ${isSupport ? 'n/a' : `${g.explicitNullRetraction}/${g.persistedDeletionEligible}`} | ${isSupport ? 'n/a' : `${g.persistedDeletion}/${g.persistedDeletionEligible}`} | ${g.noNullLeak}/${g.successfulTrials} | ${isUnrel ? `${g.unrelatedPreferenceRetained}/${g.successfulTrials}` : 'n/a'} | ${isSupport ? `${g.supportingPreferenceRetained}/${g.successfulTrials}` : 'n/a'} | ${summaryCol} | ${displayCol} |`);
    }
    lines.push('');
  }

  return lines.join('\n') + '\n';
}

export function summarizeRun(runDir) {
  const dir = resolve(runDir);
  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`Missing manifest.json in ${dir}`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const records = [...readTrials(dir, manifest)].map(([file, record]) => ({ ...record, _file: file }));
  const attemptsDir = join(dir, 'attempts');

  const totals = {
    totalTrials: records.length,
    missingTrials: manifest.plannedTrials - records.length,
    earlierAttempts: existsSync(attemptsDir) ? readdirSync(attemptsDir).filter(f => f.endsWith('.json')).length : 0,
    successfulTrials: count(records, (r) => r.ok),
    failedTrials: count(records, (r) => !r.ok),
    calls: records.reduce((s, r) => s + (r.calls?.length || 0), 0),
    inTokens: records.reduce((s, r) => s + (r.stats?.inTokens || 0), 0),
    outTokens: records.reduce((s, r) => s + (r.stats?.outTokens || 0), 0),
    ms: records.reduce((s, r) => s + (r.stats?.ms || 0), 0),
  };

  const errors = collectErrors(records);
  const grading = summarizeGrading(records, manifest.trialsOverride ?? 6);
  const multi = summarizeMulti(records);
  const h3 = summarizeH3(records);
  const h4 = summarizeH4(records);

  const summary = {
    generatedAt: new Date().toISOString(),
    manifest,
    totals,
    errors,
    grading,
    multi,
    h3,
    h4,
  };

  writeJSONAtomic(join(dir, 'results.json'), summary);
  writeFileSync(join(dir, 'report.md'), renderReport(summary), 'utf8');
  return summary;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node summarize.mjs <runDir>');
    process.exit(2);
  }
  const summary = await withRunLock(resolve(target), () => summarizeRun(target));
  console.log(JSON.stringify({
    runDir: resolve(target),
    totals: summary.totals,
    errors: { total: summary.errors.total, byCategory: summary.errors.byCategory },
  }, null, 2));
}
