import { Hono } from 'hono';
import db from '../lib/db.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';
import { ROLES, normalizeRole } from '../lib/permissions.js';
import { registerHierarchyRoutes } from './admin-hierarchy.js';
import { bundledLessonStatus, actOnBundledLesson } from '../lib/bundled-lessons.js';
import { registerNotificationRoutes } from './admin-notifications.js';
import { addGroup, renameGroup, deleteGroup } from '../lib/groups.js';
import { generateInviteToken, hashToken } from '../lib/crypto.js';
import { issueResetToken, revokeSessions } from '../lib/sessions.js';
import { sendResetEmail } from '../lib/email.js';
import { listSuppressed, getSuppression, removeSuppression } from '../lib/email-suppression.js';
import { sendInviteEmail, sendAccountInviteEmail, readAutomations, sendTemplated } from '../lib/notifications.js';
import { validateUsername } from './auth.js';
import { nameFields, readNameInput } from '../lib/names.js';
import { MAX_EXCHANGES, MINS_PER_EXCHANGE } from '../lib/lesson-limits.js';
import { validateLessonMarkdown } from '../lib/lesson-markdown.js';
import { logger } from '../lib/logger.js';
import { fetchCloudWatchLogs } from '../lib/cloudwatch-logs.js';
import { pluginRegistry } from '../lib/plugins/registry.js';
import { emit as emitHook } from '../lib/plugins/hooks.js';
import { classifyCache, kickoffAsyncRefresh, canRefreshAsync } from '../lib/lesson-stats-cache.js';
import { normalizeStatus, publicLessonIds } from '../lib/lesson-visibility.js';
import { inBatches } from '../lib/batches.js';
import { inviteExpired, inviteExpiresAt } from '../lib/invite-expiry.js';
import {
  readWaitlistConfig, writeWaitlistConfig, generateWaitlistApiKey, validateWaitlistEntry,
} from '../lib/waitlist.js';
import {
  getFieldDefinitions, validateFieldDefinition, mergeFieldValues, visibleFieldValues, validateValue, MAX_FIELDS,
} from '../lib/user-fields.js';

const admin = new Hono();


// Dashboard stats count ONLY published (public) lessons — drafts, privates
// (even when shared to a learner), and user-created custom lessons are excluded
// from every KPI (numerator AND denominator). `normalizeStatus` /
// `publicLessonIds` are the single source of that rule (lesson-visibility.js).

// Per-route permissions (lib/permissions.js); unmapped routes are admin-only.
admin.use('/v1/admin/*', authenticate, authorize);

// GET /v1/admin/users
// Pass `?include=stats` to enrich each row with `lessonsCompleted`,
// `lessonsAvailable`, and `lastActiveAt`. `lessonsCompleted` counts only
// completed PUBLIC lessons (drafts/privates/custom excluded). The sync-route
// hook keeps a best-effort denormalized counter, but visibility can't be
// derived from it alone (a lesson may go public→private after completion), so
// this endpoint recomputes from sync-data against the current public-lesson
// set and heals the stored counter when it drifts. `lastActiveAt` is read
// from the user record (lazily backfilled if never set).
admin.get('/v1/admin/users', async (c) => {
  const url = new URL(c.req.url);
  const includeStats = (url.searchParams.get('include') || '').split(',').includes('stats');
  const users = await db.listAllUsers();
  const fieldDefs = getFieldDefinitions((await db.getSyncData('_system', 'settings'))?.data);
  const baseRow = (p) => ({
    userId: p.userId,
    email: p.email,
    username: p.username,
    ...nameFields(p),
    userGroup: p.userGroup,
    role: normalizeRole(p.role),
    slackUserId: p.slackUserId || null,
    customFields: visibleFieldValues(fieldDefs, p.customFields),
    createdAt: p.createdAt,
    // Sign-in methods: a linked single sign-on identity, and whether a password is set.
    sso: p.ssoKey ? { provider: p.ssoKey.split(':')[0], email: p.ssoEmail || null, linkedAt: p.ssoLinkedAt || null } : null,
    hasPassword: !!p.passwordHash,
  });
  if (!includeStats) {
    return c.json(users.map(baseRow));
  }
  const systemItems = await db.getAllSyncData('_system');
  const publicIds = publicLessonIds(systemItems);
  const lessonsAvailable = publicIds.size;
  const enriched = await Promise.all(users.map(async (p) => {
    // Recompute completed public lessons from sync-data. This also heals the
    // denormalized counter: legacy values (pre-#136) and any inflated values
    // (private/draft/custom completions counted before this filter existed)
    // converge to the correct public-only count on the next admin read. Read
    // ONLY the `lessonKB:*` records (sort-key prefix query) — never the large
    // screenshot:*/messages:* payloads — so this stays cheap across hundreds
    // of users.
    const kbItems = await db.getSyncDataByPrefix(p.userId, 'lessonKB:');
    let counted = 0;
    for (const item of kbItems) {
      if (item.data?.status === 'completed' && publicIds.has(item.dataKey.slice('lessonKB:'.length))) counted++;
    }
    if (counted !== p.lessonsCompleted) {
      await db.setUserActivityField(p.userId, 'lessonsCompleted', counted).catch(() => {});
    }
    // lastActiveAt is normally maintained on login/refresh; only legacy users
    // (never set) need a backfill, and only then do we pay to read messages.
    let lastActiveAt = p.lastActiveAt || null;
    if (lastActiveAt === null) {
      let lastActiveMs = 0;
      const msgItems = await db.getSyncDataByPrefix(p.userId, 'messages:');
      for (const item of msgItems) {
        if (!Array.isArray(item.data)) continue;
        for (const m of item.data) {
          const t = typeof m?.timestamp === 'number' ? m.timestamp
            : typeof m?.timestamp === 'string' ? Date.parse(m.timestamp)
            : NaN;
          if (Number.isFinite(t) && t > lastActiveMs) lastActiveMs = t;
        }
      }
      if (lastActiveMs > 0) {
        lastActiveAt = new Date(lastActiveMs).toISOString();
        await db.setUserActivityField(p.userId, 'lastActiveAt', lastActiveAt).catch(() => {});
      }
    }
    return {
      ...baseRow(p),
      lessonsCompleted: counted,
      lessonsAvailable,
      lastActiveAt,
    };
  }));
  return c.json(enriched);
});

admin.get('/v1/admin/users/:userId', async (c) => {
  const user = await db.getUserById(c.req.param('userId'));
  if (!user) {
    return c.json({ error: 'User not found' }, 404);
  }
  const settings = await db.getSyncData('_system', 'settings');
  return c.json({
    userId: user.userId,
    email: user.email,
    username: user.username,
    ...nameFields(user),
    userGroup: user.userGroup,
    role: normalizeRole(user.role),
    customFields: visibleFieldValues(getFieldDefinitions(settings?.data), user.customFields),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  });
});

// POST /v1/admin/impersonation/start — admin "View as User" entry point.
// Verifies the target exists, brackets the session in audit_log so cross-user
// reads downstream (`?asUserId=` on /v1/sync, /v1/lessons, etc.) are
// accountable, and returns the target's display profile for the banner UI.
// Per-read audit entries would spam the log; bracket entries are sufficient
// at the same granularity as `user_deleted`.
admin.post('/v1/admin/impersonation/start', async (c) => {
  const { targetUserId } = await c.req.json();
  if (!targetUserId) {
    return c.json({ error: 'targetUserId is required' }, 400);
  }
  const target = await db.getUserById(targetUserId);
  if (!target) {
    return c.json({ error: 'Target user not found' }, 404);
  }
  const adminUser = c.get('user');
  await db.createAuditLog({
    action: 'admin_view_as_user_started',
    userId: target.userId,
    email: target.email,
    performedBy: adminUser.userId,
    details: { targetUsername: target.username, targetName: target.name },
  });
  return c.json({
    userId: target.userId,
    email: target.email,
    username: target.username,
    name: target.name,
    role: normalizeRole(target.role),
  });
});

// POST /v1/admin/impersonation/end — closes the audit-log bracket. Best-effort:
// if the admin closes the tab without calling this, the session simply lacks
// an end entry; the start entry is the source of truth for "an admin looked".
admin.post('/v1/admin/impersonation/end', async (c) => {
  const { targetUserId } = await c.req.json().catch(() => ({}));
  const adminUser = c.get('user');
  let target = null;
  if (targetUserId) {
    target = await db.getUserById(targetUserId);
  }
  await db.createAuditLog({
    action: 'admin_view_as_user_ended',
    // Only a real user id goes in the audit trail (the body is client input).
    userId: target?.userId || null,
    email: target?.email || null,
    performedBy: adminUser.userId,
    details: target ? { targetUsername: target.username, targetName: target.name } : null,
  });
  return c.json({ ok: true });
});

admin.post('/v1/admin/invites', async (c) => {
  const { email } = await c.req.json();
  if (!email) {
    return c.json({ error: 'Email is required' }, 400);
  }

  const existing = await db.getUserByEmail(email);
  if (existing) {
    return c.json({ error: 'User with this email already exists' }, 409);
  }

  const pendingInvite = await db.getInviteByEmail(email);
  if (pendingInvite) {
    return c.json({ error: 'A pending invite already exists for this email' }, 409);
  }

  const adminUser = c.get('user');
  const inviteToken = generateInviteToken();

  await db.createInvite({
    inviteToken,
    email,
    invitedBy: adminUser.userId,
  });

  const result = await sendInviteEmail(email, inviteToken, adminUser.name);

  return c.json({ inviteToken, email, ...result }, 201);
});

