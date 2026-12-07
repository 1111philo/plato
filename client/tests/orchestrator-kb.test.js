import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { unwrapCodeBlock } from '../js/orchestrator.js';

describe('unwrapCodeBlock (knowledge base extractor, agent evaluations B1/B6)', () => {
  it('returns the markdown inside one code block, and anything else trimmed', () => {
    assert.equal(unwrapCodeBlock('```markdown\n# KB\n\nText\n```'), '# KB\n\nText');
    assert.equal(unwrapCodeBlock('```\n# KB\n```\n'), '# KB');
    assert.equal(unwrapCodeBlock('  # KB\n\n```js\ncode\n```\n'), '# KB\n\n```js\ncode\n```');
  });
});
