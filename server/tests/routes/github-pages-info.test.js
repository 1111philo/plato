/**
 * The GitHub Pages Info plugin through the real route, hook bus and registry:
 * `POST /v1/sync/lesson-started`. The model and the network are stubbed.
 *
 * - A GitHub Pages lesson gets an enrichment built from GitHub Docs and GitHub Skills.
 * - A lesson that isn't about GitHub gets none, and nothing is fetched.
 * - Rate limits, bad replies and errors never block lesson start.
 * - With `trace: true`, its AI calls and searches are in `pluginTraces`.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import sync from '../../src/routes/sync.js';
import { _reset as resetHooks } from '../../src/lib/plugins/hooks.js';
import { pluginRegistry } from '../../src/lib/plugins/registry.js';
import { validateManifest } from '../../src/lib/plugins/manifest.js';
import ai from '../../src/lib/ai-provider.js';
import db from '../../src/lib/db.js';
import { signAccessToken } from '../../src/lib/jwt.js';
import githubPagesInfo from '../../../plugins/github-pages-info/server/index.js';

const MANIFEST = JSON.parse(readFileSync(fileURLToPath(new URL('../../../plugins/github-pages-info/plugin.json', import.meta.url)), 'utf8'));
const userId = 'test-user-github-pages-info';
const LESSON = { name: 'Publish your page', markdown: '# Publish your page', exemplar: 'A personal page on GitHub Pages with a bio and a link', learningObjectives: ['Can publish a site with GitHub Pages', 'Can format a page with Markdown'] };
const PLAN = { shouldEnrich: true, reasoning: 'Publishing on GitHub Pages is the work.', queries: [
  { text: 'creating a GitHub Pages site', sources: ['github-docs', 'github-skills'] },
  { text: 'basic writing and formatting syntax', sources: ['github-docs'] },
] };
const SYNTHESIS = { context: 'Turn on Pages under Settings → Pages; index.md is the home page.', reasoning: 'The lesson is about publishing a first page.' };

const real = { getUserById: db.getUserById, getSyncData: db.getSyncData, putSyncData: db.putSyncData, invoke: ai.invoke, fetch: globalThis.fetch, log: console.log, warn: console.warn, error: console.error };
let app;
let token;

async function enable() {
  pluginRegistry._load({ 'github-pages-info': {
    manifest: MANIFEST, dir: '/fake/github-pages-info', serverModule: githubPagesInfo, enabled: false, settings: {}, hasStoredState: false, loadError: null, hookUnsubs: [],
  } });
  await pluginRegistry.setEnabled('github-pages-info', true);
}

async function start(body = {}) {
  const res = await app.fetch(new Request('http://localhost/v1/sync/lesson-started', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ lessonId: 'publish', lesson: LESSON, lessonKB: { objectives: [] }, ...body }),
  }));
  return { status: res.status, data: await res.json() };
}

/** Stub the model and GitHub. Returns what was asked of each. */
function fakeWorld({ plan = PLAN, skills = 200 } = {}) {
  const calls = { ai: [], fetch: [] };
  ai.invoke = async (model, reqBody, opts) => {
    calls.ai.push({ model, body: reqBody, opts });
    return { content: [{ type: 'text', text: JSON.stringify(calls.ai.length === 1 ? plan : SYNTHESIS) }], usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: 'end_turn' };
  };
  globalThis.fetch = async (url, init) => {
    calls.fetch.push({ url: String(url), headers: init?.headers });
    const u = new URL(url);
    if (u.hostname === 'docs.github.com') {
      const q = u.searchParams.get('query');
      return Response.json({ hits: [{ url: `/en/${q.replace(/\s+/g, '-')}`, title: `Docs: ${q}`, breadcrumbs: 'GitHub Pages', highlights: { content: [`About <mark>${q}</mark>`] } }] });
    }
    if (skills !== 200) return new Response('API rate limit exceeded', { status: skills });
    return Response.json({ items: [{ html_url: 'https://github.com/skills/github-pages', name: 'github-pages', description: 'Create a site with GitHub Pages.', owner: { login: 'skills' } }] });
  };
  return calls;
}

