import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readGeneratedFile, render, renderAgents } from '../../scripts/generate-how-it-works.js';

const DOC = join(dirname(fileURLToPath(import.meta.url)), '../../docs/HOW_IT_WORKS.md');
const AGENTS_FILE = join(dirname(fileURLToPath(import.meta.url)), '../src/lib/agents.generated.js');

describe('docs/HOW_IT_WORKS.md', () => {
  it('is what the registry generates (run: node scripts/generate-how-it-works.js)', () => {
    assert.equal(readGeneratedFile(DOC), render());
  });

  it('the agents module is what the prompt headers generate (run: npm run docs:how-it-works)', () => {
    assert.equal(readGeneratedFile(AGENTS_FILE), renderAgents());
  });

  it('covers every part of plato’s description of itself', () => {
    const doc = render();
    for (const heading of ['## The AI agents', '## What the coach is told before every reply', '## The rules **plato**’s code applies', '## What a Trace records', '## Outside services, and what each is sent']) {
      assert.ok(doc.includes(heading), heading);
    }
    assert.doesNotMatch(doc, /undefined|\[object Object\]/);
  });
});