admin.post('/v1/admin/invites/bulk', async (c) => {
  const { emails } = await c.req.json();
  if (!Array.isArray(emails) || emails.length === 0) {
    return c.json({ error: 'emails array is required' }, 400);
  }
  if (emails.length > 200) {
    return c.json({ error: 'Maximum 200 invites per batch' }, 400);
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const adminUser = c.get('user');
  const results = [];

  for (const email of emails) {
    const trimmed = (email || '').trim().toLowerCase();
    if (!trimmed) continue;

    if (!emailRegex.test(trimmed)) {
      results.push({ email: trimmed, status: 'invalid', reason: 'Invalid email format' });
      continue;
    }

    const existing = await db.getUserByEmail(trimmed);
    if (existing) {
      results.push({ email: trimmed, status: 'skipped', reason: 'User already exists' });
      continue;
    }

    const pendingInvite = await db.getInviteByEmail(trimmed);
    if (pendingInvite) {
      results.push({ email: trimmed, status: 'skipped', reason: 'Pending invite already exists' });
      continue;
    }

    try {
      const inviteToken = generateInviteToken();
      await db.createInvite({
        inviteToken,
        email: trimmed,
        invitedBy: adminUser.userId,
      });
      const emailResult = await sendInviteEmail(trimmed, inviteToken, adminUser.name);
      // Bounced/complained before: the invite exists, but SES would drop the email.
      results.push({ email: trimmed, ...emailResult, status: emailResult.suppressed ? 'suppressed' : 'sent' });
    } catch (err) {
      results.push({ email: trimmed, status: 'error', reason: err.message });
    }
  }

  const sent = results.filter(r => r.status === 'sent').length;
  const suppressed = results.filter(r => r.status === 'suppressed').length;
  const skipped = results.filter(r => r.status !== 'sent').length;
  return c.json({ sent, skipped, suppressed, total: results.length, results }, 201);
});

// GET /v1/admin/invites
// An invite made from a wait-list entry keeps the entry's `profile` (name,
// group, answers) until signup copies it onto the new account. Return it, the
// same shape as GET /v1/admin/waitlist, so the Users list doesn't show those
// people as blank while their invite is pending.
admin.get('/v1/admin/invites', async (c) => {
  const [invites, settings] = await Promise.all([db.listInvites(), db.getSyncData('_system', 'settings')]);
  const fieldDefs = getFieldDefinitions(settings?.data);
  return c.json(invites.map((inv) => ({
    inviteToken: inv.inviteToken,
    email: inv.email,
    status: inv.status,
    isLink: !!inv.isLink,
    existingAccount: !!inv.forUserId,
    createdAt: inv.createdAt,
    ...(inv.status === 'pending' && !inv.isLink ? {
      expiresAt: inviteExpiresAt(inv) ? new Date(inviteExpiresAt(inv) * 1000).toISOString() : null,
      expired: inviteExpired(inv),
    } : {}),
    ...(inv.profile ? {
      ...((inv.profile.firstName || inv.profile.name) ? nameFields(inv.profile) : {}),
      userGroup: inv.profile.userGroup || null,
      customFields: visibleFieldValues(fieldDefs, inv.profile.customFields),
    } : {}),
  })));
});

// POST /v1/admin/invites/resend — resend invite to an email with a pending invite
// One resend: { status, body }. A pending invite (expired or not) is replaced
// by a fresh one with a new 60-day link, keeping the wait-list details.
async function resendInvite(email, adminUser) {
  const addr = String(email || '').toLowerCase();
  const pendingInvite = addr ? await db.getInviteByEmail(addr) : null;
  if (!pendingInvite) return { status: 404, body: { error: 'No pending invite found for this email' } };
  await db.deleteInvite(pendingInvite.inviteToken);
  const inviteToken = generateInviteToken();
  await db.createInvite({
    inviteToken,
    email: addr,
    invitedBy: adminUser.userId,
    profile: pendingInvite.profile || null, // keep a wait-list entry's details
    ...(pendingInvite.forUserId ? { forUserId: pendingInvite.forUserId } : {}),
  });
  const result = pendingInvite.forUserId
    ? await sendAccountInviteEmail(addr, adminUser.name, { firstName: pendingInvite.profile?.firstName })
    : await sendInviteEmail(addr, inviteToken, adminUser.name, { firstName: pendingInvite.profile?.firstName });
  return { status: 201, body: { inviteToken, email: addr, ...result } };
}

admin.post('/v1/admin/invites/resend', async (c) => {
  const { email } = await c.req.json();
  if (!email) return c.json({ error: 'Email is required' }, 400);
  const { status, body } = await resendInvite(email, c.get('user'));
  return c.json(body, status);
});

// PUT /v1/admin/invites/:token/email — body { email }. Fixes a mistyped
// address on a pending invite (expired or not): sends a fresh invite to the new
// address with the same details (a wait-list invite's name, group, answers),
// and the old link stops working at once, since it may have reached someone
// else's inbox. Refused when the new address already has an account, a pending
// invite, or a wait-list entry. Invites for an existing account (forUserId)
// follow the account's email, so they're refused too. Audit: invite_email_changed.
admin.put('/v1/admin/invites/:token/email', async (c) => {
  const invite = await db.getInvite(c.req.param('token'));
  if (!invite || invite.status !== 'pending' || invite.isLink || !invite.email) {
    return c.json({ error: 'Pending invite not found' }, 404);
  }
  if (invite.forUserId) return c.json({ error: 'This invite is for an existing account: change the account’s email instead' }, 400);
  const body = await c.req.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return c.json({ error: 'A valid email is required' }, 400);
  if (email === invite.email.toLowerCase()) return c.json({ error: 'That’s already the invite’s address' }, 400);
  if (await db.getUserByEmail(email)) return c.json({ error: 'A user with this email already exists' }, 409);
  if (await db.getInviteByEmail(email)) return c.json({ error: 'A pending invite already exists for this email' }, 409);
  if (await db.getWaitlistEntryByEmail(email)) return c.json({ error: 'This email is on the wait list: invite that entry instead' }, 409);

  const adminUser = c.get('user');
  const inviteToken = generateInviteToken();
  await db.createInvite({ inviteToken, email, invitedBy: adminUser.userId, profile: invite.profile || null });
  await db.deleteInvite(invite.inviteToken);
  const result = await sendInviteEmail(email, inviteToken, adminUser.name, { firstName: invite.profile?.firstName });
  await db.createAuditLog({
    action: 'invite_email_changed', userId: null, email, performedBy: adminUser.userId,
    details: { from: invite.email, to: email },
  });
  return c.json({ inviteToken, email, ...result });
});

// POST /v1/admin/invites/resend-bulk — body { emails } (≤ 50 per call; the
// client batches). Each pending invite, expired or not, gets a fresh link,
// 5 sends at a time. Returns { results: [{ email, status: 'sent' | 'failed',
// suppressed?, error? }] } and writes one `invites_bulk_resent` audit entry.
export const INVITE_RESEND_BATCH = 50;
admin.post('/v1/admin/invites/resend-bulk', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const emails = Array.isArray(body.emails) ? [...new Set(body.emails.filter((e) => typeof e === 'string' && e).map((e) => e.toLowerCase()))] : [];
  if (!emails.length) return c.json({ error: 'Choose at least one invite' }, 400);
  if (emails.length > INVITE_RESEND_BATCH) return c.json({ error: `Resend at most ${INVITE_RESEND_BATCH} at a time` }, 400);
  const adminUser = c.get('user');
  const results = [];
  await inBatches(emails, async (email) => {
    try {
      const { status, body: r } = await resendInvite(email, adminUser);
      if (status === 201) results.push({ email, status: 'sent', ...(r.suppressed ? { suppressed: true } : {}) });
      else results.push({ email, status: 'failed', error: r.error });
    } catch (err) {
      results.push({ email, status: 'failed', error: err?.message || 'Resend failed' });
    }
  }, { size: 5 });
  await db.createAuditLog({
    action: 'invites_bulk_resent', userId: null, performedBy: adminUser.userId,
    details: { count: results.filter((r) => r.status === 'sent').length, failed: results.filter((r) => r.status === 'failed').length },
  });
  return c.json({ results });
});

admin.delete('/v1/admin/invites/:token', async (c) => {
  const token = c.req.param('token');
  const invite = await db.getInvite(token);
  if (!invite) {
    return c.json({ error: 'Invite not found' }, 404);
  }
  await db.deleteInvite(token);
  return c.json({ ok: true });
});

admin.get('/v1/admin/invites/link', async (c) => {
  const linkInvite = await db.getInviteLinkToken();
  if (!linkInvite) {
    return c.json(null);
  }
  return c.json({
    inviteToken: linkInvite.inviteToken,
    createdAt: linkInvite.createdAt,
    usageCount: linkInvite.usageCount || 0,
    maxUsages: linkInvite.maxUsages || null,
    createdBy: linkInvite.invitedBy,
    ttl: linkInvite.ttl,
  });
});

admin.post('/v1/admin/invites/link', async (c) => {
  const adminUser = c.get('user');

  const existingLink = await db.getInviteLinkToken();
  if (existingLink) {
    await db.deleteInvite(existingLink.inviteToken);
    await db.createAuditLog({
      action: 'invite_link_regenerated',
      userId: null,
      performedBy: adminUser.userId,
      details: JSON.stringify({ oldToken: existingLink.inviteToken }),
    });
  } else {
    await db.createAuditLog({
      action: 'invite_link_created',
      userId: null,
      performedBy: adminUser.userId,
    });
  }

  const inviteToken = generateInviteToken();
  await db.createInvite({
    inviteToken,
    email: null,
    invitedBy: adminUser.userId,
    isLink: true,
    usageCount: 0,
    maxUsages: null,
  });

  const newLink = await db.getInvite(inviteToken);
  return c.json({
    inviteToken: newLink.inviteToken,
    createdAt: newLink.createdAt,
    usageCount: 0,
    maxUsages: null,
    ttl: newLink.ttl,
  }, 201);
});

admin.delete('/v1/admin/invites/link', async (c) => {
  const adminUser = c.get('user');
  const linkInvite = await db.getInviteLinkToken();
  if (!linkInvite) {
    return c.json({ error: 'No invite link found' }, 404);
  }
  await db.deleteInvite(linkInvite.inviteToken);
  await db.createAuditLog({
    action: 'invite_link_deleted',
    userId: null,
    performedBy: adminUser.userId,
    details: JSON.stringify({ token: linkInvite.inviteToken }),
  });
  return c.json({ ok: true });
});

// ── Wait list (#363) ──
// Entries are invites rows with status 'waitlist'; see lib/waitlist.js.

// GET /v1/admin/waitlist — entries, plus whether the form is open and a key exists
admin.get('/v1/admin/waitlist', async (c) => {
  const [invites, { config }, settings] = await Promise.all([
    db.listInvites(), readWaitlistConfig(), db.getSyncData('_system', 'settings'),
  ]);
  const fieldDefs = getFieldDefinitions(settings?.data);
  // Someone can join the wait list after they already have an account or an
  // invite; say so, worked out now so it stays true if that changes.
  const accounts = new Set((await db.listAllUsers()).map((u) => (u.email || '').toLowerCase()));
  const invited = new Set(invites.filter((inv) => inv.status === 'pending' && inv.email).map((inv) => inv.email.toLowerCase()));
  const entries = invites
    .filter((inv) => inv.status === 'waitlist')
    .map((inv) => ({
      inviteToken: inv.inviteToken,
      email: inv.email,
      alreadyRegistered: accounts.has(inv.email.toLowerCase()) ? 'account' : invited.has(inv.email.toLowerCase()) ? 'invite' : null,
      ...nameFields(inv.profile),
      userGroup: inv.profile?.userGroup || null,
      customFields: visibleFieldValues(fieldDefs, inv.profile?.customFields),
      createdAt: inv.createdAt,
      // Proved the address by single sign-on (lib/external-identity.js).
      ssoVerified: inv.profile?.ssoVerified?.provider || null,
    }));
  return c.json({ entries, open: !!config.open, hasApiKey: !!config.apiKeyHash });
});

// PUT /v1/admin/waitlist/settings — body `{ open: boolean }`
admin.put('/v1/admin/waitlist/settings', async (c) => {
  const { open } = await c.req.json();
  if (typeof open !== 'boolean') return c.json({ error: 'open must be true or false' }, 400);
  const { item, config } = await readWaitlistConfig();
  await writeWaitlistConfig(item, { ...config, open });
  return c.json({ open });
});

