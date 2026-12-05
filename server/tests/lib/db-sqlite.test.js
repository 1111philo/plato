import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { unlinkSync, existsSync } from 'node:fs';

// Configure for SQLite before importing
const TEST_DB_PATH = './data/test-db-sqlite.db';
process.env.DB_BACKEND = 'sqlite';
process.env.SQLITE_PATH = TEST_DB_PATH;

const { default: db } = await import('../../src/lib/db-sqlite.js');

// Clean up test DB after all tests
after(() => {
  if (existsSync(TEST_DB_PATH)) unlinkSync(TEST_DB_PATH);
  // WAL files
  if (existsSync(TEST_DB_PATH + '-wal')) unlinkSync(TEST_DB_PATH + '-wal');
  if (existsSync(TEST_DB_PATH + '-shm')) unlinkSync(TEST_DB_PATH + '-shm');
});

describe('db-sqlite', () => {
  describe('users', () => {
    const userId = `usr_test_${Date.now()}`;

    it('creates and retrieves a user', async () => {
      await db.createUser({
        userId,
        email: 'Test@Example.com',
        username: 'testuser',
        passwordHash: '$2a$12$fake',
        name: 'Test User',
        role: 'user',
      });

      const user = await db.getUserById(userId);
      assert.equal(user.userId, userId);
      assert.equal(user.email, 'test@example.com'); // lowercase
      assert.equal(user.username, 'testuser');
      assert.equal(user.name, 'Test User');
      assert.equal(user.role, 'user');
    });

    it('round-trips customFields as an object', async () => {
      const id = `usr_cf_${Date.now()}`;
      await db.createUser({
        userId: id, email: `cf-${Date.now()}@example.com`, passwordHash: 'x', name: 'CF', role: 'user',
        customFields: { fld_org: 'UIC' },
      });
      assert.deepEqual((await db.getUserById(id)).customFields, { fld_org: 'UIC' });
      await db.updateUser(id, { customFields: { fld_org: 'UIC', fld_bio: 'Hi' } });
      assert.deepEqual((await db.getUserById(id)).customFields, { fld_org: 'UIC', fld_bio: 'Hi' });
      const listed = (await db.listAllUsers()).find((u) => u.userId === id);
      assert.deepEqual(listed.customFields, { fld_org: 'UIC', fld_bio: 'Hi' });
    });

    it('removeUserCustomField removes only that key', async () => {
      const id = `usr_cfr_${Date.now()}`;
      await db.createUser({
        userId: id, email: `cfr-${Date.now()}@example.com`, passwordHash: 'x', name: 'CF', role: 'user',
        customFields: { fld_a: '1', fld_b: '2' },
      });
      await db.removeUserCustomField(id, 'fld_a');
      assert.deepEqual((await db.getUserById(id)).customFields, { fld_b: '2' });
      // No-op for a user without customFields.
      const bare = `usr_cfn_${Date.now()}`;
      await db.createUser({ userId: bare, email: `cfn-${Date.now()}@example.com`, passwordHash: 'x', name: 'N', role: 'user' });
      await db.removeUserCustomField(bare, 'fld_a');
      assert.equal((await db.getUserById(bare)).customFields, null);
    });

    it('retrieves user by email (case-insensitive)', async () => {
      const user = await db.getUserByEmail('TEST@example.COM');
      assert.equal(user.userId, userId);
    });

    it('retrieves user by username (case-insensitive)', async () => {
      const user = await db.getUserByUsername('TESTUSER');
      assert.equal(user.userId, userId);
    });

    it('rejects duplicate userId', async () => {
      await assert.rejects(() => db.createUser({
        userId,
        email: 'other@example.com',
        passwordHash: '$2a$12$fake',
        name: 'Dup',
        role: 'user',
      }), { name: 'ConditionalCheckFailedException' });
    });

    it('updates user fields', async () => {
      await db.updateUser(userId, { name: 'Updated Name', userGroup: 'Test Org' });
      const user = await db.getUserById(userId);
      assert.equal(user.name, 'Updated Name');
      assert.equal(user.userGroup, 'Test Org');
    });

    it('counts users', async () => {
      const count = await db.countUsers();
      assert.ok(count >= 1);
    });

    it('lists users', async () => {
      const list = await db.listAllUsers();
      assert.ok(list.some(u => u.userId === userId));
    });

    it('stores first/last name; setUserNameSplitIf is conditional and leaves updatedAt (#402)', async () => {
      const id = `${userId}_n`;
      await db.createUser({ userId: id, email: 'names@example.com', passwordHash: 'x', name: 'Mary Ann Evans', role: 'learner' });
      const before = await db.getUserById(id);
      assert.equal(before.firstName, null);
      assert.equal(await db.setUserNameSplitIf(id, 'Someone Else', { firstName: 'S', lastName: 'E', nameSource: 'auto' }), false, 'name changed: no write');
      assert.equal(await db.setUserNameSplitIf(id, 'Mary Ann Evans', { firstName: 'Mary', lastName: 'Ann Evans', nameSource: 'auto' }), true);
      assert.equal(await db.setUserNameSplitIf(id, 'Mary Ann Evans', { firstName: 'X', lastName: 'Y', nameSource: 'auto' }), false, 'already split: no write');
      const after = await db.getUserById(id);
      assert.deepEqual([after.firstName, after.lastName, after.nameSource, after.name], ['Mary', 'Ann Evans', 'auto', 'Mary Ann Evans']);
      assert.equal(after.updatedAt, before.updatedAt);

      const id2 = `${userId}_n2`;
      await db.createUser({ userId: id2, email: 'names2@example.com', passwordHash: 'x', name: 'Ada King', firstName: 'Ada', lastName: 'King', nameSource: 'user', role: 'learner' });
      const u2 = await db.getUserById(id2);
      assert.deepEqual([u2.firstName, u2.lastName, u2.nameSource], ['Ada', 'King', 'user']);
      await db.deleteUser(id); await db.deleteUser(id2);
    });

    it('deletes a user', async () => {
      await db.deleteUser(userId);
      const user = await db.getUserById(userId);
      assert.equal(user, null);
    });
  });

  describe('invites', () => {
    const token = `inv_test_${Date.now()}`;

    it('creates and retrieves an invite', async () => {
      await db.createInvite({
        inviteToken: token,
        email: 'invite@test.com',
        invitedBy: 'usr_admin',
      });

      const invite = await db.getInvite(token);
      assert.equal(invite.inviteToken, token);
      assert.equal(invite.status, 'pending');
    });

    it('finds invite by email', async () => {
      const invite = await db.getInviteByEmail('invite@test.com');
      assert.equal(invite.inviteToken, token);
    });

    it('marks invite as used', async () => {
      await db.markInviteUsed(token);
      const invite = await db.getInvite(token);
      assert.equal(invite.status, 'used');
    });

    it('lists all invites', async () => {
      const list = await db.listInvites();
      assert.ok(list.some(i => i.inviteToken === token));
    });

    it('deletes an invite', async () => {
      await db.deleteInvite(token);
      assert.equal(await db.getInvite(token), null);
    });
  });

  describe('wait list (#363)', () => {
    const token = `inv_wl_${Date.now()}`;
    const profile = { name: 'Wait Person', userGroup: 'Cohort A', customFields: { fld_1: 'x' } };

    it('stores an entry with its profile and no ttl', async () => {
      await db.createWaitlistEntry({ inviteToken: token, email: 'Wait@Test.com', profile });
      const entry = await db.getInvite(token);
      assert.equal(entry.status, 'waitlist');
      assert.equal(entry.email, 'wait@test.com');
      assert.equal(entry.ttl, null);
      assert.deepEqual(entry.profile, profile);
    });

    it('finds an entry by email, but not as a pending invite', async () => {
      assert.equal((await db.getWaitlistEntryByEmail('wait@test.com')).inviteToken, token);
      assert.equal(await db.getInviteByEmail('wait@test.com'), null);
    });

    it('createWaitlistEntry is create-only', async () => {
      const t = `inv_wlc_${Date.now()}`;
      await db.createWaitlistEntry({ inviteToken: t, email: 'dup@test.com', profile });
      await assert.rejects(db.createWaitlistEntry({ inviteToken: t, email: 'dup@test.com', profile: { ...profile, name: 'Other' } }), { name: 'ConditionalCheckFailedException' });
      assert.deepEqual((await db.getInvite(t)).profile, profile);
    });

    it('edits an entry in place, only while it is still an entry', async () => {
      const t = `inv_wle_${Date.now()}`;
      await db.createWaitlistEntry({ inviteToken: t, email: 'edit-me@test.com', profile });
      const next = { ...profile, name: 'Edited' };
      await db.updateWaitlistEntry(t, { email: 'Edited@Test.com', profile: next });
      const got = await db.getInvite(t);
      assert.equal(got.email, 'edited@test.com');
      assert.deepEqual(got.profile, next);
      await assert.rejects(db.updateWaitlistEntry('inv_missing', { email: 'x@test.com', profile }), { name: 'ConditionalCheckFailedException' });
    });

    it('replaces an entry\'s profile', async () => {
      const next = { ...profile, customFields: {} };
      await db.setInviteProfile(token, next);
      assert.deepEqual((await db.getInvite(token)).profile, next);
      await db.setInviteProfile(token, profile);
    });

    it('keeps a profile on a pending invite', async () => {
      const inv = `inv_wlp_${Date.now()}`;
      await db.createInvite({ inviteToken: inv, email: 'p@test.com', invitedBy: 'usr_admin', profile });
      assert.deepEqual((await db.getInvite(inv)).profile, profile);
      assert.deepEqual((await db.listInvites()).find(i => i.inviteToken === inv).profile, profile);
      // By email too: resend and account invites read it this way.
      assert.deepEqual((await db.getInviteByEmail('p@test.com')).profile, profile);
      await db.deleteInvite(inv);
    });

    it('stores the account an invite is for (forUserId)', async () => {
      const inv = `inv_acct_${Date.now()}`;
      await db.createInvite({ inviteToken: inv, email: 'acct@test.com', invitedBy: 'usr_admin', profile, forUserId: 'usr_acct' });
      assert.equal((await db.getInvite(inv)).forUserId, 'usr_acct');
      assert.equal((await db.getInviteByEmail('acct@test.com')).forUserId, 'usr_acct');
      await db.deleteInvite(inv);
    });
  });

  describe('refresh tokens', () => {
    const hash = 'testhash_' + Date.now();

    it('stores and retrieves a refresh token', async () => {
      await db.storeRefreshToken(hash, 'usr_test');
      const token = await db.getRefreshToken(hash);
      assert.equal(token.userId, 'usr_test');
      assert.equal(token.type, 'refresh');
    });

    it('deletes a refresh token', async () => {
      await db.deleteRefreshToken(hash);
      assert.equal(await db.getRefreshToken(hash), null);
    });
    it('refuses a reset token as a refresh token (#451 scale review S1)', async () => {
      const resetHash = 'asreset_' + Date.now();
      await db.storeResetToken(resetHash, 'usr_test');
      assert.equal(await db.getRefreshToken(resetHash), null);
      await db.deleteResetToken(resetHash);
    });

    it('stores the session version, marks rotation once, and refuses expired items', async () => {
      const h = 'rot_' + Date.now();
      await db.storeRefreshToken(h, 'usr_test', { tokenVersion: 3 });
      assert.equal((await db.getRefreshToken(h)).tokenVersion, 3);
      await db.markRefreshTokenRotated(h, 30);
      const first = (await db.getRefreshToken(h)).rotatedAt;
      assert.ok(first);
      await db.markRefreshTokenRotated(h, 30);
      assert.equal((await db.getRefreshToken(h)).rotatedAt, first, 'the first rotation time is kept');
      await db.markRefreshTokenRotated(h, -1); // grace already over
      assert.equal(await db.getRefreshToken(h), null);
      await db.deleteRefreshToken(h);
    });
  });

  describe('reset tokens', () => {
    const hash = 'resethash_' + Date.now();

    it('stores and retrieves a reset token', async () => {
      await db.storeResetToken(hash, 'usr_test');
      const token = await db.getResetToken(hash);
      assert.equal(token.userId, 'usr_test');
      assert.equal(token.type, 'reset');
    });

    it('returns null for non-reset tokens via getResetToken', async () => {
      const refreshHash = 'refresh_' + Date.now();
      await db.storeRefreshToken(refreshHash, 'usr_test');
      assert.equal(await db.getResetToken(refreshHash), null);
      await db.deleteRefreshToken(refreshHash);
    });

    it('deletes a reset token', async () => {
      await db.deleteResetToken(hash);
      assert.equal(await db.getResetToken(hash), null);
    });
  });

  describe('sync data', () => {
    const userId = 'usr_sync_test';

    it('a conditional update requires the exact existing revision, including after deletion', async () => {
      const key = 'conditional';
      await db.createSyncData(userId, key, { value: 1 });
      const update = (version) => db.putSyncData(userId, key, { value: 2 }, version, { mustExist: true });
      assert.equal((await update(1)).version, 2);
      await assert.rejects(update(1), { name: 'ConditionalCheckFailedException' });
      await db.deleteSyncData(userId, key);
      await assert.rejects(update(2), { name: 'ConditionalCheckFailedException' });
      assert.equal(await db.getSyncData(userId, key), null);
    });

    it('getSyncDataExcept skips one key prefix (GET /v1/sync leaves screenshots out)', async () => {
      const u = 'usr_except_test';
      await db.putSyncData(u, 'profile', { a: 1 }, 0);
      await db.putSyncData(u, 'screenshot:k1', 'data:image/png;base64,AAA', 0);
      await db.putSyncData(u, 'userMeta:x', { b: 2 }, 0);
      const keys = (await db.getSyncDataExcept(u, 'screenshot:')).map((i) => i.dataKey).sort();
      assert.deepEqual(keys, ['profile', 'userMeta:x']);
    });

    it('getSyncDataExcept skips several prefixes (screenshots and Trace records)', async () => {
      const u = 'usr_except_many';
      for (const key of ['profile', 'screenshot:k1', 'trace:wp-1:t:1', 'trace:wp-1:p:ab', 'tracer', 'zebra']) await db.putSyncData(u, key, { a: 1 }, 0);
      const keys = (await db.getSyncDataExcept(u, ['screenshot:', 'trace:'])).map((i) => i.dataKey).sort();
      assert.deepEqual(keys, ['profile', 'tracer', 'zebra']);
      const listed = (await db.getSyncDataByPrefix(u, 'trace:wp-1:')).map((i) => i.dataKey).sort();
      assert.deepEqual(listed, ['trace:wp-1:p:ab', 'trace:wp-1:t:1']);
    });

    it('puts and gets sync data', async () => {
      const result = await db.putSyncData(userId, 'profile', { name: 'Blake' }, 0);
      assert.equal(result.version, 1);

      const item = await db.getSyncData(userId, 'profile');
      assert.deepEqual(item.data, { name: 'Blake' });
      assert.equal(item.version, 1);
    });

    it('createSyncData creates once, then refuses to overwrite', async () => {
      const created = await db.createSyncData(userId, 'create-only', { n: 1 });
      assert.equal(created.version, 1);
      await assert.rejects(db.createSyncData(userId, 'create-only', { n: 2 }), { name: 'ConditionalCheckFailedException' });
      assert.deepEqual((await db.getSyncData(userId, 'create-only')).data, { n: 1 });
    });

    it('increments version on update', async () => {
      const result = await db.putSyncData(userId, 'profile', { name: 'Blake Updated' }, 1);
      assert.equal(result.version, 2);
    });

    it('rejects version conflict', async () => {
      await assert.rejects(
        () => db.putSyncData(userId, 'profile', { name: 'Conflict' }, 999),
        { name: 'ConditionalCheckFailedException' }
      );
    });

    it('gets all sync data for a user', async () => {
      await db.putSyncData(userId, 'preferences', { name: 'Test' }, 0);
      const all = await db.getAllSyncData(userId);
      assert.ok(all.length >= 2);
      assert.ok(all.some(i => i.dataKey === 'profile'));
      assert.ok(all.some(i => i.dataKey === 'preferences'));
    });

    it('gets only records matching a dataKey prefix', async () => {
      await db.putSyncData(userId, 'lessonKB:l1', { status: 'completed' }, 0);
      await db.putSyncData(userId, 'lessonKB:l2', { status: 'active' }, 0);
      await db.putSyncData(userId, 'screenshot:s1', { blob: 'big' }, 0);
      const kb = await db.getSyncDataByPrefix(userId, 'lessonKB:');
      assert.equal(kb.length, 2);
      assert.ok(kb.every(i => i.dataKey.startsWith('lessonKB:')));
      assert.ok(!kb.some(i => i.dataKey.startsWith('screenshot:')));
      assert.deepEqual(kb.find(i => i.dataKey === 'lessonKB:l1').data, { status: 'completed' });
    });

    it('deletes sync data', async () => {
      await db.deleteSyncData(userId, 'preferences');
      assert.equal(await db.getSyncData(userId, 'preferences'), null);
    });
  });

  describe('audit log', () => {
    it('creates an audit log entry', async () => {
      await db.createAuditLog({
        action: 'user_deleted',
        userId: 'usr_deleted',
        email: 'deleted@test.com',
        performedBy: 'usr_admin',
        details: { reason: 'test' },
      });
      // No retrieval API exists — just verify it doesn't throw
    });
  });
});
