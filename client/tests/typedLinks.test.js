/**
 * Links a learner pastes into a lesson message are opened by plato (the link
 * button is gone: Blake, 2026-12-06).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { linksInText, MAX_TYPED_LINKS, unopenedNote, UNOPENED_PREFIX } from '../src/lib/typedLinks.js';
import { buildUserParts } from '../src/lib/lessonEngine.js';

describe('linksInText', () => {
  it('finds http(s) addresses, without the sentence’s punctuation', () => {
    assert.deepEqual(linksInText('My page: https://sam.example.com. Also (see http://x.org/a?b=1)!'), ['https://sam.example.com', 'http://x.org/a?b=1']);
    assert.deepEqual(linksInText('“https://quoted.example.com/p”'), ['https://quoted.example.com/p']);
    assert.deepEqual(linksInText('https://en.wikipedia.org/wiki/Plato_(disambiguation)'), ['https://en.wikipedia.org/wiki/Plato_(disambiguation)']);
  });
  it('skips repeats, ignores what isn’t a web address, and stops at the cap', () => {
    assert.deepEqual(linksInText('https://a.example https://a.example ftp://b.example www.c.example'), ['https://a.example']);
    const many = Array.from({ length: 5 }, (_, i) => `https://p${i}.example`).join(' ');
    assert.equal(linksInText(many).length, MAX_TYPED_LINKS);
    assert.deepEqual(linksInText(''), []);
  });
});

describe('a pasted link plato couldn’t open', () => {
  it('reaches the coach as plato’s note, after the learner’s text', () => {
    const parts = buildUserParts('Here it is https://gone.example', [], [], [{ url: 'https://gone.example', reason: 'That page could not be found.' }]);
    assert.equal(parts[0].text, 'Here it is https://gone.example');
    assert.ok(parts[1].text.startsWith(UNOPENED_PREFIX));
    assert.match(parts[1].text, /https:\/\/gone\.example \(That page could not be found\.\)/);
    assert.equal(unopenedNote({ url: 'u' }).includes('it did not load'), true);
  });
});