// POST /v1/admin/waitlist/key — make a new API key; replaces any old one.
// The key is shown once; only its hash is stored.
admin.post('/v1/admin/waitlist/key', async (c) => {
  const apiKey = generateWaitlistApiKey();
  const { item, config } = await readWaitlistConfig();
  await writeWaitlistConfig(item, { ...config, apiKeyHash: hashToken(apiKey) });
  await db.createAuditLog({ action: 'waitlist_key_created', userId: null, performedBy: c.get('user').userId });
  return c.json({ apiKey }, 201);
});

admin.delete('/v1/admin/waitlist/key', async (c) => {
  const { item, config } = await readWaitlistConfig();
  await writeWaitlistConfig(item, { ...config, apiKeyHash: null });
  await db.createAuditLog({ action: 'waitlist_key_revoked', userId: null, performedBy: c.get('user').userId });
  return c.json({ ok: true });
});

// POST /v1/admin/waitlist/:token/invite — send the invite email. The new invite
// carries the entry's name, group and fields so signup can fill them in. When
// the email already has an account, the invite is tied to it (`forUserId`):
// the person sees it in the classroom and by email, and accepting merges the
// answers into their account (lib/account-invites.js).
// One invite from the wait list: { status, body }. Shared by the single and
// bulk routes so they can't drift.
async function inviteWaitlistEntry(entry, adminUser) {
  if (!entry || entry.status !== 'waitlist') return { status: 404, body: { error: 'Wait-list entry not found' } };
  if (await db.getInviteByEmail(entry.email)) {
    return { status: 409, body: { error: 'A pending invite already exists for this email' } };
  }
  const account = await db.getUserByEmail(entry.email);
  const inviteToken = generateInviteToken();
  await db.createInvite({
    inviteToken, email: entry.email, invitedBy: adminUser.userId, profile: entry.profile || null,
    ...(account ? { forUserId: account.userId } : {}),
  });
  await db.deleteInvite(entry.inviteToken);
  const result = account
    ? await sendAccountInviteEmail(entry.email, adminUser.name, { firstName: nameFields(account).firstName })
    : await sendInviteEmail(entry.email, inviteToken, adminUser.name, { firstName: entry.profile?.firstName });
  return { status: 201, body: { inviteToken, email: entry.email, existingAccount: !!account, ...result } };
}

admin.post('/v1/admin/waitlist/:token/invite', async (c) => {
  const entry = await db.getInvite(c.req.param('token'));
  const { status, body } = await inviteWaitlistEntry(entry, c.get('user'));
  return c.json(body, status);
});

// POST /v1/admin/waitlist/invite-bulk — body { tokens } (≤ 50 per call; the
// client sends larger selections in batches so no request nears the 60 s
// timeout). Same rules as the single invite, 5 sends at a time (SES allows
// 14/s). Returns { results: [{ token, email?, status: 'invited' | 'skipped' |
// 'failed', existingAccount?, suppressed?, error? }] } and writes one
// `waitlist_bulk_invited` audit entry.
export const WAITLIST_INVITE_BATCH = 50;
admin.post('/v1/admin/waitlist/invite-bulk', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const tokens = Array.isArray(body.tokens) ? [...new Set(body.tokens.filter((t) => typeof t === 'string' && t))] : [];
  if (!tokens.length) return c.json({ error: 'Choose at least one wait-list entry' }, 400);
  if (tokens.length > WAITLIST_INVITE_BATCH) return c.json({ error: `Invite at most ${WAITLIST_INVITE_BATCH} at a time` }, 400);
  const adminUser = c.get('user');
  const results = [];
  await inBatches(tokens, async (token) => {
    try {
      const entry = await db.getInvite(token);
      const { status, body: r } = await inviteWaitlistEntry(entry, adminUser);
      if (status === 201) results.push({ token, email: r.email, status: 'invited', existingAccount: r.existingAccount, ...(r.suppressed ? { suppressed: true } : {}) });
      else results.push({ token, email: entry?.email, status: status === 409 ? 'skipped' : 'failed', error: r.error });
    } catch (err) {
      results.push({ token, status: 'failed', error: err?.message || 'Invite failed' });
    }
  }, { size: 5 });
  await db.createAuditLog({
    action: 'waitlist_bulk_invited', userId: null, performedBy: adminUser.userId,
    details: { count: results.filter((r) => r.status === 'invited').length, skipped: results.filter((r) => r.status === 'skipped').length, failed: results.filter((r) => r.status === 'failed').length },
  });
  return c.json({ results });
});

// PUT /v1/admin/waitlist/:token — edit an entry's name, email, group, and
// custom fields. Same validation as joining (required fields included). A new
// email must not already belong to a user, a pending invite, or another entry.
admin.put('/v1/admin/waitlist/:token', async (c) => {
  const entry = await db.getInvite(c.req.param('token'));
  if (!entry || entry.status !== 'waitlist') return c.json({ error: 'Wait-list entry not found' }, 404);
  const body = await c.req.json();
  const settings = await db.getSyncData('_system', 'settings');
  const result = validateWaitlistEntry(body, settings?.data || {}, { admin: true });
  if (result.error) return c.json({ error: result.error }, 400);

  if (result.email !== entry.email) {
    if (await db.getUserByEmail(result.email)) return c.json({ error: 'A user with this email already exists' }, 409);
    if (await db.getInviteByEmail(result.email)) return c.json({ error: 'A pending invite already exists for this email' }, 409);
    const other = await db.getWaitlistEntryByEmail(result.email);
    if (other && other.inviteToken !== entry.inviteToken) return c.json({ error: 'This email is already on the wait list' }, 409);
  }

  try {
    // A single sign-on check vouched for the old address only.
    const profile = result.email === entry.email && entry.profile?.ssoVerified ? { ...result.profile, ssoVerified: entry.profile.ssoVerified } : result.profile;
    await db.updateWaitlistEntry(entry.inviteToken, { email: result.email, profile });
  } catch (err) {
    // Invited or removed between the read above and this write.
    if (err.name === 'ConditionalCheckFailedException') return c.json({ error: 'Wait-list entry not found' }, 404);
    throw err;
  }
  return c.json({
    inviteToken: entry.inviteToken,
    email: result.email,
    ...nameFields(result.profile),
    userGroup: result.profile.userGroup,
    customFields: visibleFieldValues(getFieldDefinitions(settings?.data), result.profile.customFields),
    createdAt: entry.createdAt,
  });
});

admin.delete('/v1/admin/waitlist/:token', async (c) => {
  const entry = await db.getInvite(c.req.param('token'));
  if (!entry || entry.status !== 'waitlist') return c.json({ error: 'Wait-list entry not found' }, 404);
  await db.deleteInvite(entry.inviteToken);
  // The "Removed from the wait list" automation: once, since the entry is
  // gone now (a second DELETE is a 404). Never fails the removal.
  try {
    if ((await readAutomations()).waitlistRemoved) {
      await sendTemplated('waitlist-removed', { to: entry.email, vars: { firstName: nameFields(entry.profile || {}).firstName } });
    }
  } catch (err) {
    logger.error('waitlist_removed_email_failed', { error: err?.message || String(err) });
  }
  return c.json({ ok: true });
});

// POST /v1/admin/users/bulk-update — one change for many people at once:
// body `{ userIds, waitlistTokens, set: { field: 'userGroup' | '<custom field id>', value } }`.
// Wait-list entries (by invite token) get the change in their answers
// (`profile`), which signup carries over. Someone who is both a user and a
// wait-list entry (same email) gets it on both, counted once. `value` null or '' clears it. The
// change is validated once (a group must exist; a field value must pass its
// rules), then applied per person; required fields aren't enforced here
// (clearing one just means those learners are asked for it again). Returns
// `{ updated, unchanged, failed: [{ userId | waitlistToken, error }] }` and
// writes one `users_bulk_updated` audit entry.
export const BULK_MAX_USERS = 1000;
const BULK_CONCURRENCY = 10;
admin.post('/v1/admin/users/bulk-update', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const strings = (a) => (Array.isArray(a) ? [...new Set(a.filter((x) => typeof x === 'string' && x))] : []);
  const ids = strings(body.userIds);
  const tokens = strings(body.waitlistTokens);
  if (!ids.length && !tokens.length) return c.json({ error: 'Choose at least one user' }, 400);
  if (ids.length + tokens.length > BULK_MAX_USERS) return c.json({ error: `Update at most ${BULK_MAX_USERS} people at a time` }, 400);
  const field = body.set?.field;
  const raw = body.set?.value;
  if (raw != null && typeof raw !== 'string') return c.json({ error: 'The new value must be text' }, 400);
  const value = raw == null ? '' : raw.trim();
  const settings = (await db.getSyncData('_system', 'settings'))?.data || {};

  let apply; // (user) => updates | null when nothing changes
  let label;
  if (field === 'userGroup') {
    if (value && !(settings.userGroups || []).includes(value)) return c.json({ error: 'Choose one of the classroom’s groups' }, 400);
    label = 'Group';
    apply = (u) => ((u.userGroup || '') === value ? null : { userGroup: value || null });
  } else {
    const def = getFieldDefinitions(settings).find((d) => d.id === field);
    if (!def) return c.json({ error: 'Choose a group or a user field to change' }, 400);
    const err = value ? validateValue(def, value) : null;
    if (err) return c.json({ error: err }, 400);
    label = def.label;
    apply = (u) => {
      const current = u.customFields || {};
      if ((current[def.id] || '') === value) return null;
      const next = { ...current };
      if (value) next[def.id] = value; else delete next[def.id];
      return { customFields: next };
    };
  }

  // One person can be both a user and a wait-list entry (same email: they
  // joined the list, then got an account another way). Whichever row was
  // selected, the change goes to both records, and the person counts once.
  // Everyone is read with two scans up front, and writes run a few at a time,
  // so a 1000-person change finishes well inside the request timeout.
  const [allUsers, allInvites] = await Promise.all([db.listAllUsers(), db.listInvites()]);
  const usersById = new Map(allUsers.map((u) => [u.userId, u]));
  const usersByEmail = new Map(allUsers.filter((u) => u.email).map((u) => [u.email.toLowerCase(), u]));
  const entries = allInvites.filter((i) => i.status === 'waitlist');
  const entriesByToken = new Map(entries.map((e) => [e.inviteToken, e]));
  const entriesByEmail = new Map(entries.filter((e) => e.email).map((e) => [e.email.toLowerCase(), e]));

  const people = new Map(); // email (or id) -> { user, entry }
  const result = { updated: 0, unchanged: 0, failed: [] };
  for (const userId of ids) {
    const user = usersById.get(userId);
    if (!user) { result.failed.push({ userId, error: 'User not found' }); continue; }
    const key = user.email ? user.email.toLowerCase() : `id:${userId}`;
    people.set(key, { user, entry: user.email ? entriesByEmail.get(key) || null : null });
  }
  for (const waitlistToken of tokens) {
    const entry = entriesByToken.get(waitlistToken);
    if (!entry) { result.failed.push({ waitlistToken, error: 'Wait-list entry not found' }); continue; }
    const key = entry.email.toLowerCase();
    if (!people.has(key)) people.set(key, { user: usersByEmail.get(key) || null, entry });
  }

  let waitlistUpdated = 0;
  await inBatches([...people.values()], async ({ user, entry }) => {
    let changed = false;
    let failed = false;
    if (user) {
      try {
        const updates = apply(user);
        if (updates) { await db.updateUser(user.userId, updates); changed = true; }
      } catch (e) {
        result.failed.push({ userId: user.userId, error: e?.message || 'Update failed' });
        failed = true;
      }
    }
    if (entry) {
      try {
        const profile = entry.profile || {};
        const updates = apply({ userGroup: profile.userGroup, customFields: profile.customFields });
        if (updates) {
          await db.updateWaitlistEntry(entry.inviteToken, { email: entry.email, profile: { ...profile, ...updates } });
          changed = true;
          waitlistUpdated++;
        }
      } catch (e) {
        // Invited or removed between the read and the write.
        const error = e?.name === 'ConditionalCheckFailedException' ? 'Wait-list entry not found' : (e?.message || 'Update failed');
        result.failed.push({ waitlistToken: entry.inviteToken, error });
        failed = true;
      }
    }
    // A person whose account changed counts as updated even if their
    // wait-list entry couldn't be (that failure is still reported).
    if (changed) result.updated++;
    else if (!failed) result.unchanged++;
  }, { size: BULK_CONCURRENCY });
  await db.createAuditLog({
    action: 'users_bulk_updated', userId: null, performedBy: c.get('user').userId,
    details: { field, label, cleared: !value, count: result.updated, waitlist: waitlistUpdated, failed: result.failed.length },
  });
  return c.json(result);
});

