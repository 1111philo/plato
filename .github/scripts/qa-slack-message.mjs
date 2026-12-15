#!/usr/bin/env node
/**
 * The Slack message for a QA report (qa-issue-slack.yml).
 *
 * Reads the issue form's `### <label>` sections with the same parser as
 * check-issue-template.mjs and lays out the fields QA triage needs at a
 * glance: which lesson (in the header), which plato and where in it, how the
 * tester approached it, page, device, who reported it, what happened, and
 * whether the report also carries a bug or a feature request. The expected
 * result, screenshots and Data Trace stay on the issue.
 *
 * Everything but the issue URL comes from the reporter, so it's escaped for
 * Slack (&, <, >): no @channel pings, no fake links.
 *
 *   ISSUE_TITLE=… ISSUE_URL=… ISSUE_NUMBER=… ISSUE_AUTHOR=… ISSUE_BODY=… \
 *     node .github/scripts/qa-slack-message.mjs   prints the Slack payload (JSON)
 */
import { fileURLToPath } from 'node:url';
import { sections } from './check-issue-template.mjs';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const answer = (found, label) => {
  const t = (found[label] || '').trim();
  return t && t !== '_No response_' ? t : '';
};

export function qaMessage({ title = '', url = '', number = '', author = '', body = '' }) {
  const found = sections(body);
  const what = answer(found, 'What happened?');
  const lesson = answer(found, 'Which lesson?');
  const fields = [
    ['Where', [answer(found, 'Which plato?'), answer(found, 'Where in plato?')].filter(Boolean).join(' · ')],
    ['Tested as', answer(found, 'Use case')],
    ['Page', answer(found, 'Page address')],
    ['Device', [answer(found, 'Device'), answer(found, 'Browser and version')].filter(Boolean).join(', ')],
    ['Reported by', author],
  ].filter(([, v]) => v).map(([k, v]) => ({ type: 'mrkdwn', text: `*${k}*\n${esc(clip(v, 200))}` }));

  const blocks = [
    { type: 'header', text: { type: 'plain_text', text: clip(`New QA report #${number}${lesson ? ` · ${lesson}` : ''}`, 150) } },
    { type: 'section', text: { type: 'mrkdwn', text: `*<${url}|${esc(clip(title, 200))}>*` } },
  ];
  if (fields.length) blocks.push({ type: 'section', fields });
  if (what) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*What happened?*\n${esc(clip(what, 500))}` } });
  const extras = [answer(found, 'Bug to report') && 'a bug report', answer(found, 'Feature request') && 'a feature request'].filter(Boolean);
  if (extras.length) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Also includes:* ${extras.join(' and ')}` } });
  blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: 'Expected result, screenshots and the Data Trace are on the issue.' }] });

  return { text: `New QA report #${number}: ${esc(title)}`, blocks };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const e = process.env;
  console.log(JSON.stringify(qaMessage({
    title: e.ISSUE_TITLE, url: e.ISSUE_URL, number: e.ISSUE_NUMBER, author: e.ISSUE_AUTHOR, body: e.ISSUE_BODY,
  })));
}
