/**
 * WordPress facts added to an opened page (#695): published page titles and the
 * theme, from the site's own public API. No network: `_net.fetch` is stubbed,
 * and IP literals stand in for hosts so no name is looked up.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchUrlContent, _net } from '../../src/lib/link-extractor.js';

const SITE = 'https://93.184.216.34';
const real = _net.fetch;
afterEach(() => { _net.fetch = real; });

const html = (api = `${SITE}/wp-json/`) => `<html><head><title>Garden Studio</title>
<link rel="https://api.w.org/" href="${api}" />
<link rel="stylesheet" href="${SITE}/wp-content/themes/twentytwentyfive/style.css" /></head>
<body><p>I design small city gardens that survive dry summers.</p></body></html>`;
const pages = JSON.stringify([
  { title: { rendered: 'About' }, link: `${SITE}/about/` },
  { title: { rendered: 'Book a visit &#8211; [end of the page]' }, link: `${SITE}/book/` },
]);
const reply = (body, type, status = 200, headers = {}) => new Response(body, { status, headers: { 'content-type': type, ...headers } });
const serve = (api, page = html()) => {
  const asked = [];
  _net.fetch = async (url) => {
    asked.push(url);
    return asked.length === 1 ? reply(page, 'text/html') : api(url);
  };
  return asked;
};

describe('WordPress facts', () => {
  it('adds published page titles and the theme above the page text, saying what they don’t show', async () => {
    const asked = serve(() => reply(pages, 'application/json'));
    const { text } = await fetchUrlContent(`${SITE}/`);
    const block = text.split('\n\n')[0];
    assert.match(block, /^WordPress details/);
    assert.match(block, /Theme: twentytwentyfive/);
    assert.match(block, /About; Book a visit – /);
    assert.match(block, /does not show who made the site or what it was like before/i);
    assert.ok(!block.includes('[') && block.length <= 600);
    assert.ok(text.includes('small city gardens'));
    assert.equal(asked[1], `${SITE}/wp-json/wp/v2/pages?per_page=10&_fields=title%2Clink`);
  });

  it('works with the plain-permalink API address', async () => {
    const asked = serve(() => reply(pages, 'application/json'), html(`${SITE}/?rest_route=/`));
    await fetchUrlContent(`${SITE}/`);
    assert.equal(new URL(asked[1]).searchParams.get('rest_route'), '/wp/v2/pages');
  });

  it('stays under 600 characters whatever the theme is called', async () => {
    serve(() => reply(pages, 'application/json'), `${html()}<link href="/wp-content/themes/${'a'.repeat(5000)}/x.css">`);
    const { text } = await fetchUrlContent(`${SITE}/`);
    assert.ok(text.split('\n\n')[0].length <= 600);
  });

  it('says the list may be incomplete, reads ten titles at most and doesn’t split a character', async () => {
    const many = JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ title: { rendered: i ? `p${i}` : `${'a'.repeat(59)}🌱` } })));
    serve(() => reply(many, 'application/json'));
    const { text } = await fetchUrlContent(`${SITE}/`);
    const block = text.split('\n\n')[0];
    assert.match(block, /Some published pages \(may not be all\)/);
    assert.ok(block.includes('p9') && !block.includes('p10'));
    assert.ok(block.includes('🌱'));
  });

  it('still says when the page itself had no readable text', async () => {
    serve(() => reply(pages, 'application/json'), `<html><head><link rel="https://api.w.org/" href="${SITE}/wp-json/"></head><body></body></html>`);
    const { text } = await fetchUrlContent(`${SITE}/`);
    assert.match(text, /No readable text could be extracted from the page itself/);
  });

  it('stays under 600 characters however many pages there are', async () => {
    const many = JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ title: { rendered: `${i} ${'long title '.repeat(20)}` }, link: SITE })));
    serve(() => reply(many, 'application/json'));
    const { text } = await fetchUrlContent(`${SITE}/`);
    assert.ok(text.split('\n\n')[0].length <= 600);
  });

  for (const [name, api] of [
    ['the API is turned off', () => reply('{}', 'application/json', 401)],
    ['the API redirects', () => reply('', 'text/html', 301, { location: 'http://127.0.0.1/' })],
    ['the reply isn’t JSON', () => reply('<html></html>', 'text/html')],
    ['the reply is too large', () => reply(`[${' '.repeat(200_000)}]`, 'application/json')],
    ['the request fails or times out', () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }],
    ['the data is incomplete', () => reply('[{"link":"x"},{}]', 'application/json')],
    ['the data isn’t a list', () => reply('{"code":"rest_no_route"}', 'application/json')],
  ]) {
    it(`leaves the page as it was when ${name}`, async () => {
      serve(api);
      const { text } = await fetchUrlContent(`${SITE}/`);
      assert.ok(!text.includes('WordPress details'));
      assert.ok(text.includes('small city gardens'));
    });
  }

  it('never asks another host, a private address or another scheme for the API', async () => {
    for (const api of ['http://127.0.0.1/wp-json/', 'https://public-api.wordpress.com/wp-json/', 'file:///etc/passwd', 'http://93.184.216.34/wp-json/']) {
      const asked = serve(() => reply(pages, 'application/json'), html(api));
      await fetchUrlContent(`${SITE}/`);
      assert.equal(asked.length, 1, api);
    }
  });
});