// DELETE /v1/admin/users/:userId/sso — unlink the account's single sign-on
// identity (lib/external-identity.js). The person signs in with their password
// afterwards; someone without one uses "Forgot password".
admin.delete('/v1/admin/users/:userId/sso', async (c) => {
  const user = await db.getUserById(c.req.param('userId'));
  if (!user) return c.json({ error: 'User not found' }, 404);
  if (!user.ssoKey) return c.json({ ok: true, hasPassword: !!user.passwordHash });
  await db.clearUserSso(user.userId);
  // End their sessions too: one may have been opened through the identity
  // being removed. They sign in again with their password.
  await revokeSessions(user);
  await db.createAuditLog({
    action: 'sso_unlinked', userId: user.userId, email: user.email, performedBy: c.get('user').userId,
    details: { provider: user.ssoKey.split(':')[0], by: 'admin' },
  });
  return c.json({ ok: true, hasPassword: !!user.passwordHash });
});

admin.patch('/v1/admin/users/:userId', async (c) => {
  const userId = c.req.param('userId');
  const user = await db.getUserById(userId);
  if (!user) return c.json({ error: 'User not found' }, 404);
  const body = await c.req.json();
  const updates = {};
  const nameInput = readNameInput(body, { current: user });
  if (nameInput.error) return c.json({ error: nameInput.error }, 400);
  if (nameInput.fields) Object.assign(updates, nameInput.fields);
  if (body.email !== undefined) {
    const email = String(body.email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return c.json({ error: 'A valid email is required' }, 400);
    // Same rule as PATCH /v1/me: two accounts sharing an email would make
    // login (getUserByEmail) ambiguous.
    const existing = await db.getUserByEmail(email);
    if (existing && existing.userId !== userId) return c.json({ error: 'Email already in use' }, 409);
    updates.email = email;
    // Nobody proved the new address (lib/external-identity.js, rule 2).
    updates.emailVerifiedAt = null;
  }
  if (body.username !== undefined) {
    const usernameErr = validateUsername(body.username);
    if (usernameErr) return c.json({ error: usernameErr }, 400);
    const existing = await db.getUserByUsername(body.username);
    if (existing && existing.userId !== userId) {
      return c.json({ error: 'Username already taken' }, 409);
    }
    updates.username = body.username.toLowerCase();
  }
  if (body.userGroup !== undefined) updates.userGroup = body.userGroup;
  if (body.customFields !== undefined) {
    // Same rule as learner self-edits: the result must have every required
    // field filled. (Users who simply haven't been edited yet are prompted by
    // ProfileCompletionGate on their next classroom visit.)
    const settings = await db.getSyncData('_system', 'settings');
    const merged = mergeFieldValues(getFieldDefinitions(settings?.data), user.customFields, body.customFields, { enforceRequired: true });
    if (merged.error) return c.json({ error: merged.error }, 400);
    updates.customFields = merged.values;
  }
  if (Object.keys(updates).length === 0) return c.json({ error: 'No valid fields' }, 400);
  await db.updateUser(userId, updates);
  return c.json({ ok: true });
});

admin.put('/v1/admin/users/:userId/role', async (c) => {
  const userId = c.req.param('userId');
  const adminUser = c.get('user');
  if (userId === adminUser.userId) {
    return c.json({ error: 'Cannot change your own role' }, 400);
  }
  const user = await db.getUserById(userId);
  if (!user) {
    return c.json({ error: 'User not found' }, 404);
  }
  const body = await c.req.json();
  // Accept the legacy name for learner from older clients.
  const role = body.role === 'user' ? 'learner' : body.role;
  if (!ROLES.includes(role)) {
    return c.json({ error: `Role must be one of: ${ROLES.join(', ')}` }, 400);
  }
  const from = normalizeRole(user.role);
  if (from === role) return c.json({ ok: true, role });
  const countAdmins = async () => (await db.listAllUsers()).filter((u) => normalizeRole(u.role) === 'admin').length;
  // Never leave the classroom without an admin.
  if (from === 'admin' && (await countAdmins()) <= 1) {
    return c.json({ error: 'Cannot change the role of the only admin' }, 400);
  }
  // Conditional on the role we read, so a concurrent change to this user
  // isn't overwritten.
  if (!(await db.setUserRoleIf(userId, user.role, role))) {
    return c.json({ error: 'This user’s role just changed. Reload and try again.' }, 409);
  }
  // The check above is read-then-write: two admins demoting each other at
  // the same moment could both pass it. Re-count after writing, and if no
  // admin is left, undo this change. For any interleaving, at least one
  // admin remains.
  if (from === 'admin' && (await countAdmins()) === 0) {
    await db.setUserRoleIf(userId, role, user.role);
    return c.json({ error: 'Cannot remove the last admin' }, 409);
  }
  await db.createAuditLog({
    action: 'role_changed',
    userId,
    email: user.email,
    performedBy: adminUser.userId,
    details: { from, to: role },
  });
  return c.json({ ok: true, role });
});

admin.post('/v1/admin/users/:userId/reset-password', async (c) => {
  const userId = c.req.param('userId');
  const user = await db.getUserById(userId);
  if (!user) {
    return c.json({ error: 'User not found' }, 404);
  }
  // An admin can always send one (no cooldown); only the newest link works.
  const token = await issueResetToken(user, { force: true });
  const r = await sendResetEmail(user.email, token);
  if (r?.suppressed) return c.json({ ok: true, suppressed: true, reason: r.reason, since: r.since });
  return c.json({ ok: true });
});

// Addresses that belong to plato: users, pending invites, wait-list entries.
// The SES suppression list is account-wide (other apps share the account),
// so only these are ever shown or removable here.
async function platoAddresses() {
  const [users, invites] = await Promise.all([db.listAllUsers(), db.listInvites()]);
  return new Set([
    ...users.map((u) => u.email),
    ...invites.filter((i) => i.status === 'pending' || i.status === 'waitlist').map((i) => i.email),
  ].filter(Boolean).map((e) => String(e).toLowerCase()));
}

// GET /v1/admin/email-suppression — plato's addresses that SES won't deliver
// to (bounced, or marked as spam). Empty when SES can't be asked.
admin.get('/v1/admin/email-suppression', async (c) => {
  const [list, ours] = await Promise.all([listSuppressed(), platoAddresses()]);
  const suppressed = (list || []).filter((s) => ours.has(s.email))
    .map(({ email, reason, since }) => ({ email, reason, since }));
  return c.json({ suppressed });
});

// DELETE /v1/admin/email-suppression/:email — take one of plato's addresses
// off the list, e.g. after the person fixed their mailbox. SES suppresses it
// again if it bounces again.
admin.delete('/v1/admin/email-suppression/:email', async (c) => {
  const email = (c.req.param('email') || '').trim().toLowerCase();
  if (!email || !(await platoAddresses()).has(email)) return c.json({ error: 'Not found' }, 404);
  const current = await getSuppression(email);
  try {
    await removeSuppression(email);
  } catch (err) {
    logger.error('email_suppression_remove_failed', { error: err?.name || err?.message || String(err) });
    return c.json({ error: 'Couldn’t update the bounce list. Try again.' }, 502);
  }
  const user = await db.getUserByEmail(email);
  await db.createAuditLog({
    action: 'email_suppression_removed',
    userId: user?.userId || null,
    email,
    performedBy: c.get('user').userId,
    details: { reason: current?.reason || null },
  });
  return c.json({ ok: true });
});

admin.get('/v1/admin/settings', async (c) => {
  const item = await db.getSyncData('_system', 'settings');
  return c.json(item?.data || {});
});

admin.put('/v1/admin/settings', async (c) => {
  const body = await c.req.json();
  const current = await db.getSyncData('_system', 'settings');
  const merged = { ...(current?.data || {}), ...body };
  await db.putSyncData('_system', 'settings', merged, current?.version || 0);
  return c.json(merged);
});

admin.put('/v1/admin/groups', async (c) => {
  const { name, oldName } = await c.req.json().catch(() => ({}));
  const user = c.get('user');
  const result = oldName ? await renameGroup(oldName, name) : await addGroup(name);
  if (result.error) return c.json({ error: result.error }, result.status);
  if (oldName && oldName !== name.trim()) {
    try {
      await db.createAuditLog({ action: 'group_renamed', userId: user.userId, performedBy: user.userId, details: { from: oldName, to: name.trim(), ...result.moved } });
    } catch { /* best-effort */ }
  }
  return c.json(result);
});

// DELETE /v1/admin/groups/:name — remove a group; its members, invites, and
// wait-list entries lose it.
admin.delete('/v1/admin/groups/:name', async (c) => {
  const result = await deleteGroup(decodeURIComponent(c.req.param('name')));
  if (result.error) return c.json({ error: result.error }, result.status);
  return c.json(result);
});

// ── Custom user fields (#364) ──
// Definitions are an ordered array in `_system:settings.userFields`; values
// live on each user record's `customFields`. Validation lives in
// lib/user-fields.js. Responses use `{ userFields: [...] }` (mirrors
// `{ userGroups }`).

async function readUserFieldSettings() {
  const current = await db.getSyncData('_system', 'settings');
  const settings = current?.data || {};
  return { current, settings, fields: getFieldDefinitions(settings) };
}

async function writeUserFields(current, settings, fields) {
  settings.userFields = fields;
  await db.putSyncData('_system', 'settings', settings, current?.version || 0);
}

admin.get('/v1/admin/user-fields', async (c) => {
  const { fields } = await readUserFieldSettings();
  return c.json({ userFields: fields });
});

// POST /v1/admin/user-fields — add a field (appended to the end)
admin.post('/v1/admin/user-fields', async (c) => {
  const body = await c.req.json();
  const { current, settings, fields } = await readUserFieldSettings();
  if (fields.length >= MAX_FIELDS) return c.json({ error: `At most ${MAX_FIELDS} custom fields` }, 400);
  const { field, error } = validateFieldDefinition(body);
  if (error) return c.json({ error }, 400);
  if (fields.some((f) => f.label.toLowerCase() === field.label.toLowerCase())) {
    return c.json({ error: 'A field with that label already exists' }, 409);
  }
  fields.push(field);
  await writeUserFields(current, settings, fields);
  return c.json({ userFields: fields }, 201);
});

// PUT /v1/admin/user-fields/order — reorder; body `{ ids: [...] }` must be a
// permutation of the existing ids.
admin.put('/v1/admin/user-fields/order', async (c) => {
  const { ids } = await c.req.json();
  const { current, settings, fields } = await readUserFieldSettings();
  if (!Array.isArray(ids) || ids.length !== fields.length || new Set(ids).size !== ids.length
    || !ids.every((id) => fields.some((f) => f.id === id))) {
    return c.json({ error: 'ids must list every field exactly once' }, 400);
  }
  const reordered = ids.map((id) => fields.find((f) => f.id === id));
  await writeUserFields(current, settings, reordered);
  return c.json({ userFields: reordered });
});

// Every stored answer to field `id`: on user records, and on the profiles of
// wait-list entries and the invites made from them (#363).
async function storedFieldValues(id) {
  const [users, invites] = await Promise.all([db.listAllUsers(), db.listInvites()]);
  return [
    ...users.map((u) => u.customFields?.[id]),
    ...invites.map((inv) => inv.profile?.customFields?.[id]),
  ].filter((v) => typeof v === 'string' && v.trim());
}

// PUT /v1/admin/user-fields/:id — edit a field: label, required, dropdown
// options, and type. Changing the type (or a dropdown's options) can leave
// stored answers that no longer pass validation; if so, reply 409 with
// `invalidCount` unless the body has `confirmInvalid: true`. Confirmed,
// those answers are kept as-is — every later save through any route
// re-validates, so they must be fixed the next time they're edited.
admin.put('/v1/admin/user-fields/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json();
  const { current, settings, fields } = await readUserFieldSettings();
  const idx = fields.findIndex((f) => f.id === id);
  if (idx === -1) return c.json({ error: 'Field not found' }, 404);
  const { field, error } = validateFieldDefinition({ ...body, type: body.type ?? fields[idx].type }, fields[idx]);
  if (error) return c.json({ error }, 400);
  if (fields.some((f, i) => i !== idx && f.label.toLowerCase() === field.label.toLowerCase())) {
    return c.json({ error: 'A field with that label already exists' }, 409);
  }
  const prev = fields[idx];
  const rulesChanged = field.type !== prev.type
    || (field.type === 'dropdown' && JSON.stringify(field.options) !== JSON.stringify(prev.options));
  if (rulesChanged && body.confirmInvalid !== true) {
    const invalidCount = (await storedFieldValues(id)).filter((v) => validateValue(field, v.trim())).length;
    if (invalidCount > 0) {
      return c.json({
        error: `${invalidCount} existing ${invalidCount === 1 ? 'answer doesn\'t' : 'answers don\'t'} fit the new rules for ${field.label}`,
        invalidCount,
      }, 409);
    }
  }
  fields[idx] = field;
  await writeUserFields(current, settings, fields);
  return c.json({ userFields: fields });
});