beforeEach(async () => {
  console.log = () => {}; console.warn = () => {}; console.error = () => {};
  resetHooks();
  pluginRegistry._reset();
  let stored = { version: 0, data: {} };
  db.getUserById = async (id) => (id === userId ? { userId, email: 't@example.com', username: 't', name: 'T', role: 'user' } : null);
  db.getSyncData = async (u, k) => (u === '_system' && k === 'plugins:activation' ? structuredClone(stored) : null);
  db.putSyncData = async (_u, _k, data, version) => { stored = { version: (version || 0) + 1, data: structuredClone(data) }; };
  token = await signAccessToken(userId, 'user');
  app = new Hono();
  app.route('/', sync);
});

afterEach(() => {
  resetHooks();
  pluginRegistry._reset();
  db.getUserById = real.getUserById; db.getSyncData = real.getSyncData; db.putSyncData = real.putSyncData;
  ai.invoke = real.invoke;
  globalThis.fetch = real.fetch;
  console.log = real.log; console.warn = real.warn; console.error = real.error;
});

describe('GitHub Pages Info plugin', () => {
  it('its manifest is valid', () => {
    assert.deepEqual(validateManifest(MANIFEST).errors ?? [], []);
  });

  it('enriches a GitHub Pages lesson from GitHub Docs and GitHub Skills', async () => {
    await enable();
    const calls = fakeWorld();
    const { status, data } = await start();
    assert.equal(status, 200);
    assert.equal(data.enrichments.length, 1);
    const [e] = data.enrichments;
    assert.equal(e.pluginId, 'github-pages-info');
    assert.equal(e.label, 'GitHub Docs');
    assert.equal(e.context, SYNTHESIS.context);
    assert.deepEqual(e.sources.map((s) => s.url), [
      'https://docs.github.com/en/creating-a-GitHub-Pages-site',
      'https://github.com/skills/github-pages',
      'https://docs.github.com/en/basic-writing-and-formatting-syntax',
    ]);
    assert.equal(calls.fetch.length, 3, 'two Docs searches and one Skills search');
    assert.ok(calls.fetch.every((c) => ['docs.github.com', 'api.github.com'].includes(new URL(c.url).hostname)));
    assert.match(calls.ai[0].body.messages[0].content, /You are the GitHub Pages Info Planner/);
    assert.match(calls.ai[0].body.messages[0].content, /Can publish a site with GitHub Pages/);
    assert.match(calls.ai[1].body.messages[0].content, /About creating a GitHub Pages site/, 'results reach the synthesizer without <mark> tags');
  });

  it('a lesson that isn’t about GitHub gets nothing, and nothing is fetched', async () => {
    await enable();
    const calls = fakeWorld({ plan: { shouldEnrich: false, reasoning: 'Not GitHub' } });
    const { status, data } = await start();
    assert.equal(status, 200);
    assert.deepEqual(data.enrichments, []);
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.ai.length, 1);
  });

  it('runs at most three searches however many the planner writes', async () => {
    await enable();
    const many = { shouldEnrich: true, queries: ['a', 'b', 'c', 'd', 'e'].map((t) => ({ text: `topic ${t}`, sources: ['github-docs'] })) };
    const calls = fakeWorld({ plan: many });
    await start();
    assert.equal(calls.fetch.length, 3);
  });

  it('GitHub’s rate limit on Skills leaves the Docs results and the lesson starts', async () => {
    await enable();
    fakeWorld({ skills: 403 });
    const { status, data } = await start();
    assert.equal(status, 200);
    assert.equal(data.enrichments.length, 1);
    assert.ok(data.enrichments[0].sources.every((s) => s.url.startsWith('https://docs.github.com/')));
  });

  it('an AI failure never blocks lesson start', async () => {
    await enable();
    ai.invoke = async () => { const e = new Error('Too many requests'); e.name = 'ThrottlingException'; throw e; };
    const { status, data } = await start();
    assert.equal(status, 200);
    assert.deepEqual(data.enrichments, []);
  });

  it('traced, it reports both AI calls and every search, and the enrichment is the same', async () => {
    await enable();
    fakeWorld();
    const off = await start();
    const onCalls = fakeWorld();
    const on = await start({ trace: true });
    assert.deepEqual(on.data.enrichments, off.data.enrichments);
    const steps = on.data.pluginTraces['github-pages-info'];
    assert.deepEqual(steps.filter((s) => s.type === 'ai').map((s) => s.purpose.split(':')[0]), ['Planner', 'Synthesiser']);
    assert.deepEqual(steps.filter((s) => s.type === 'fetch').map((s) => s.url).sort(), onCalls.fetch.map((c) => c.url).sort());
    assert.match(steps.find((s) => s.type === 'note').text, /2 search queries returned 3 results/);
  });
});
