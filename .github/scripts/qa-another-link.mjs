#!/usr/bin/env node
/**
 * "File another from this session": a New issue link to the QA report form,
 * prefilled with this report's session context (lesson, which plato, where,
 * use case, device, browser), so a second finding from the same session
 * doesn't mean typing it all again. One finding per report stays the rule.
 *
 * GitHub prefills an issue form's fields from query parameters named by the
 * field's `id`. Only the context fields are carried over, never what happened,
 * a trace or screenshots. An answer left blank ("_No response_") is left out.
 *
 *   REPO=owner/name ISSUE_BODY=… node .github/scripts/qa-another-link.mjs   prints the URL
 */
import { fileURLToPath } from 'node:url';

/** Form field id → the heading GitHub writes for it (qa_report.yml). */
export const CARRY = Object.freeze({
  lesson: 'Which lesson?',
  site: 'Which plato?',
  area: 'Where in plato?',
  'use-case': 'Use case',
  device: 'Device',
  browser: 'Browser and version',
});

/** The first answer under each `### heading`. */
function answers(body = '') {
  const out = Object.create(null);
  let current = null;
  for (const line of String(body || '').replace(/\r\n/g, '\n').split('\n')) {
    const h = line.match(/^###\s+(.+?)\s*$/);
    if (h) { current = Object.hasOwn(out, h[1]) ? null : h[1]; if (current) out[current] = ''; continue; }
    if (current) out[current] += `${line}\n`;
  }
  return out;
}

export function anotherLink(repo, body) {
  const a = answers(body);
  const q = new URLSearchParams({ template: 'qa_report.yml' });
  for (const [id, heading] of Object.entries(CARRY)) {
    const v = (a[heading] || '').trim();
    if (v && v !== '_No response_') q.set(id, v.slice(0, 300));
  }
  return `https://github.com/${repo}/issues/new?${q}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(anotherLink(process.env.REPO, process.env.ISSUE_BODY));
}
