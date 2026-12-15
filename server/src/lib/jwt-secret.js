/**
 * The secret that signs session tokens (and, through derived keys, single
 * sign-on cookies and unsubscribe links: oidc.js, notifications.js).
 *
 * Off Lambda (local development, tests) a missing secret falls back to a
 * development value, so `node dev-sqlite.js` works with no setup. On Lambda it
 * must be set, long, and not a development value, or the server refuses to
 * start: a deployment that lost its secret would otherwise sign every session
 * with a value anyone can read in this repository.
 */
export const DEV_JWT_SECRETS = Object.freeze(['dev-secret-change-me', 'dev-secret']);
export const MIN_JWT_SECRET_LENGTH = 32;

export function resolveJwtSecret(env = process.env) {
  const secret = (env.JWT_SECRET || '').trim();
  const deployed = !!env.AWS_LAMBDA_FUNCTION_NAME;
  if (!deployed) return secret || DEV_JWT_SECRETS[0];
  if (!secret) throw new Error('JWT_SECRET is not set. Set the /plato/<stage>/jwt-secret SSM parameter (docs/DEPLOY.md).');
  if (DEV_JWT_SECRETS.includes(secret)) throw new Error('JWT_SECRET is a development value. Set a random secret in /plato/<stage>/jwt-secret.');
  if (secret.length < MIN_JWT_SECRET_LENGTH) throw new Error(`JWT_SECRET is shorter than ${MIN_JWT_SECRET_LENGTH} characters. Use a random secret, for example \`openssl rand -base64 32\`.`);
  return secret;
}
