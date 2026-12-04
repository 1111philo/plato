# plugins/github-pages-info/ — Claude / agent instructions

Lesson enrichment for courses whose materials are published on GitHub Pages, and
for lessons where learners work on GitHub (Markdown, repositories, pull requests,
Pages, Actions). Built the same way as `plugins/wordpress-info/`. At lesson start
it adds up-to-date context from:
1. GitHub Docs (`docs.github.com/api/search/v1`, the docs site's own search; public,
   needs `client_name=plato`)
2. GitHub Skills courses (`api.github.com/search/repositories`, `org:skills`;
   unauthenticated, 10 searches a minute per server IP)

GitHub code search is deliberately not used: it returns 401 without a token.

## Architecture

The same three steps as wordpress-info, triggered by the `lessonStarted` hook:

1. **Planner** (`prompts/github-pages-info-planner.md`): does the learner *do*
   something on GitHub in this lesson? If so, 1-3 searches phrased like GitHub
   Docs titles, each with sources `github-docs` and, for at most one, `github-skills`.
   Returns `{ shouldEnrich, reasoning, queries: [{ text, sources }] }`.
2. **Query executor** (`server/query-executor.js`): runs each search against the
   chosen sources in parallel. Returns `[{ url, title, excerpt }]` per search.
   The handler caps the plan at 3 searches.
3. **Synthesizer** (`prompts/github-pages-info-synthesizer.md`): about 250 words
   for the coach: the steps and where they are in GitHub's interface, the naming
   rules that trip beginners up, the Markdown the lesson needs, and one GitHub
   Skills course if one fits. Returns `{ context, reasoning }`.

The handler returns `{ pluginId, label: 'GitHub Docs', context, reasoning, sources }`.
The host stores it on `lessonKB.enrichments`, gives it to the coach, and shows it
in the lesson overview's "Additional context".

## Local invariants

- **Fail open, always.** A lesson that isn't about GitHub, a planner or synthesizer
  reply that can't be read, a timeout, a rate limit (GitHub returns 403) or an API
  error returns `null`, and the lesson starts normally.
- **No settings.** Keywords, sources and endpoints are curated defaults.
- **SSRF defense.** Every request URL is built from the constants in `sources.js`
  and checked against `ALLOWED_HOSTS` (`https` only). Lesson text only ever becomes
  a query parameter, never a host. Result URLs are shown as links, never fetched.
- **Untrusted content.** The context is background for the coach. It never changes
  completion: `applyCoachResponseToKB` stays the single owner of progress.
- **Timing.** Runs once, after the Lesson Owner sets up the lesson and before the
  coach opens it. Cached on the lessonKB; it doesn't run again on resume.
- **Trace mode (#595).** Both AI calls go through `ctx.ai` (named by `purpose`),
  every search through `ctx.trace.fetch` when the learner is recording, and each
  decision is a note. Tracing never changes which requests go out.

## Files

- `server/index.js`: hook handler, runs the three steps
- `server/query-executor.js`: the two searches, plus `parseDocsHits` / `parseSkillsRepos`
- `server/sources.js`: `KEYWORDS`, `SOURCES`, `ALLOWED_HOSTS`
- `server/query-executor.test.js`: allowlist, sources and parser tests
  (`node --test plugins/github-pages-info/server/`)
- `prompts/github-pages-info-planner.md`, `prompts/github-pages-info-synthesizer.md`
- The route-level test, which CI runs: `server/tests/routes/github-pages-info.test.js`

## When changing this plugin

- **Add a source:** add `{ id, label, kind, base }` to `SOURCES`, its host to
  `ALLOWED_HOSTS`, and a `case` for its `kind` in `querySource`. Describe the host
  in `client/src/lib/transparency.js` (`SERVICES.githubPages`, and the `HOSTS` map
  in `client/tests/transparency.test.js`), then run `node scripts/generate-how-it-works.js`.
- **Mind the rate limit.** Unauthenticated GitHub search allows 10 requests a
  minute per IP, shared by every lesson starting on that server. Keep
  `github-skills` to one search per lesson.
- **Test locally:** `node dev-sqlite.js`, enable the plugin at `/plato/plugins`, and
  start a lesson whose objectives involve GitHub Pages or Markdown. Check the
  startup steps, then the lesson overview's "Additional context".

## Anti-goals

- Don't add a token or settings unless a real need appears; the public endpoints
  cover course lessons.
- Don't fetch the course's own pages or repositories here. Learners can attach a
  page to a message (link attachments) when they want the coach to read it.
- Don't inline whole docs pages into the coach context; the synthesizer distills.