// DELETE /v1/admin/user-fields/:id — remove a field and erase its values
// from every user (same cascade as deleting a user group).
admin.delete('/v1/admin/user-fields/:id', async (c) => {
  const id = c.req.param('id');
  const { current, settings, fields } = await readUserFieldSettings();
  const idx = fields.findIndex((f) => f.id === id);
  if (idx === -1) return c.json({ error: 'Field not found' }, 404);
  fields.splice(idx, 1);
  await writeUserFields(current, settings, fields);

  const users = await db.listAllUsers();
  await Promise.all(
    users.filter((u) => u.customFields && Object.hasOwn(u.customFields, id))
      .map((u) => db.removeUserCustomField(u.userId, id))
  );
  // Wait-list entries and the invites made from them (#363) carry answers too.
  const invites = await db.listInvites();
  await Promise.all(
    invites.filter((inv) => inv.profile?.customFields && Object.hasOwn(inv.profile.customFields, id))
      .map((inv) => {
        const { [id]: _removed, ...rest } = inv.profile.customFields;
        return db.setInviteProfile(inv.inviteToken, { ...inv.profile, customFields: rest });
      })
  );

  return c.json({ userFields: fields });
});

admin.delete('/v1/admin/users/:userId', async (c) => {
  const userId = c.req.param('userId');
  const adminUser = c.get('user');
  if (userId === adminUser.userId) {
    return c.json({ error: 'Cannot delete yourself' }, 400);
  }
  const user = await db.getUserById(userId);
  if (!user) {
    return c.json({ error: 'User not found' }, 404);
  }
  // Log deletion before destroying data
  await db.createAuditLog({
    action: 'user_deleted',
    userId,
    email: user.email,
    performedBy: adminUser.userId,
    details: { name: user.name, userGroup: user.userGroup, role: user.role, selfDelete: false },
  });

  // Emit userDeleted BEFORE the cascade — plugins can react with the user's data
  // still in place. Hook errors are caught by emit() and don't block deletion.
  await emitHook('userDeleted', { userId, email: user.email, role: normalizeRole(user.role) });

  // Delete all sync data for this user (cascades plugin userMeta:* records too)
  const syncItems = await db.getAllSyncData(userId);
  await Promise.all(syncItems.map((item) => db.deleteSyncData(userId, item.dataKey)));
  await db.deleteUser(userId);
  return c.json({ ok: true });
});

// ── Content management (prompts, lessons, knowledge base, theme) ──

admin.get('/v1/admin/prompts', async (c) => {
  const items = await db.getAllSyncData('_system');
  const prompts = items
    .filter(i => i.dataKey.startsWith('prompt:'))
    .map(i => ({
      name: i.dataKey.slice('prompt:'.length),
      updatedAt: i.updatedAt,
      updatedBy: i.data.updatedBy || null,
    }));
  return c.json(prompts);
});

admin.get('/v1/admin/prompts/:name', async (c) => {
  const name = c.req.param('name');
  const item = await db.getSyncData('_system', `prompt:${name}`);
  if (!item) return c.json({ error: 'Prompt not found' }, 404);
  return c.json({ name, content: item.data.content, updatedAt: item.updatedAt });
});

admin.put('/v1/admin/prompts/:name', async (c) => {
  const name = c.req.param('name');
  const { content } = await c.req.json();
  if (content === undefined) return c.json({ error: 'content is required' }, 400);
  const adminUser = c.get('user');
  const current = await db.getSyncData('_system', `prompt:${name}`);
  await db.putSyncData('_system', `prompt:${name}`, {
    content,
    updatedBy: adminUser.userId,
  }, current?.version || 0);
  return c.json({ name, ok: true });
});

