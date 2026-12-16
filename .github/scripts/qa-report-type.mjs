#!/usr/bin/env node
/**
 * The answer to a QA report's first question, "What is this?"
 * (qa_report.yml), as one of three kinds: bug, idea or log.
 *
 * qa-report-type.yml acts on it when the report opens (Bug or Feature issue
 * type, or a "Logged, thanks" comment and close), and qa-slack-message.mjs
 * shows it in the Slack header. Only the form's exact options count, so the
 * reporter's text can only ever produce one of these three words, or nothing.
 *
 *   ISSUE_BODY=… node .github/scripts/qa-report-type.mjs   prints bug, idea, log or nothing
 */
import { fileURLToPath } from 'node:url';
import { sections } from './check-issue-template.mjs';

export const KINDS = {
  "Something's broken (a bug)": 'bug',
  'An idea (a feature request)': 'idea',
  'Logging a test session (nothing to fix)': 'log',
};

export function reportKind(body = '') {
  return KINDS[(sections(body)['What is this?'] || '').trim()] || null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(reportKind(process.env.ISSUE_BODY) || '');
}
