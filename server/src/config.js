import { resolveJwtSecret } from './lib/jwt-secret.js';

export const USERS_TABLE = process.env.USERS_TABLE || 'plato-users';
export const INVITES_TABLE = process.env.INVITES_TABLE || 'plato-invites';
export const REFRESH_TOKENS_TABLE = process.env.REFRESH_TOKENS_TABLE || 'plato-refresh-tokens';
export const SYNC_DATA_TABLE = process.env.SYNC_DATA_TABLE || 'plato-sync-data';
export const AUDIT_LOG_TABLE = process.env.AUDIT_LOG_TABLE || 'plato-audit-log';
// Refuses to start on Lambda without a real secret (lib/jwt-secret.js).
export const JWT_SECRET = resolveJwtSecret();
export const ADMIN_EMAIL = process.env.ADMIN_EMAIL || '';
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
export const SES_FROM_EMAIL = process.env.SES_FROM_EMAIL || '';
export const APP_URL = process.env.APP_URL || 'http://localhost:3000';
export const SKIP_EMAIL = process.env.SKIP_EMAIL === 'true';
export const USER_ID_PREFIX = 'usr_';
export const INVITE_TOKEN_PREFIX = 'inv_';
export const REFRESH_TOKEN_PREFIX = 'rt_';
export const ACCESS_TOKEN_EXPIRY = '15m';
export const REFRESH_TOKEN_TTL_DAYS = 30;
export const INVITE_TTL_DAYS = 60;
export const RESET_TOKEN_PREFIX = 'rst_';
export const RESET_TOKEN_TTL_HOURS = 1;
export const BCRYPT_ROUNDS = 10;
export const DB_BACKEND = process.env.DB_BACKEND || 'dynamodb';
export const SQLITE_PATH = process.env.SQLITE_PATH || './data/plato.db';