admin.get('/v1/admin/lessons', async (c) => {
  const items = await db.getAllSyncData('_system');
  const lessons = items
    .filter(i => i.dataKey.startsWith('lesson:'))
    .map(i => ({
      lessonId: i.dataKey.slice('lesson:'.length),
      name: i.data.name || i.dataKey.slice('lesson:'.length),
      isBuiltIn: i.data.isBuiltIn || false,
      status: normalizeStatus(i.data.status, !!i.data.markdown),
      sharedWith: i.data.sharedWith || [],
      course: i.data.course || null,
      createdByName: i.data.createdByName || null,
      updatedByName: i.data.updatedByName || null,
      updatedAt: i.updatedAt,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return c.json(lessons);
});

admin.get('/v1/admin/lessons/:lessonId', async (c) => {
  const lessonId = c.req.param('lessonId');
  const item = await db.getSyncData('_system', `lesson:${lessonId}`);
  if (!item) return c.json({ error: 'Lesson not found' }, 404);
  return c.json({ lessonId, ...item.data, updatedAt: item.updatedAt });
});

admin.put('/v1/admin/lessons/:lessonId', async (c) => {
  const lessonId = c.req.param('lessonId');
  const body = await c.req.json();
  const adminUser = c.get('user');
  const current = await db.getSyncData('_system', `lesson:${lessonId}`);
  const markdownToValidate = body.markdown || current?.data?.markdown;
  const hasMarkdown = !!markdownToValidate;
  const newStatus = normalizeStatus(body.status || current?.data?.status, hasMarkdown);
  const currentStatus = normalizeStatus(current?.data?.status, !!current?.data?.markdown);
  // Drafts are allowed without markdown (they hold a mid-creation conversation).
  // Any non-draft lesson must have markdown.
  if (newStatus !== 'draft' && !hasMarkdown) {
    return c.json({ error: 'markdown is required' }, 400);
  }
  const isGoingPublic = newStatus === 'public' && currentStatus !== 'public';
  const isLeavingDraft = currentStatus === 'draft' && newStatus !== 'draft';
  const markdownChanged = body.markdown && body.markdown !== current?.data?.markdown;
  if ((markdownChanged || isGoingPublic || isLeavingDraft) && hasMarkdown) {
    const mdError = validateLessonMarkdown(markdownToValidate);
    if (mdError) return c.json({ error: mdError }, 400);
  }
  // sharedWith is independent of status — validate format if provided
  const sharedWith = body.sharedWith !== undefined ? body.sharedWith : (current?.data?.sharedWith || []);
  if (sharedWith.length > 0 && (!Array.isArray(sharedWith) || !sharedWith.every(id => typeof id === 'string'))) {
    return c.json({ error: 'sharedWith must be an array of user ID strings' }, 400);
  }
  // course is an optional string courseId or null. Don't validate that the
  // courseId points to an existing course — DELETE on a course cascades to
  // clear it from lessons, but we tolerate transient drift.
  let course = body.course !== undefined ? body.course : (current?.data?.course ?? null);
  if (course !== null && course !== undefined && typeof course !== 'string') {
    return c.json({ error: 'course must be a string courseId or null' }, 400);
  }
  if (course === '') course = null;
  const data = {
    markdown: markdownToValidate || '',
    name: body.name || current?.data?.name || lessonId,
    isBuiltIn: body.isBuiltIn || false,
    status: newStatus,
    sharedWith,
    course,
    conversation: body.conversation !== undefined ? body.conversation : (current?.data?.conversation || null),
    readiness: body.readiness !== undefined ? body.readiness : (current?.data?.readiness ?? null),
    updatedBy: adminUser.userId,
    updatedByName: adminUser.username || adminUser.email,
    createdBy: current?.data?.createdBy || adminUser.userId,
    createdByName: current?.data?.createdByName || adminUser.username || adminUser.email,
    createdAt: current?.data?.createdAt || new Date().toISOString(),
    // When it first went public, for "new lessons" in the weekly digest (#400).
    ...(current?.data?.publishedAt ? { publishedAt: current.data.publishedAt }
      : isGoingPublic ? { publishedAt: new Date().toISOString() } : {}),
    // Bundled lessons (#443) keep their marker, so an edit makes the copy
    // "customized" instead of detaching it from upstream updates.
    ...(current?.data?.bundled ? { bundled: current.data.bundled } : {}),
  };
  await db.putSyncData('_system', `lesson:${lessonId}`, data, current?.version || 0);
  return c.json({ lessonId, ok: true });
});

// POST /v1/admin/lessons/bulk-update — one visibility change for many lessons
// (#526): body `{ lessonIds (≤ 500), status: 'public' | 'private',
// share?: { mode: 'add' | 'replace', userIds } }`. Same rules as the
// single-lesson PUT: true drafts can't change here (they have no lesson yet),
// going public validates the markdown and stamps `publishedAt` once, a public
// lesson's `sharedWith` is emptied, and the bundled marker stays. Everything
// else on the record is kept. Reads every lesson once and writes 10 at a time.
// Returns `{ updated, unchanged, failed: [{ lessonId, name, error }] }` and
// writes one `lessons_bulk_updated` audit entry.
export const LESSONS_BULK_MAX = 500;
admin.post('/v1/admin/lessons/bulk-update', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const ids = Array.isArray(body.lessonIds) ? [...new Set(body.lessonIds.filter((x) => typeof x === 'string' && x))] : [];
  if (!ids.length) return c.json({ error: 'Choose at least one lesson' }, 400);
  if (ids.length > LESSONS_BULK_MAX) return c.json({ error: `Update at most ${LESSONS_BULK_MAX} lessons at a time` }, 400);
  const status = body.status;
  if (status !== 'public' && status !== 'private') return c.json({ error: 'Choose public or private' }, 400);
  const share = body.share;
  if (share !== undefined && share !== null) {
    if (status !== 'private') return c.json({ error: 'Only private lessons are shared with people' }, 400);
    if (!['add', 'replace'].includes(share.mode) || !Array.isArray(share.userIds) || !share.userIds.every((x) => typeof x === 'string')) {
      return c.json({ error: 'share needs a mode (add or replace) and a list of user ids' }, 400);
    }
  }
  const shareIds = share ? [...new Set(share.userIds)] : [];
  if (shareIds.length) {
    const known = new Set((await db.listAllUsers()).map((u) => u.userId));
    const unknown = shareIds.filter((id) => !known.has(id));
    if (unknown.length) return c.json({ error: `Unknown user: ${unknown[0]}` }, 400);
  }

  const adminUser = c.get('user');
  const items = new Map((await db.getAllSyncData('_system'))
    .filter((i) => i.dataKey.startsWith('lesson:'))
    .map((i) => [i.dataKey.slice('lesson:'.length), i]));
  const result = { updated: 0, unchanged: 0, failed: [] };
  const now = new Date().toISOString();
  await inBatches(ids, async (lessonId) => {
    const item = items.get(lessonId);
    if (!item) { result.failed.push({ lessonId, error: 'Lesson not found' }); return; }
    const data = item.data || {};
    const name = data.name || lessonId;
    const current = normalizeStatus(data.status, !!data.markdown);
    if (current === 'draft') { result.failed.push({ lessonId, name, error: 'Still a draft: finish creating it first' }); return; }
    if (status === 'public' && current !== 'public') {
      const mdError = validateLessonMarkdown(data.markdown);
      if (mdError) { result.failed.push({ lessonId, name, error: mdError }); return; }
    }
    const before = data.sharedWith || [];
    const sharedWith = status === 'public' ? []
      : !share ? before
        : share.mode === 'replace' ? shareIds
          : [...new Set([...before, ...shareIds])];
    const same = current === status && sharedWith.length === before.length && sharedWith.every((id) => before.includes(id));
    if (same) { result.unchanged++; return; }
    const next = {
      ...data,
      status,
      sharedWith,
      updatedBy: adminUser.userId,
      updatedByName: adminUser.username || adminUser.email,
      ...(!data.publishedAt && status === 'public' ? { publishedAt: now } : {}),
    };
    try {
      await db.putSyncData('_system', `lesson:${lessonId}`, next, item.version || 0);
      result.updated++;
    } catch (e) {
      // Changed by someone else since the read (version check).
      result.failed.push({ lessonId, name, error: e?.name === 'ConditionalCheckFailedException' || /version/i.test(e?.message || '') ? 'Changed by someone else; try again' : (e?.message || 'Update failed') });
    }
  }, { size: 10 });
  await db.createAuditLog({
    action: 'lessons_bulk_updated', userId: null, performedBy: adminUser.userId,
    details: { status, share: share ? { mode: share.mode, count: shareIds.length } : null, count: result.updated, failed: result.failed.length },
  });
  return c.json(result);
});

// PUT /v1/admin/lessons/:lessonId/conversation — auto-save conversation without requiring markdown
admin.put('/v1/admin/lessons/:lessonId/conversation', async (c) => {
  const lessonId = c.req.param('lessonId');
  const body = await c.req.json();
  const current = await db.getSyncData('_system', `lesson:${lessonId}`);
  if (!current) return c.json({ error: 'Lesson not found' }, 404);
  const data = { ...current.data };
  data.conversation = body.conversation || null;
  if (body.readiness !== undefined) data.readiness = body.readiness;
  await db.putSyncData('_system', `lesson:${lessonId}`, data, current.version);
  return c.json({ ok: true });
});

admin.delete('/v1/admin/lessons/:lessonId', async (c) => {
  const lessonId = c.req.param('lessonId');
  const item = await db.getSyncData('_system', `lesson:${lessonId}`);
  if (!item) return c.json({ error: 'Lesson not found' }, 404);
  await db.deleteSyncData('_system', `lesson:${lessonId}`);
  return c.json({ ok: true });
});

// ── Bundled lessons (#443): Getting Started; see lib/bundled-lessons.js ──
admin.get('/v1/admin/bundled-lessons', async (c) => c.json({ lessons: await bundledLessonStatus() }));

// POST /v1/admin/bundled-lessons/:lessonId — body { action: 'apply' | 'dismiss' | 'dismiss-publish' }
admin.post('/v1/admin/bundled-lessons/:lessonId', async (c) => {
  const lessonId = c.req.param('lessonId');
  const { action } = await c.req.json().catch(() => ({}));
  const user = c.get('user');
  const result = await actOnBundledLesson(lessonId, action, user);
  if (result.error) return c.json({ error: result.error }, result.status);
  if (action === 'apply') {
    try {
      await db.createAuditLog({ action: 'bundled_lesson_updated', userId: user.userId, performedBy: user.userId, details: { lessonId, version: result.version } });
    } catch { /* best-effort */ }
  }
  return c.json(result);
});

// ── Notifications (#388, #389, #400): routes/admin-notifications.js ──
registerNotificationRoutes(admin);

// ── Courses, units, lessons order (#408) ──
// Units are stored as _system:course:<id>, courses as _system:program:<id>.
// Routes and rules live in routes/admin-hierarchy.js and lib/hierarchy.js.
registerHierarchyRoutes(admin);

admin.get('/v1/admin/knowledge-base', async (c) => {
  const item = await db.getSyncData('_system', 'knowledgeBase');
  const data = item?.data || {};
  let updatedByName = null;
  if (data.updatedBy && data.updatedBy !== 'setup') {
    const user = await db.getUserById(data.updatedBy);
    updatedByName = user?.name || user?.username || user?.email || null;
  }
  return c.json({
    content: data.content || '',
    conversation: data.conversation || null,
    readiness: data.readiness ?? null,
    updatedAt: item?.updatedAt || null,
    updatedByName,
  });
});

admin.put('/v1/admin/knowledge-base', async (c) => {
  const body = await c.req.json();
  if (body.content === undefined) return c.json({ error: 'content is required' }, 400);
  const current = await db.getSyncData('_system', 'knowledgeBase');
  const adminUser = c.get('user');
  await db.putSyncData('_system', 'knowledgeBase', {
    content: body.content,
    conversation: body.conversation !== undefined ? body.conversation : (current?.data?.conversation || null),
    readiness: body.readiness !== undefined ? body.readiness : (current?.data?.readiness ?? null),
    updatedBy: adminUser.userId,
  }, current?.version || 0);
  return c.json({ ok: true });
});

// PUT /v1/admin/knowledge-base/conversation — auto-save KB editor conversation
admin.put('/v1/admin/knowledge-base/conversation', async (c) => {
  const body = await c.req.json();
  const current = await db.getSyncData('_system', 'knowledgeBase');
  const adminUser = c.get('user');
  await db.putSyncData('_system', 'knowledgeBase', {
    content: current?.data?.content || '',
    conversation: body.conversation || null,
    readiness: body.readiness !== undefined ? body.readiness : (current?.data?.readiness ?? null),
    updatedBy: adminUser.userId,
  }, current?.version || 0);
  return c.json({ ok: true });
});

admin.get('/v1/admin/theme', async (c) => {
  const item = await db.getSyncData('_system', 'settings');
  const settings = item?.data || {};
  return c.json({
    theme: settings.theme || {},
    logoBase64: settings.logoBase64 || null,
    classroomName: settings.classroomName || settings.logoAlt || '',
  });
});

admin.put('/v1/admin/theme', async (c) => {
  const body = await c.req.json();
  const current = await db.getSyncData('_system', 'settings');
  const settings = { ...(current?.data || {}) };
  if (body.theme !== undefined) settings.theme = body.theme;
  if (body.logoBase64 !== undefined) settings.logoBase64 = body.logoBase64;
  if (body.classroomName !== undefined) {
    settings.classroomName = body.classroomName;
    settings.logoAlt = body.classroomName; // backward compat
  }
  await db.putSyncData('_system', 'settings', settings, current?.version || 0);
  return c.json({ ok: true });
});


// ── Slack integration moved to plugins/slack/ ──
// Slack endpoints now live at /v1/plugins/slack/admin/* via the plugin registry.
// A backwards-compat shim in server/src/index.js re-routes /v1/admin/slack/* for
// one release. See plugins/slack/server/index.js.

// ── Plugin admin endpoints ──

// GET /v1/admin/plugins — list all known plugins, including disabled and load-failed.
// writeOnly settings (e.g. Slack's bot token) are stripped from responses; the host
// is the source of truth for those values, the client never needs them back.
admin.get('/v1/admin/plugins', async (c) => {
  await pluginRegistry.sync();
  return c.json(pluginRegistry.list().map((e) => {
    const view = pluginRegistry.publicView(e);
    return { ...view, settings: pluginRegistry.sanitizeSettings(e) };
  }));
});

admin.put('/v1/admin/plugins/:id/activation', async (c) => {
  await pluginRegistry.sync(); // this container's copy can be older than the stored record
  const id = c.req.param('id');
  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON body required' }, 400);
  }
  if (typeof body?.enabled !== 'boolean') {
    return c.json({ error: 'enabled (boolean) is required' }, 400);
  }
  const { enabled } = body;
  try {
    const entry = await pluginRegistry.setEnabled(id, enabled);
    return c.json(pluginRegistry.publicView(entry));
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

// POST /v1/admin/plugins/:id/uninstall-data — run the plugin's onUninstall
// hook and clear its activation/settings entry. Plugin must be disabled first
// (registry refuses otherwise). Body: { confirm: '<plugin id>' } — the admin
// must type the plugin id to confirm, mirroring GitHub's repo-deletion gate.
// Audit-logged.
admin.post('/v1/admin/plugins/:id/uninstall-data', async (c) => {
  await pluginRegistry.sync(); // this container's copy can be older than the stored record
  const id = c.req.param('id');
  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'JSON body required' }, 400); }
  if (body?.confirm !== id) {
    return c.json({ error: `Type the plugin id (${id}) in "confirm" to proceed` }, 400);
  }
  const adminUser = c.get('user');
  try {
    await pluginRegistry.uninstallData(id);
  } catch (err) {
    logger.error('plugin_uninstall_failed', { pluginId: id, error: err.message });
    return c.json({ error: err.message }, 400);
  }
  await db.createAuditLog({
    action: 'plugin_data_uninstalled',
    userId: adminUser.userId,
    email: adminUser.email,
    performedBy: adminUser.userId,
    details: { pluginId: id },
  });
  return c.json({ ok: true });
});

admin.put('/v1/admin/plugins/:id/settings', async (c) => {
  await pluginRegistry.sync(); // this container's copy can be older than the stored record
  const id = c.req.param('id');
  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'JSON body required' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'settings object required' }, 400);
  }
  // writeOnly fields (e.g. a bot token) are never sent to the client, so a
  // panel saving other settings can't include them. Keep the stored value
  // when the body leaves one out; an explicit null still clears it.
  const current = pluginRegistry.get(id);
  const schemaProps = current?.manifest?.settingsSchema?.properties || {};
  for (const [key, def] of Object.entries(schemaProps)) {
    if (def?.writeOnly && !(key in body) && current.settings?.[key] !== undefined) body[key] = current.settings[key];
  }
  // A string longer than its declared `maxLength` is refused: every plugin's
  // settings share one `_system:plugins:activation` item (400 KB on DynamoDB)
  // that's read on many requests, so e.g. a sign-in button icon is capped here.
  for (const [key, def] of Object.entries(schemaProps)) {
    if (Number.isInteger(def?.maxLength) && typeof body[key] === 'string' && body[key].length > def.maxLength) {
      return c.json({ error: `${def.title || key} is too long (${def.maxLength} characters at most)` }, 400);
    }
  }
  try {
    const entry = await pluginRegistry.updateSettings(id, body);
    return c.json({ ...pluginRegistry.publicView(entry), settings: pluginRegistry.sanitizeSettings(entry) });
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

// GET /v1/admin/stats/lessons — lesson pacing + learner engagement KPIs
//
// Powers the admin dashboard at `/plato`. Two families of metrics:
//   - Pacing: how on-target completed lessons are (on-target rate, over-target
//     count, extended-lesson count). MAX_EXCHANGES is a design target, never a
//     cutoff. `extendedThreshold` (2x target) is informational only — a lesson
//     that runs that long signals a lesson-design mismatch, not a coach
//     failure.
//   - Engagement: `pctStarted` (target >90%) and `pctCompletedHalf` (target
//     >50%). Denominator is non-admin users; "started" = ≥1 lessonKB:* of any
//     status; "completed half" = lessonsCompleted / lessonsAvailable > 0.5
//     (strict — exactly 50% does not count).
//
// Response shape: a flat object with all metric fields plus a `computedAt`
// ISO timestamp (server-generated). The dashboard renders this directly.
//
// Caching: stale-while-revalidate (see server/src/lib/lesson-stats-cache.js).
// Fresh window 10 min; stale window 10 min – 24 h serves cached + fires an
// async Lambda self-invoke for refresh; older than 24 h or missing recomputes
// synchronously. The fan-in (every user × every sync-data item) means the
// recompute should never be on the hot path.
//
// `?refresh=1` bypasses the cache and recomputes synchronously — the dashboard's
// Refresh button uses it. Admin-gated like everything under /v1/admin.

// Pure aggregation — no Hono, no cache, no auth. Exported so the async-refresh
// path (server/src/index.js handler dispatching a self-invoke) can call it
// directly without going through the HTTP layer.
/**
 * Each person's share of the lesson stats, so the dashboard can add up only
 * the people an admin filters to. One row per person with any published
 * lesson started, values in this order. A person with no row started none.
 */
export const PEOPLE_COLUMNS = ['userId', 'completed', 'withinTarget', 'overTarget', 'extended', 'exchangesWithin', 'exchangesOver', 'durationMinutes', 'durations', 'active'];
/** Rows per `_stats:lessons:people:<n>` record (about 70 bytes each, far under DynamoDB's 400 KB item limit). */
export const PEOPLE_CHUNK = 1000;
/**
 * Where the rows live: their own partition, not `_system`. Every learner
 * request reads `_system` (through system-cache), so rows there would slow
 * every page load as the user count grows.
 */
export const STATS_PARTITION = '_stats';

export async function computeLessonStats() {
  return (await computeLessonStatsWithPeople()).stats;
}

export async function computeLessonStatsWithPeople() {
  const extendedThreshold = MAX_EXCHANGES * 2;
  const people = [];
  const users = await db.listAllUsers();
  const systemItems = await db.getAllSyncData('_system');
  // Only published (public) lessons feed any KPI. A learner's completion
  // counts iff its lesson id maps to a public `_system:lesson:*` record —
  // drafts, privates (even when shared), and custom lessons are all excluded.
  const publicIds = publicLessonIds(systemItems);
  const lessonsAvailable = publicIds.size; // same denominator for every learner

  // Pacing aggregates
  let withinTarget = 0;
  let overTarget = 0;
  let extendedLessons = 0; // completed lessons that ran past 2× target
  let totalExchangesWithin = 0;
  let totalExchangesOver = 0;
  let activeLessons = 0;
  const durations = []; // in minutes

  // Engagement aggregates (#TARGET_STARTED_PCT / #TARGET_COMPLETED_HALF_PCT)
  let activeLearners = 0;       // non-admin users
  let learnersStarted = 0;      // ≥1 lessonKB:* record of any status
  let learnersCompletedHalf = 0; // completed > 50% of lessons available to them

  for (const user of users) {
    const isLearner = normalizeRole(user.role) === 'learner';
    // Only `lessonKB:*` (counts/pacing) is read for everyone. A conversation
    // (`messages:*`, up to 340 KB each) is read only for a legacy completed KB
    // without startedAt/completedAt, which needs it for the duration
    // (#451 scale review H5: reading every conversation was ~440 MB a pass).
    const kbItems = await db.getSyncDataByPrefix(user.userId, 'lessonKB:');
    let userHasStarted = false;
    let userCompleted = 0;
    // This person's share (PEOPLE_COLUMNS), added to the totals as before.
    const mine = { within: 0, over: 0, extended: 0, exWithin: 0, exOver: 0, durSum: 0, durN: 0, active: 0 };

    for (const item of kbItems) {
      if (!publicIds.has(item.dataKey.slice('lessonKB:'.length))) continue;
      const kb = item.data;
      if (!kb) continue;
      userHasStarted = true;
      if (kb.status === 'completed') {
        userCompleted++;
        const exchanges = kb.activitiesCompleted || 0;
        if (exchanges <= MAX_EXCHANGES) {
          withinTarget++;
          totalExchangesWithin += exchanges;
          mine.within++; mine.exWithin += exchanges;
        } else {
          overTarget++;
          totalExchangesOver += exchanges;
          mine.over++; mine.exOver += exchanges;
          if (exchanges >= extendedThreshold) { extendedLessons++; mine.extended++; }
        }
        const before = durations.length;
        if (kb.startedAt && kb.completedAt) {
          durations.push((kb.completedAt - kb.startedAt) / 60000);
        } else {
          const lessonId = item.dataKey.replace('lessonKB:', '');
          const msgItem = await db.getSyncData(user.userId, `messages:${lessonId}`).catch(() => null);
          const msgs = msgItem?.data;
          if (Array.isArray(msgs) && msgs.length >= 2) {
            const first = msgs[0]?.timestamp;
            const last = msgs[msgs.length - 1]?.timestamp;
            if (first && last) durations.push((last - first) / 60000);
          }
        }
        if (durations.length > before) { mine.durSum += durations[durations.length - 1]; mine.durN++; }
      } else {
        activeLessons++;
        mine.active++;
      }
    }
    if (userHasStarted) {
      people.push([user.userId, userCompleted, mine.within, mine.over, mine.extended, mine.exWithin, mine.exOver, +mine.durSum.toFixed(2), mine.durN, mine.active]);
    }

    if (isLearner) {
      activeLearners++;
      if (userHasStarted) learnersStarted++;
      if (lessonsAvailable > 0 && userCompleted / lessonsAvailable > 0.5) learnersCompletedHalf++;
    }
  }

  const totalCompletions = withinTarget + overTarget;
  const avgDurationMinutes = durations.length
    ? +(durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(1)
    : null;

  const stats = {
    totalCompletions,
    withinTarget,
    overTarget,
    extendedLessons, // subset of overTarget that ran past 2× target — informational
    exchangeTarget: MAX_EXCHANGES,
    extendedThreshold,
    avgExchangesPerCompletion: totalCompletions ? +((totalExchangesWithin + totalExchangesOver) / totalCompletions).toFixed(1) : null,
    avgExchangesWithinTarget: withinTarget ? +(totalExchangesWithin / withinTarget).toFixed(1) : null,
    avgExchangesOverTarget: overTarget ? +(totalExchangesOver / overTarget).toFixed(1) : null,
    avgDurationMinutes,
    activeLessons,
    // Engagement KPIs
    activeLearners,
    learnersStarted,
    learnersCompletedHalf,
    pctStarted: activeLearners > 0 ? +((learnersStarted / activeLearners) * 100).toFixed(1) : null,
    pctCompletedHalf: activeLearners > 0 ? +((learnersCompletedHalf / activeLearners) * 100).toFixed(1) : null,
    targetStartedPct: 90,
    targetCompletedHalfPct: 50,
    // The same for everyone; the dashboard needs it to add up a filtered group.
    lessonsAvailable,
  };
  return { stats, people };
}

/** Saves the per-person rows beside the cache, stamped with its computedAt (a reader ignores rows from another run). */
async function savePeopleRows(people, computedAt) {
  const chunks = Math.max(1, Math.ceil(people.length / PEOPLE_CHUNK));
  for (let n = 0; n < chunks; n++) {
    const key = `lessons:people:${n}`;
    const data = { computedAt, rows: people.slice(n * PEOPLE_CHUNK, (n + 1) * PEOPLE_CHUNK) };
    const cur = await db.getSyncData(STATS_PARTITION, key).catch(() => null);
    await db.putSyncData(STATS_PARTITION, key, data, cur?.version || 0).catch(async (err) => {
      if (err?.name !== 'ConditionalCheckFailedException') throw err;
      const again = await db.getSyncData(STATS_PARTITION, key);
      await db.putSyncData(STATS_PARTITION, key, data, again?.version || 0);
    });
  }
}

/** The per-person rows from the run that made `computedAt`, or null when there are none (a cache from before rows were saved). */
export async function loadPeopleRows(computedAt) {
  const items = await db.getSyncDataByPrefix(STATS_PARTITION, 'lessons:people:').catch(() => []);
  const mine = (items || []).filter((i) => i?.data?.computedAt === computedAt);
  if (!mine.length) return null;
  return mine.sort((a, b) => Number(a.dataKey.split(':').pop()) - Number(b.dataKey.split(':').pop())).flatMap((i) => i.data.rows || []);
}

export async function recomputeAndCacheLessonStats() {
  const { stats, people } = await computeLessonStatsWithPeople();
  const computedAt = new Date().toISOString();
  // Rows first: a reader that sees the new cache finds its rows.
  await savePeopleRows(people, computedAt).catch((err) => logger.warn('stats_people_save_failed', { error: String(err?.message || err) }));
  // Written without `refreshingAt`, which clears the marker below.
  const cur = await db.getSyncData('_system', 'stats:lessons').catch(() => null);
  await db.putSyncData('_system', 'stats:lessons', { computedAt, stats }, cur?.version || 0).catch(async (err) => {
    // Another container wrote first; write over it (both are fresh).
    if (err?.name !== 'ConditionalCheckFailedException') throw err;
    const again = await db.getSyncData('_system', 'stats:lessons');
    await db.putSyncData('_system', 'stats:lessons', { computedAt, stats }, again?.version || 0);
  });
  return { computedAt, stats };
}

// At most one background recompute at a time: `refreshingAt` on the cache
// record, claimed with a version-conditioned write. Ten admins opening the
// dashboard used to start ten recomputes (#451 scale review H5). A claim
// older than this is treated as abandoned.
export const REFRESH_CLAIM_MS = 5 * 60 * 1000;
async function refreshInBackground(cached) {
  const claimedAt = Date.parse(cached?.data?.refreshingAt || '');
  if (Number.isFinite(claimedAt) && Date.now() - claimedAt < REFRESH_CLAIM_MS) return false;
  try {
    await db.putSyncData('_system', 'stats:lessons', { ...cached.data, refreshingAt: new Date().toISOString() }, cached.version || 0);
  } catch (err) {
    if (err?.name === 'ConditionalCheckFailedException') return false; // someone else claimed it
    throw err;
  }
  // A separate invocation (awaited: an Event invoke returns in tens of ms,
  // and a pending call would die when the container freezes).
  return kickoffAsyncRefresh();
}

admin.get('/v1/admin/stats/lessons', async (c) => {
  const params = new URL(c.req.url).searchParams;
  const force = params.get('refresh') === '1';
  // `?include=people`: each person's share too (PEOPLE_COLUMNS), so the
  // dashboard can count only the people an admin filters to. `people` is null
  // when the cache predates per-person rows; the next refresh adds them.
  const withPeople = async (body) => (params.get('include') === 'people'
    ? { ...body, peopleColumns: PEOPLE_COLUMNS, people: await loadPeopleRows(body.computedAt) }
    : body);
  if (!force) {
    const cached = await db.getSyncData('_system', 'stats:lessons');
    const status = classifyCache(cached);
    if (status === 'fresh') {
      return c.json(await withPeople({ ...cached.data.stats, computedAt: cached.data.computedAt }));
    }
    // Stale or expired: serve what's there and refresh in the background. A
    // synchronous recompute walks every learner and would time out the
    // request at scale. Only a brand-new install (no cache yet), or a
    // server with no background function (local dev) and an expired
    // cache, computes on the request.
    if (cached?.data?.stats && (status === 'stale' || canRefreshAsync())) {
      await refreshInBackground(cached);
      return c.json(await withPeople({ ...cached.data.stats, computedAt: cached.data.computedAt, ...(status === 'expired' ? { stale: true } : {}) }));
    }
  }
  const { computedAt, stats } = await recomputeAndCacheLessonStats();
  return c.json(await withPeople({ ...stats, computedAt }));
});

// GET /v1/admin/users/:userId/stats — per-user activity metrics for the
// admin user-detail panel (issue #136). Computed on demand from sync-data;
// no precomputation. Window is the last `days` calendar days (default 30) in UTC.
//
// Duration is exchange-based (activitiesCompleted × MINS_PER_EXCHANGE) to
// match `/v1/admin/stats/lessons` and AdminHome — wall-clock minutes inflate
// from multi-session lessons. `lastActiveAt` is the user's most recent
// activity timestamp (updated on login + refresh, per the denormalization policy).
admin.get('/v1/admin/users/:userId/stats', async (c) => {
  const userId = c.req.param('userId');
  const user = await db.getUserById(userId);
  if (!user) return c.json({ error: 'User not found' }, 404);

  const url = new URL(c.req.url);
  const daysParam = parseInt(url.searchParams.get('days') || '30', 10);
  const days = Number.isFinite(daysParam) && daysParam > 0 && daysParam <= 365 ? daysParam : 30;

  const systemItems = await db.getAllSyncData('_system');
  const publicIds = publicLessonIds(systemItems);
  const lessonNames = new Map();
  for (const item of systemItems) {
    if (item.dataKey?.startsWith('lesson:')) {
      const id = item.dataKey.slice('lesson:'.length);
      lessonNames.set(id, item.data?.name || id);
    }
  }

  const syncItems = await db.getSyncDataByPrefix(userId, 'lessonKB:');
  let lessonsCompleted = 0;
  const lessonDurations = []; // { lessonId, lessonName, exchanges, minutes, completedAt }

  for (const item of syncItems) {
    const lessonId = item.dataKey.slice('lessonKB:'.length);
    if (!publicIds.has(lessonId)) continue; // only published lessons count
    const kb = item.data;
    if (!kb || kb.status !== 'completed') continue;
    lessonsCompleted++;
    const exchanges = kb.activitiesCompleted || 0;
    const minutes = +(exchanges * MINS_PER_EXCHANGE).toFixed(1);
    const completedAtMs = typeof kb.completedAt === 'number' ? kb.completedAt
      : typeof kb.completedAt === 'string' ? Date.parse(kb.completedAt)
      : null;
    lessonDurations.push({
      lessonId,
      lessonName: lessonNames.get(lessonId) || lessonId,
      exchanges, minutes,
      completedAt: completedAtMs ? new Date(completedAtMs).toISOString() : null,
    });
  }

  // Percentiles over all completed lessons (career stats, not window-scoped)
  const sorted = lessonDurations.map((l) => l.minutes).sort((a, b) => a - b);
  const pct = (p) => {
    if (sorted.length === 0) return null;
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return sorted[idx];
  };

  lessonDurations.sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));

  return c.json({
    userId,
    windowDays: days,
    lessonsCompleted,
    lessonsAvailable: publicIds.size,
    lastActiveAt: user.lastActiveAt || null,
    completionMinutesP50: pct(50),
    completionMinutesP90: pct(90),
    lessonDurations,
  });
});

