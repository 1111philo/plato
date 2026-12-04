/**
 * GitHub Pages Info plugin — source definitions.
 *
 * KEYWORDS: GitHub-related terms the planner checks for
 * SOURCES: API endpoints the query executor calls
 * ALLOWED_HOSTS: SSRF defense allowlist
 */

export const KEYWORDS = [
  'github',
  'github pages',
  'github.io',
  'gh-pages',
  'git',
  'repository',
  'repo',
  'commit',
  'branch',
  'pull request',
  'fork',
  'issue',
  'markdown',
  'readme',
  'jekyll',
  'front matter',
  '_config.yml',
  'static site',
  'custom domain',
  'github actions',
  'workflow',
  'codespaces',
  'github desktop',
];

/**
 * Source definitions. Each source has:
 * - id: unique identifier
 * - label: display name shown to learners
 * - kind: 'github-docs' | 'github-skills'
 * - base: API endpoint
 * - site: (github-docs) where the result paths live
 * - org: (github-skills) the GitHub org whose repositories are courses
 */
export const SOURCES = [
  {
    id: 'github-docs',
    label: 'GitHub Docs',
    kind: 'github-docs',
    base: 'https://docs.github.com/api/search/v1',
    site: 'https://docs.github.com',
  },
  {
    id: 'github-skills',
    label: 'GitHub Skills',
    kind: 'github-skills',
    base: 'https://api.github.com/search/repositories',
    org: 'skills',
  },
];

/**
 * SSRF defense: only these hosts are allowed. The query executor validates
 * every fetched URL against this list before making the request.
 */
export const ALLOWED_HOSTS = [
  'docs.github.com',
  'api.github.com',
];
