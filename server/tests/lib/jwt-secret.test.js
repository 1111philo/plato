import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveJwtSecret, DEV_JWT_SECRETS, MIN_JWT_SECRET_LENGTH } from '../../src/lib/jwt-secret.js';

const LAMBDA = { AWS_LAMBDA_FUNCTION_NAME: 'plato-PlatoApiFunction' };
const good = 'k'.repeat(MIN_JWT_SECRET_LENGTH + 11);

describe('the session-signing secret', () => {
  it('off Lambda, a missing secret falls back to the development value', () => {
    assert.equal(resolveJwtSecret({}), DEV_JWT_SECRETS[0]);
    assert.equal(resolveJwtSecret({ JWT_SECRET: 'dev-secret' }), 'dev-secret', 'dev-sqlite.js sets this');
  });

  it('on Lambda, a real secret is used as is', () => {
    assert.equal(resolveJwtSecret({ ...LAMBDA, JWT_SECRET: good }), good);
  });

  it('on Lambda, a missing, development or short secret stops the server', () => {
    assert.throws(() => resolveJwtSecret(LAMBDA), /not set/);
    assert.throws(() => resolveJwtSecret({ ...LAMBDA, JWT_SECRET: '   ' }), /not set/);
    for (const dev of DEV_JWT_SECRETS) assert.throws(() => resolveJwtSecret({ ...LAMBDA, JWT_SECRET: dev }), /development value/);
    assert.throws(() => resolveJwtSecret({ ...LAMBDA, JWT_SECRET: 'x'.repeat(MIN_JWT_SECRET_LENGTH - 1) }), /shorter than/);
  });
});