// GET /v1/admin/logs — recent server errors/warnings for the pilot agent.
// Merges in-process ring buffer with CloudWatch (default on). Failures from
// CloudWatch populate `cloudwatch.error` rather than silently returning empty.
admin.get('/v1/admin/logs', async (c) => {
  const url = new URL(c.req.url);
  const rawSince = url.searchParams.get('since');
  const levelParam = url.searchParams.get('level');
  const limitParam = parseInt(url.searchParams.get('limit') || '200', 10);
  const cloudwatchParam = url.searchParams.get('cloudwatch');
  const view = url.searchParams.get('view') || 'both';

  const level = levelParam === 'error' || levelParam === 'warn' ? levelParam : undefined;
  const limit = Math.min(Math.max(Number.isFinite(limitParam) ? limitParam : 200, 1), 1000);
  const includeCloudWatch = cloudwatchParam !== '0';

  let since;
  if (rawSince) {
    const t = new Date(rawSince).getTime();
    if (!Number.isFinite(t)) return c.json({ error: 'Invalid since parameter' }, 400);
    since = new Date(t).toISOString();
  } else {
    since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  }

  const bufferEntries = logger.recent({ since, level, limit: logger._bufferSize() }).map((e) => ({ ...e, source: 'buffer' }));

  let cloudwatch = { logGroups: [], error: null };
  let cwEntries = [];
  if (includeCloudWatch) {
    const cw = await fetchCloudWatchLogs({ since });
    cloudwatch = { logGroups: cw.logGroups, error: cw.error };
    cwEntries = (cw.entries || []).filter((e) => !level || e.level === level);
  }

  // Merge, dedupe by logId (logger emits logId to stdout so events appearing
  // in both the buffer and CloudWatch share an ID). Track per-logId sources
  // so groups can report "buffer", "cloudwatch", or both accurately.
  const byLogId = new Map();
  const sourcesByLogId = new Map();
  function recordSource(logId, source) {
    let set = sourcesByLogId.get(logId);
    if (!set) { set = new Set(); sourcesByLogId.set(logId, set); }
    set.add(source);
  }
  for (const e of bufferEntries) {
    byLogId.set(e.logId, e); // buffer wins on meta
    recordSource(e.logId, 'buffer');
  }
  for (const e of cwEntries) {
    if (!byLogId.has(e.logId)) byLogId.set(e.logId, e);
    recordSource(e.logId, 'cloudwatch');
  }
  const entries = [...byLogId.values()]
    .map((e) => ({ ...e, source: [...sourcesByLogId.get(e.logId)].join('+') }))
    .sort((a, b) => b.ts.localeCompare(a.ts));

  const groups = new Map();
  for (const e of entries) {
    const srcSet = sourcesByLogId.get(e.logId);
    const g = groups.get(e.code);
    if (!g) {
      groups.set(e.code, {
        code: e.code,
        level: e.level,
        count: 1,
        firstSeen: e.ts,
        lastSeen: e.ts,
        sources: [...srcSet],
        sample: e,
      });
    } else {
      g.count++;
      if (e.ts < g.firstSeen) g.firstSeen = e.ts;
      if (e.ts > g.lastSeen) { g.lastSeen = e.ts; g.sample = e; }
      for (const s of srcSet) if (!g.sources.includes(s)) g.sources.push(s);
    }
  }
  const groupsList = [...groups.values()].sort((a, b) => b.count - a.count);

  const counts = { error: 0, warn: 0 };
  for (const e of entries) {
    if (e.level === 'error' || e.level === 'warn') counts[e.level]++;
  }

  const windowMs = Date.now() - new Date(since).getTime();
  const response = {
    windowHours: +(windowMs / 3600000).toFixed(2),
    since,
    counts,
    buffer: { size: logger._bufferSize(), used: bufferEntries.length },
    cloudwatch,
  };
  if (view !== 'entries') response.groups = groupsList;
  if (view !== 'groups') response.entries = entries.slice(0, limit);

  return c.json(response);
});

export default admin;
