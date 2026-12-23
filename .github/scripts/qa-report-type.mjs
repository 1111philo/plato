#!/usr/bin/env node
/**
 * The answer to a QA report's first question, "What is this?"
 * (qa_report.yml), as one of three kinds: bug, idea or log.
 *
 * qa-report-type.yml acts on it when the report opens (Bug or Feature issue
 * type, or a "Logged, thanks." comment and close), and qa-slack-message.mjs
 * shows it in the Slack header. Only the form's exact options count, so the
 * reporter's text can only ever produce one of these three words, or nothing.
 *
 * Only the first "### What is this?" section counts. GitHub writes the form's
 * answers in form order and this question is first, so a later heading with
 * the same name can only come from text the reporter typed (a pasted report,
 * say) and must not turn a bug into a log that gets closed.
 *
 *   ISSUE_BODY=… node .github/scripts/qa-report-type.mjs   prints bug, idea, log or nothing
 */
import { fileURLToPath } from 'node:url';

export const QUESTION = 'What is this?';
export const KINDS = Object.freeze(Object.assign(Object.create(null), {
  "Something's broken (a bug)": 'bug',
  'An idea (a feature request)': 'idea',
  'Logging a test session (nothing to fix)': 'log',
}));

/** The text under the first `### What is this?` heading, trimmed ('' if none). */
export function firstAnswer(body = '') {
  let inside = false;
  const lines = [];
  for (const line of String(body || '').replace(/\r\n/g, '\n').split('\n')) {
    const h = line.match(/^###\s+(.+?)\s*$/);
    if (h) {
      if (inside) break;
      if (h[1] === QUESTION) inside = true;
    } else if (inside) {
      lines.push(line);
    }
  }
  return lines.join('\n').trim();
}

export function reportKind(body = '') {
  const answer = firstAnswer(body);
  return Object.hasOwn(KINDS, answer) ? KINDS[answer] : null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(reportKind(process.env.ISSUE_BODY) || '');
}
