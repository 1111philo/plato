/**
 * Slack plugin — server side.
 *
 * Routes mounted at /v1/plugins/slack/. The host's plugin mount only gates on
 * enabled state, so auth is here: `/admin/*` needs an admin, `/proof*` a signed-in
 * learner (their own records only), and `/interactions` Slack's signature.
 *
 * onActivate migrates settings from the legacy `_system:settings.slack` location
 * (where they lived before plato had a plugin system) into the plugin's own
 * settings record. Idempotent — safe to run on every boot.
 */

import {
  Hono,
  db,
  authenticate,
  requireAdmin,
  generateInviteToken,
  APP_URL,
  getUserMeta,
  hostLogger,
} from '../../../src/lib/plugins/sdk.js';
import {
  testSlackConnection,
  searchSlackUsers,
  listSlackChannels,
  listChannelMembers,
  sendSlackDM,
  isSlackRateLimited,
  openProofModal,
} from './slack-client.js';
import { createProof } from './proof.js';
import { autoInvite, onUserCreated, needsRetry } from './auto-invite.js';
import { linkAccounts } from './link-accounts.js';

const routes = new Hono();

// Everything an admin does is under /admin. The plugin host adds its own enabled-gate.
routes.use('/admin/*', authenticate, requireAdmin);

// "Submit to plato" (proof.js). Off until an admin completes its setup.
const proof = createProof({
  db,
  getSettings: () => getSlackSettings(),
  openModal: openProofModal,
  appUrl: APP_URL,
  log: hostLogger,
});

// Slack calls this; only its signature lets a request in.
routes.post('/interactions', async (c) => {
  const { status, body } = await proof.interaction(await c.req.text(), {
    timestamp: c.req.header('x-slack-request-timestamp'),
    signature: c.req.header('x-slack-signature'),
  });
  return c.body(body || null, status);
});

// The signed-in learner's own waiting posts.
routes.get('/proof', authenticate, async (c) => c.json(await proof.pending(c.get('userId'), c.req.query('lessonId') || '')));
routes.delete('/proof/:id', authenticate, async (c) => {
  await proof.remove(c.get('userId'), c.req.param('id'));
  return c.json({ ok: true });
});

routes.get('/admin/proof', async (c) => c.json(await proof.getConfig()));
routes.put('/admin/proof', async (c) => {
  try { await proof.saveConfig(await c.req.json().catch(() => ({}))); } catch (e) {
    if (e.status !== 400) throw e;
    return c.json({ error: e.message }, 400);
  }
  return c.json(await proof.getConfig());
});
// The connected workspace's ID, for installs connected before it was needed.
routes.get('/admin/proof/workspace', async (c) => {
  const token = await getSlackToken();
  if (!token) return c.json({ error: 'Slack integration not configured' }, 400);
  try {
    const { teamId } = await testSlackConnection(token);
    return c.json({ teamId });
  } catch (e) {
    return slackFailure(c, e, 'Couldn’t read the Slack workspace');
  }
});

// The bot token is in the activation record.
async function getSlackToken() {
  const item = await db.getSyncData('_system', 'plugins:activation');
  return item?.data?.slack?.settings?.botToken || null;
}

// Slack turned the call away for rate limiting: say so and stop (429, not a
// hang or a 5xx). Anything else from Slack is a 502.
const SLACK_BUSY = 'Slack is busy. Try again in a minute.';
function slackFailure(c, err, error) {
  if (isSlackRateLimited(err)) {
    c.header('Retry-After', '60');
    return c.json({ error: SLACK_BUSY, code: 'slack_rate_limited' }, 429);
  }
  return c.json({ error, detail: err?.data?.error || err?.message }, 502);
}

async function getClassroomName() {
  const item = await db.getSyncData('_system', 'settings');
  const s = item?.data || {};
  return s.classroomName || s.logoAlt || 'plato';
}

// POST /v1/plugins/slack/admin/test — validate a bot token
routes.post('/admin/test', async (c) => {
  const { botToken } = await c.req.json();
  if (!botToken) return c.json({ error: 'botToken is required' }, 400);
  try {
    const result = await testSlackConnection(botToken);
    return c.json(result);
  } catch (e) {
    return c.json({ error: 'Invalid token or Slack API error', detail: e.message }, 400);
  }
});

