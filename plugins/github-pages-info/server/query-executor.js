/**
 * Query executor for the GitHub Pages Info plugin.
 *
 * Fetches from two source types:
 * 1. github-docs — GitHub Docs search (docs.github.com/api/search/v1), the
 *    same search the docs site uses. Public; needs `client_name`.
 * 2. github-skills — GitHub Skills courses: repositories in the `skills`
 *    org, through GitHub's repository search (unauthenticated, rate-limited).
 *
 * GitHub code search isn't used: it needs a token (401 without one).
 *
 * Fail-open: timeouts, fetch errors, and malformed responses return empty arrays.
 * SSRF defense: all URLs validated against ALLOWED_HOSTS before fetch.
 *
 * Trace mode (#595): given a recorder (`ctx.trace` on a traced lesson start),
 * every request goes through `trace.fetch`, which records its URL, status,
 * time and size. Without one, plain `fetch`.
 */

import { ALLOWED_HOSTS } from './sources.js';

const TIMEOUT_MS = 8000;
const MAX_DOCS_RESULTS = 5;
const MAX_SKILLS_RESULTS = 3;
const MAX_EXCERPT = 300;

/** Strip HTML tags (multiple passes for nested or malformed tags) and squash whitespace. */
export function stripHtml(text) {
  if (!text) return '';
  let result = String(text);
  let prev = '';
  while (result !== prev && /<[^>]*>/.test(result)) {
    prev = result;
    result = result.replace(/<[^>]*>/g, '');
  }
  return result.replace(/\s+/g, ' ').trim();
}

/** Throws unless the URL's host is in the allowlist. */
export function validateHost(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.includes(parsed.hostname)) {
    throw new Error(`Host ${parsed.hostname} not in allowlist`);
  }
}

async function fetchWithTimeout(url, options = {}, trace = null, purpose = '') {
  validateHost(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const init = { ...options, signal: controller.signal };
    return trace ? await trace.fetch(purpose, url, init) : await fetch(url, init);
  } finally {
    clearTimeout(timer);
  }
}

/** What a search is for, in a trace. */
function searchPurpose(source, query) {
  return `Search ${source.label || source.id} for “${query}”`;
}

/** GitHub Docs search hits → [{ url, title, excerpt }]. Paths are made absolute on the docs site. */
export function parseDocsHits(data, site) {
  if (!Array.isArray(data?.hits)) return [];
  return data.hits.map((hit) => {
    const path = typeof hit.url === 'string' ? hit.url : '';
    const url = path.startsWith('/') ? `${site}${path}` : '';
    const content = hit.highlights?.content?.[0] || hit.content || '';
    const crumbs = stripHtml(hit.breadcrumbs || '');
    const excerpt = stripHtml(content).slice(0, MAX_EXCERPT);
    return { url, title: stripHtml(hit.title || ''), excerpt: crumbs ? `${crumbs}: ${excerpt}` : excerpt };
  }).filter((r) => r.url && r.title);
}

/** Repository search items → [{ url, title, excerpt }], GitHub Skills courses only. */
export function parseSkillsRepos(data, org) {
  if (!Array.isArray(data?.items)) return [];
  return data.items
    .filter((item) => item?.owner?.login?.toLowerCase() === org.toLowerCase() && !item.archived)
    .map((item) => ({
      url: item.html_url || '',
      title: `GitHub Skills: ${stripHtml(item.name || '')}`,
      excerpt: stripHtml(item.description || '').slice(0, MAX_EXCERPT),
    }))
    .filter((r) => /^https:\/\/github\.com\//.test(r.url) && r.title);
}

async function queryGitHubDocs(source, query, trace) {
  try {
    const url = new URL(source.base);
    url.searchParams.set('version', 'dotcom');
    url.searchParams.set('language', 'en');
    url.searchParams.set('client_name', 'plato');
    url.searchParams.set('query', query);
    url.searchParams.set('size', String(MAX_DOCS_RESULTS));
    const res = await fetchWithTimeout(url.toString(), { headers: { Accept: 'application/json' } }, trace, searchPurpose(source, query));
    if (!res.ok) return [];
    return parseDocsHits(await res.json(), source.site);
  } catch {
    return []; // fail open
  }
}

async function queryGitHubSkills(source, query, trace) {
  try {
    const url = new URL(source.base);
    url.searchParams.set('q', `${query} org:${source.org}`);
    url.searchParams.set('per_page', String(MAX_SKILLS_RESULTS));
    const res = await fetchWithTimeout(url.toString(), {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'plato-github-pages-info-plugin' },
    }, trace, searchPurpose(source, query));
    if (!res.ok) return [];
    return parseSkillsRepos(await res.json(), source.org);
  } catch {
    return []; // fail open
  }
}

async function querySource(source, query, trace) {
  switch (source.kind) {
    case 'github-docs': return queryGitHubDocs(source, query, trace);
    case 'github-skills': return queryGitHubSkills(source, query, trace);
    default: return [];
  }
}

/**
 * Execute a query plan from the planner agent.
 * @param {Array} queries - [{ text, sources: ['github-docs', 'github-skills'] }]
 * @param {Array} availableSources - SOURCES from sources.js
 * @param {object} [trace] - the host's recorder on a traced lesson start (`ctx.trace`); omit otherwise
 * @returns {Promise<Array>} - [{ query, results: [{ url, title, excerpt }] }]
 */
export async function executeQueries(queries, availableSources, trace = null) {
  const results = [];
  for (const q of queries) {
    const wanted = Array.isArray(q.sources) ? q.sources : [];
    const sourceResults = await Promise.all(availableSources.filter((s) => wanted.includes(s.kind)).map((s) => querySource(s, q.text, trace)));
    const seen = new Set();
    const queryResults = [];
    for (const item of sourceResults.flat()) {
      if (item.url && !seen.has(item.url)) { seen.add(item.url); queryResults.push(item); }
    }
    results.push({ query: q.text, results: queryResults });
  }
  return results;
}
