#!/usr/bin/env node
/**
 * Drafts for qa-split.yml: a QA report's optional "Bug to report" and
 * "Feature request" answers, each laid out as its own bug report or feature
 * request, so the tester doesn't have to file twice.
 *
 * Each draft's body follows its form (bug_report.yml, feature_request.yml)
 * heading for heading, so it reads like one filed from the New issue page and
 * passes check-issue-template.mjs. Answers the QA form doesn't collect (bug
 * steps, a feature's audience) or the tester left blank (the page address,
 * optional on the QA form but required on the bug form) say so instead of
 * being made up.
 *
 * Reporter text can't @-mention anyone through a draft: a zero-width space
 * follows each @, so a bot-opened issue never pings people on a tester's
 * behalf. prefillUrl opens the same draft on the New issue page for a person
 * to check and submit. It carries only the tester's real answers, never those
 * "not collected" notes, so a required field left empty (Steps to reproduce,
 * Page address) has to be filled in before GitHub accepts the issue. Long
 * answers are clipped so the link stays under GitHub's URL limit.
 *
 *   ISSUE_NUMBER=… ISSUE_URL=… ISSUE_BODY=… REPO=owner/name \
 *     node .github/scripts/qa-split.mjs   prints the drafts (JSON array)
 */
import { fileURLToPath } from 'node:url';
import { sections } from './check-issue-template.mjs';

const NONE = '_No response_';
const answer = (found, label) => {
  const t = (found[label] || '').trim();
  return t && t !== NONE ? t : '';
};
const noPing = (s) => s.replace(/@(?=[\w-])/g, '@\u200b');
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const firstLine = (s) => s.split('\n').map((l) => l.trim()).find(Boolean) || '';
const section = (label, text) => `### ${label}\n\n${text || NONE}`;
// A note in place of an answer the QA report doesn't have; never prefilled.
const missing = (text) => ({ missing: text });
const shown = (v) => (v && typeof v === 'object' ? v.missing : v);

// Field ids of the target form, used as New issue prefill keys.
const PREFILL = {
  bug: { 'What happened?': 'what-happened', "Why can't this be fixed by updating lesson content?": 'lesson-content', 'Steps to reproduce': 'steps', 'What did you expect to happen?': 'expected', 'Page address': 'page', 'Browser and version': 'browser', 'Anything else?': 'context' },
  feature: { 'What problem would this solve?': 'problem', 'What would you like to happen?': 'solution', 'Could lesson content do this instead?': 'lesson-content', 'Anything else?': 'context' },
};

function prefillUrl(repo, kind, title, parts) {
  const q = new URLSearchParams({ template: kind === 'bug' ? 'bug_report.yml' : 'feature_request.yml', title });
  for (const [label, value] of parts) {
    const id = PREFILL[kind][label];
    if (id && typeof value === 'string' && value) q.set(id, clip(value, 1200));
  }
  return `https://github.com/${repo}/issues/new?${q}`;
}

export function qaDrafts({ number = '', url = '', body = '', repo = '1111philo/plato' }) {
  const f = sections(body);
  const a = (label) => noPing(answer(f, label));
  const ref = `QA report #${number}`;
  const origin = [
    `Drafted from ${ref}${url ? ` (${url})` : ''}.`,
    ['Which plato?', 'Where in plato?', 'Which lesson?', 'Use case'].map((l) => a(l) && `- ${l} ${a(l)}`).filter(Boolean).join('\n'),
    a('What happened?') && `What the tester saw:\n\n${a('What happened?')}`,
  ].filter(Boolean).join('\n\n');
  const drafts = [];

  const bug = a('Bug to report');
  if (bug) {
    const parts = [
      ['What happened?', bug],
      ["Why can't this be fixed by updating lesson content?", a('Could updating lesson content fix this?') || missing(`_Not answered in ${ref}._`)],
      ['Steps to reproduce', missing(`_The QA form doesn't ask for steps. See ${ref} and its Data Trace, if one is attached._`)],
      ['What did you expect to happen?', a('What did you expect to happen?')],
      ['Where in plato?', a('Where in plato?')],
      ['Page address', a('Page address') || missing(`_Not given in ${ref}${a('Which plato?') ? ` (which plato: ${a('Which plato?')})` : ''}._`)],
      ['Device', a('Device')],
      ['Browser and version', a('Browser and version')],
      ['Screenshots', a('Screenshots')],
      ['Data Trace (optional, most helpful for problems in a lesson)', a('Data Trace (optional, most helpful for problems in a lesson)')],
      ['Anything else?', origin],
    ];
    const title = clip(firstLine(bug), 80) || `Bug from ${ref}`;
    drafts.push({ kind: 'bug', label: 'bug report', title, type: 'Bug', labels: ['from-qa'], body: parts.map(([l, v]) => section(l, shown(v))).join('\n\n'), prefillUrl: prefillUrl(repo, 'bug', title, parts) });
  }

  const feature = a('Feature request');
  if (feature) {
    const parts = [
      ['What problem would this solve?', feature],
      ['Who is it for?', missing('_Not asked on the QA form; set this when triaging._')],
      ['What would you like to happen?', missing('_The tester described the idea in one box (above); add the proposed behavior when triaging._')],
      ['Could lesson content do this instead?', a('Could updating lesson content fix this?')],
      ["Alternatives you've considered", ''],
      ['Anything else?', origin],
    ];
    const title = clip(firstLine(feature), 80) || `Feature request from ${ref}`;
    drafts.push({ kind: 'feature', label: 'feature request', title, type: 'Feature', labels: ['from-qa'], body: parts.map(([l, v]) => section(l, shown(v))).join('\n\n'), prefillUrl: prefillUrl(repo, 'feature', title, parts) });
  }
  return drafts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const e = process.env;
  console.log(JSON.stringify(qaDrafts({ number: e.ISSUE_NUMBER, url: e.ISSUE_URL, body: e.ISSUE_BODY, repo: e.REPO })));
}