// GET /v1/plugins/slack/admin/users?q= — search workspace users
routes.get('/admin/users', async (c) => {
  const token = await getSlackToken();
  if (!token) return c.json({ error: 'Slack integration not configured' }, 400);
  try {
    const q = c.req.query('q') || '';
    const users = await searchSlackUsers(token, q);
    return c.json(users);
  } catch (e) {
    return slackFailure(c, e, 'Couldn’t read the Slack workspace');
  }
});

// GET /v1/plugins/slack/admin/channels — list public channels
routes.get('/admin/channels', async (c) => {
  const token = await getSlackToken();
  if (!token) return c.json({ error: 'Slack integration not configured' }, 400);
  try {
    const channels = await listSlackChannels(token);
    return c.json(channels);
  } catch (e) {
    return c.json({ error: 'Slack API error', detail: e.message }, 500);
  }
});

// GET /v1/plugins/slack/admin/channels/:id/members — list channel members
routes.get('/admin/channels/:id/members', async (c) => {
  const token = await getSlackToken();
  if (!token) return c.json({ error: 'Slack integration not configured' }, 400);
  try {
    const members = await listChannelMembers(token, c.req.param('id'));
    return c.json(members);
  } catch (e) {
    return c.json({ error: 'Slack API error', detail: e.message }, 500);
  }
});

// POST /v1/plugins/slack/admin/invites — invite users via Slack DM
routes.post('/admin/invites', async (c) => {
  const token = await getSlackToken();
  if (!token) return c.json({ error: 'Slack integration not configured' }, 400);

  const { users } = await c.req.json();
  if (!Array.isArray(users) || users.length === 0) {
    return c.json({ error: 'users array is required' }, 400);
  }
  if (users.length > 200) {
    return c.json({ error: 'Maximum 200 invites per batch' }, 400);
  }

  const adminUser = c.get('user');
  const classroom = await getClassroomName();

  const results = [];
  for (const u of users) {
    const email = (u.email || '').trim().toLowerCase();
    if (!email) {
      results.push({ slackUserId: u.slackUserId, status: 'skipped', reason: 'No email on Slack profile' });
      continue;
    }

    const existing = await db.getUserByEmail(email);
    if (existing) {
      results.push({ email, slackUserId: u.slackUserId, status: 'skipped', reason: 'User already exists' });
      continue;
    }

    const pendingInvite = await db.getInviteByEmail(email);
    if (pendingInvite) {
      results.push({ email, slackUserId: u.slackUserId, status: 'skipped', reason: 'Pending invite already exists' });
      continue;
    }

    try {
      const inviteToken = generateInviteToken();
      await db.createInvite({
        inviteToken,
        email,
        invitedBy: adminUser.userId,
        slackUserId: u.slackUserId,
      });

      const signupUrl = `${APP_URL}/signup?token=${inviteToken}`;
      // Compose so the fallback doesn't double-up "you" (was: "You've been invited you...").
      // Escape Slack mrkdwn control characters, so a name like "<!channel>"
      // is text, not a mention.
      const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const opener = adminUser.name
        ? `${esc(adminUser.name)} has invited you`
        : `You've been invited`;
      const message = `${opener} to join *${esc(classroom)}*.\n\n<${signupUrl}|Create your account>\n\nThis invite expires in 7 days.`;

      await sendSlackDM(token, u.slackUserId, message);
      results.push({ email, slackUserId: u.slackUserId, status: 'sent' });
    } catch (err) {
      results.push({ email, slackUserId: u.slackUserId, status: 'error', reason: err.message });
    }
  }

  const sent = results.filter(r => r.status === 'sent').length;
  const skipped = results.filter(r => r.status !== 'sent').length;
  return c.json({ sent, skipped, total: results.length, results }, 201);
});

/**
 * Migrate Slack settings from the legacy location (`_system:settings.slack`,
 * where they lived before plato had a plugin system) into the plugin's own
 * settings record. Idempotent.
 */
