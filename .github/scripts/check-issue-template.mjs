#!/usr/bin/env node
/**
 * Does an issue's body follow one of the issue forms (.github/ISSUE_TEMPLATE/*.yml)?
 *
 * GitHub only applies issue forms on github.com's "New issue" page. An issue
 * opened through the API or `gh issue create` (for example by an agent) can
 * have any body. issue-template-check.yml runs this on issues from people who
 * aren't maintainers and labels the ones that don't follow a form.
 *
 * A body follows a form when every required field of that form appears as the
 * form renders it, a `### <label>` heading, with an answer under it (not empty
 * and not "_No response_").
 *
 *   ISSUE_BODY="…" node .github/scripts/check-issue-template.mjs
 *   prints JSON: { ok, form?, missing? } and exits 0 either way.
 *
 * No dependencies: the forms are read with a small line scanner that only
 * needs `- type:` items, their `label:` and `required: true`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '..', 'ISSUE_TEMPLATE');

/** A form's name and the labels of its required fields. */
export function requiredFields(yaml) {
  const name = (yaml.match(/^name:\s*(.+)$/m) || [])[1]?.trim().replace(/^["']|["']$/g, '') || '';
  const fields = [];
  let item = null;
  for (const line of yaml.split('\n')) {
    if (/^\s*-\s+type:/.test(line)) { if (item?.required && item.label) fields.push(item.label); item = { label: '', required: false }; continue; }
    if (!item) continue;
    const label = line.match(/^\s+label:\s*(.+)$/);
    if (label && !item.label) item.label = label[1].trim().replace(/^["']|["']$/g, '');
    if (/^\s+required:\s*true\s*$/.test(line)) item.required = true;
  }
  if (item?.required && item.label) fields.push(item.label);
  return { name, fields };
}

/** Every issue form in the repository. */
export function loadForms(dir = TEMPLATES) {
  return readdirSync(dir).filter((f) => /\.ya?ml$/.test(f) && f !== 'config.yml')
    .map((f) => requiredFields(readFileSync(join(dir, f), 'utf8')))
    .filter((f) => f.fields.length);
}

/** The body's `### heading` sections: { heading: answer }. */
export function sections(body) {
  // No prototype: a heading like `### __proto__` or `### constructor` is just a key.
  const out = Object.create(null);
  let current = null;
  for (const line of String(body || '').replace(/\r\n/g, '\n').split('\n')) {
    const h = line.match(/^###\s+(.+?)\s*$/);
    if (h) { current = h[1]; out[current] = ''; continue; }
    if (current) out[current] += `${line}\n`;
  }
  return out;
}

const answered = (text) => {
  const t = (text || '').trim();
  return t !== '' && t !== '_No response_';
};

/** { ok: true, form } when the body follows a form; otherwise the closest form and what it's missing. */
export function checkBody(body, forms) {
  const found = sections(body);
  let best = null;
  for (const form of forms) {
    const missing = form.fields.filter((label) => !answered(found[label]));
    if (!missing.length) return { ok: true, form: form.name };
    if (!best || missing.length < best.missing.length) best = { ok: false, form: form.name, missing };
  }
  return best || { ok: true, form: null }; // no forms: nothing to enforce
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(checkBody(process.env.ISSUE_BODY || '', loadForms())));
}
