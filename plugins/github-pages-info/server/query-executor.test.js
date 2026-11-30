import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ALLOWED_HOSTS, SOURCES, KEYWORDS } from './sources.js';
import { executeQueries, parseDocsHits, parseSkillsRepos, validateHost, stripHtml } from './query-executor.js';

describe('GitHub Pages Info sources', () => {
  it('every source host is allowlisted, and the allowlist is only GitHub', () => {
    for (const s of SOURCES) assert.ok(ALLOWED_HOSTS.includes(new URL(s.base).hostname), `${s.id} isn't in ALLOWED_HOSTS`);
    assert.deepEqual([...ALLOWED_HOSTS].sort(), ['api.github.com', 'docs.github.com']);
  });

  it('sources are complete and of a kind the executor knows', () => {
    for (const s of SOURCES) {
      assert.ok(s.id && s.label && s.base, `${s.id} is missing a field`);
      assert.ok(['github-docs', 'github-skills'].includes(s.kind), `${s.id}: unknown kind ${s.kind}`);
    }
    assert.ok(SOURCES.find((s) => s.kind === 'github-docs').site.startsWith('https://docs.github.com'));
    assert.equal(SOURCES.find((s) => s.kind === 'github-skills').org, 'skills');
  });

  it('keywords are lowercase', () => {
    for (const k of KEYWORDS) assert.equal(k, k.toLowerCase());
  });
});

describe('GitHub Pages Info query executor', () => {
  it('refuses hosts outside the allowlist, and plain http', () => {
    assert.throws(() => validateHost('https://evil.example.com/x'));
    assert.throws(() => validateHost('http://docs.github.com/api'));
    assert.doesNotThrow(() => validateHost('https://docs.github.com/api/search/v1'));
  });

  it('reads GitHub Docs hits: absolute URLs, no <mark> tags, breadcrumbs first', () => {
    const results = parseDocsHits({ hits: [
      { url: '/en/pages/getting-started-with-github-pages/creating-a-github-pages-site', title: 'Creating a <mark>GitHub</mark> Pages site', breadcrumbs: 'GitHub Pages / Get started', highlights: { content: ['You can create a <mark>site</mark>\nin a repository'] } },
      { url: 'https://evil.example.com/x', title: 'Not a docs path' },
      { title: 'No url' },
    ] }, 'https://docs.github.com');
    assert.deepEqual(results, [{
      url: 'https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site',
      title: 'Creating a GitHub Pages site',
      excerpt: 'GitHub Pages / Get started: You can create a site in a repository',
    }]);
    assert.deepEqual(parseDocsHits({ error: 'x' }, 'https://docs.github.com'), []);
  });

  it('keeps only live GitHub Skills courses', () => {
    const results = parseSkillsRepos({ items: [
      { html_url: 'https://github.com/skills/github-pages', name: 'github-pages', description: 'Create a site with GitHub Pages.', owner: { login: 'skills' } },
      { html_url: 'https://github.com/skills/old-course', name: 'old-course', description: 'Retired', owner: { login: 'skills' }, archived: true },
      { html_url: 'https://github.com/someone/github-pages', name: 'github-pages', owner: { login: 'someone' } },
    ] }, 'skills');
    assert.deepEqual(results, [{ url: 'https://github.com/skills/github-pages', title: 'GitHub Skills: github-pages', excerpt: 'Create a site with GitHub Pages.' }]);
  });

  it('strips nested tags', () => {
    assert.equal(stripHtml('<b><i>Pages</i></b>   site'), 'Pages site');
  });

  it('queries only the sources each search asks for, and fails open', async () => {
    const real = globalThis.fetch;
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      if (new URL(url).hostname === 'api.github.com') return new Response('rate limited', { status: 403 });
      return Response.json({ hits: [{ url: '/en/get-started/writing-on-github', title: 'Writing on GitHub', highlights: { content: ['Markdown'] } }] });
    };
    try {
      const out = await executeQueries([
        { text: 'basic writing and formatting syntax', sources: ['github-docs'] },
        { text: 'creating a GitHub Pages site', sources: ['github-docs', 'github-skills'] },
      ], SOURCES);
      assert.equal(urls.length, 3);
      assert.ok(urls.every((u) => ALLOWED_HOSTS.includes(new URL(u).hostname)));
      const docs = new URL(urls[0]);
      assert.equal(docs.searchParams.get('client_name'), 'plato');
      assert.equal(docs.searchParams.get('query'), 'basic writing and formatting syntax');
      assert.equal(new URL(urls.find((u) => u.includes('api.github.com'))).searchParams.get('q'), 'creating a GitHub Pages site org:skills');
      assert.deepEqual(out.map((q) => q.results.length), [1, 1], 'the rate-limited Skills search adds nothing and breaks nothing');
    } finally {
      globalThis.fetch = real;
    }
  });
});