async function migrateLegacySettings(ctx) {
  try {
    const legacy = await db.getSyncData('_system', 'settings');
    const slackLegacy = legacy?.data?.slack;
    if (!slackLegacy) return;
    const hasMigrated = ctx.settings && Object.keys(ctx.settings).length > 0;
    if (hasMigrated) return;
    const next = {
      botToken: slackLegacy.botToken || null,
      workspaceName: slackLegacy.workspaceName || null,
      connected: !!slackLegacy.connected,
    };
    await ctx.setSettings(next);
    // Strip the legacy slack key so future loads don't trigger this branch.
    const cleaned = { ...(legacy.data || {}) };
    delete cleaned.slack;
    await db.putSyncData('_system', 'settings', cleaned, legacy.version || 0);
    ctx.logger.info('settings_migrated', { from: '_system:settings.slack' });
  } catch (err) {
    ctx.logger.warn('settings_migration_failed', { error: err?.message });
  }
}

// ── Auto-invite to a channel (#379) ──
async function getSlackSettings() {
  const item = await db.getSyncData('_system', 'plugins:activation');
  return item?.data?.slack?.settings || {};
}

// GET /v1/plugins/slack/admin/auto-invite — everyone with a recorded result, newest first
routes.get('/admin/auto-invite', async (c) => {
  const users = await db.listAllUsers();
  const rows = [];
  for (const u of users) {
    const meta = await getUserMeta(u.userId, 'slack');
    if (meta?.autoInvite) rows.push({ userId: u.userId, name: u.name || u.email, email: u.email, linked: !!u.slackUserId, ...meta.autoInvite });
  }
  rows.sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  return c.json({ results: rows.slice(0, 100) });
});

// POST /v1/plugins/slack/admin/auto-invite/retry — body { userId } or { all: true }
// (retries everyone not yet invited, and links invited users who aren't
// linked yet). Already-invited, linked users are skipped.
routes.post('/admin/auto-invite/retry', async (c) => {
  const settings = await getSlackSettings();
  if (!settings.autoInviteEnabled || !settings.autoInviteChannelId) return c.json({ error: 'Turn on auto-invite and choose a channel first' }, 400);
  const body = await c.req.json().catch(() => ({}));
  const users = await db.listAllUsers();
  const targets = body.all
    ? users
    : users.filter((u) => u.userId === body.userId);
  if (!targets.length) return c.json({ error: 'User not found' }, 404);
  const counts = { invited: 0, not_in_workspace: 0, failed: 0, skipped: 0 };
  for (const u of targets) {
    if (body.all) {
      const meta = await getUserMeta(u.userId, 'slack');
      if (!needsRetry(meta, u)) { counts.skipped++; continue; }
    }
    const r = await autoInvite({ userId: u.userId, email: u.email, slackUserId: u.slackUserId || null }, settings);
    counts[r ? r.status : 'skipped']++;
  }
  return c.json(counts);
});

// POST /v1/plugins/slack/admin/link — body { userIds }. Links each account to
// the workspace member with the same email (see link-accounts.js). Existing
// links stay; nobody is added to a channel.
const MAX_LINK = 1000; // same cap as bulk update
routes.post('/admin/link', async (c) => {
  const token = await getSlackToken();
  if (!token) return c.json({ error: 'Slack integration not configured' }, 400);
  const body = await c.req.json().catch(() => ({}));
  const ids = Array.isArray(body.userIds) ? [...new Set(body.userIds.filter((x) => typeof x === 'string'))] : [];
  if (!ids.length) return c.json({ error: 'Choose at least one user' }, 400);
  if (ids.length > MAX_LINK) return c.json({ error: `At most ${MAX_LINK} users at a time` }, 400);
  const wanted = new Set(ids);
  const users = (await db.listAllUsers()).filter((u) => wanted.has(u.userId));
  let members;
  try { members = await searchSlackUsers(token, ''); } catch (e) {
    return slackFailure(c, e, 'Couldn’t read the Slack workspace');
  }
  const result = await linkAccounts(users, members, (userId, slackUserId) => db.updateUser(userId, { slackUserId }));
  return c.json(result);
});

export default {
  routes,
  hooks: {
    userCreated: onUserCreated,
  },
  async onActivate(ctx) {
    await migrateLegacySettings(ctx);
  },
  // The bot token and settings are cleared by the host; "Submit to plato" also
  // keeps waiting posts and its setup.
  async onDeactivate() {
    await proof.purge();
  },
  async onUninstall() {
    await proof.uninstall();
  },
};
