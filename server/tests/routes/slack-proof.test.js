/**
 * "Submit to plato" (#695): a learner sends their own Slack post to a lesson.
 * Slack is mocked; the store is in memory.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createProof, cleanText, CALLBACK_ID, PENDING_KEY } from '../../../plugins/slack/server/proof.js';

const SECRET = 's3cret';
const START = Date.parse('2026-12-20T10:00:00Z');
const NOW = Date.parse('2026-12-20T12:00:00Z');
const ts = (ms) => `${ms / 1000}.000100`;

const conflict = () => Object.assign(new Error('conflict'), { name: 'ConditionalCheckFailedException' });

function setup({ users, config, settings } = {}) {
  const store = new Map();
  const key = (u, k) => `${u}|${k}`;
  let now = NOW;
  const modals = [];
  const logs = [];
  const db = {
    getSyncData: async (u, k) => store.get(key(u, k)) || null,
    putSyncData: async (u, k, data, version) => {
      if (version && store.has(key(u, k)) && store.get(key(u, k)).version !== version) throw conflict();
      store.set(key(u, k), { data: structuredClone(data), version: (version || 0) + 1 });
    },
    createSyncData: async (u, k, data) => {
      if (store.has(key(u, k))) throw conflict();
      store.set(key(u, k), { data: structuredClone(data), version: 1 });
    },
    deleteSyncData: async (u, k) => { store.delete(key(u, k)); },
    listAllUsers: async () => users || [
      { userId: 'u1', email: 'sam@example.com', slackUserId: 'U1' },
      { userId: 'u2', email: 'lee@example.com', slackUserId: 'U2' },
    ],
  };
  const seed = (u, k, data) => store.set(key(u, k), { data, version: 1 });
  seed('_system', 'plugins:slack-proof', { enabled: true, teamId: 'T1', lessonChannels: { L1: 'C1', L2: 'C1' }, retentionHours: 72, ...config });
  seed('_system', 'lesson:L1', { name: 'Join <the> community' });
  seed('_system', 'lesson:L2', { name: 'Say hello' });
  seed('u1', 'lessonKB:L1', { status: 'active', startedAt: START });
  const proof = createProof({
    db,
    getSettings: async () => ({ botToken: 'xoxb', signingSecret: SECRET, ...settings }),
    openModal: async (_token, triggerId, text) => { modals.push(text); },
    now: () => now,
    appUrl: 'https://plato.test',
    log: { warn: (code) => logs.push(code) },
  });
  const sign = (body, at = now, secret = SECRET) => {
    const timestamp = String(Math.floor(at / 1000));
    return { timestamp, signature: `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${body}`).digest('hex')}` };
  };
  const payload = (over = {}, message = {}) => ({
    type: 'message_action', callback_id: CALLBACK_ID, trigger_id: 't1', team: { id: 'T1' }, user: { id: 'U1' }, channel: { id: 'C1' },
    message: { type: 'message', user: 'U1', ts: ts(START + 60_000), text: 'Hi <@U999>, I joined <https://x.example|the site>!', ...message },
    ...over,
  });
  const send = async (p = payload(), headers) => {
    const body = `payload=${encodeURIComponent(JSON.stringify(p))}`;
    return proof.interaction(body, headers || sign(body));
  };
  const pending = (u = 'u1') => store.get(key(u, PENDING_KEY))?.data?.items || [];
  return { db, proof, store, seed, send, sign, payload, pending, modals, logs, clock: (t) => { now = t; } };
}

describe('Submit to plato: who and what is accepted', () => {
  it('keeps the learner’s own post for the matching lesson they have started, without other people’s names', async () => {
    const t = setup();
    assert.equal((await t.send()).status, 200);
    const [item] = t.pending();
    assert.deepEqual(item.lessonIds, ['L1']);
    assert.equal(item.text, 'Hi @someone, I joined the site (https://x.example)!');
    assert.equal(item.thread, 'top');
    assert.equal(item.expiresAt, NOW + 72 * 3600_000);
    assert.match(t.modals[0], /s\*\*\*@example\.com/);
    assert.match(t.modals[0], /https:\/\/plato\.test\/lessons\/L1\|Join &lt;the&gt; community/);
    assert.ok(!JSON.stringify(item).includes('U999'));
  });

  it('refuses a bad, stale or missing signature and stores nothing', async () => {
    const t = setup();
    const body = `payload=${encodeURIComponent(JSON.stringify(t.payload()))}`;
    for (const headers of [t.sign(body, NOW, 'wrong'), t.sign(body, NOW - 301_000), t.sign(body, NOW + 301_000), {}, t.sign(`${body} `)]) {
      assert.equal((await t.proof.interaction(body, headers)).status, 401);
    }
    assert.deepEqual(t.pending(), []);
  });

  it('does nothing without a signing secret', async () => {
    const t = setup({ settings: { signingSecret: undefined } });
    assert.equal((await t.send()).status, 404);
  });

  it('refuses another workspace', async () => {
    const t = setup();
    assert.equal((await t.send(t.payload({ team: { id: 'T2' } }))).status, 403);
    assert.deepEqual(t.pending(), []);
  });

  for (const [name, over, message, said] of [
    ['someone else’s post', {}, { user: 'U2' }, /your own/],
    ['an app’s post', {}, { bot_id: 'B1' }, /your own/],
    ['a channel no lesson uses', { channel: { id: 'C9' } }, {}, /channel/],
    ['a post with no text', {}, { text: '' }, /no text/i],
    ['a post older than the lesson', {}, { ts: ts(START - 1000) }, /before you started/],
    ['a post with no time', {}, { ts: undefined }, /couldn.t read/i],
    ['a member nobody is linked to', { user: { id: 'U7' } }, { user: 'U7' }, /admin to link/],
  ]) {
    it(`refuses ${name}`, async () => {
      const t = setup();
      assert.equal((await t.send(t.payload(over, message))).status, 200);
      assert.match(t.modals[0], said);
      assert.deepEqual(t.pending(), []);
    });
  }

  it('refuses when two accounts hold the same Slack ID, and logs it', async () => {
    const t = setup({ users: [{ userId: 'u1', email: 'a@x.co', slackUserId: 'U1' }, { userId: 'u3', email: 'b@x.co', slackUserId: 'U1' }] });
    await t.send();
    assert.deepEqual(t.logs, ['slack_proof_conflicting_link']);
    assert.deepEqual(t.pending(), []);
    assert.ok(!t.modals[0].includes('@x.co'));
  });

  it('never matches by email', async () => {
    const t = setup({ users: [{ userId: 'u1', email: 'sam@example.com' }] });
    await t.send(t.payload({ user: { id: 'U1', email: 'sam@example.com' } }));
    assert.deepEqual(t.pending(), []);
  });

  it('uses the server’s own start time over the browser’s', async () => {
    const t = setup();
    t.seed('u1', 'lessonStart:L1', { at: START + 120_000 });
    await t.send();
    assert.match(t.modals[0], /before you started/);
  });

  it('says when it’s turned off or incomplete', async () => {
    for (const config of [{ enabled: false }, { retentionHours: null }, { lessonChannels: {} }]) {
      const t = setup({ config });
      await t.send();
      assert.match(t.modals[0], /turned off/);
      assert.deepEqual(t.pending(), []);
    }
  });

  it('keeps one copy, and refuses a post already sent in the lesson', async () => {
    const t = setup();
    await t.send();
    await t.send();
    assert.equal(t.pending().length, 1);
    const sent = setup();
    sent.seed('u1', 'messages:L1', [{ role: 'user', metadata: { evidence: { ref: `slack:C1:${ts(START + 60_000)}` } } }]);
    await sent.send();
    assert.match(sent.modals[0], /already sent/);
    assert.deepEqual(sent.pending(), []);
  });

  it('records what kind of thread it was in, without guessing', async () => {
    for (const [message, state] of [
      [{ thread_ts: ts(START), parent_user_id: 'U2' }, 'reply-other'],
      [{ thread_ts: ts(START), parent_user_id: 'U1' }, 'reply-self'],
      [{ thread_ts: ts(START) }, 'reply-unknown'],
      [{ thread_ts: ts(START + 60_000) }, 'top'],
    ]) {
      const t = setup();
      await t.send(t.payload({}, message));
      assert.equal(t.pending()[0].thread, state);
    }
  });

  it('still acknowledges when Slack won’t open the window', async () => {
    const t = setup();
    const proof = createProof({ ...t.proof.deps, openModal: async () => { throw new Error('expired_trigger_id'); } });
    const body = `payload=${encodeURIComponent(JSON.stringify(t.payload()))}`;
    assert.equal((await proof.interaction(body, t.sign(body))).status, 200);
    assert.equal((await t.proof.interaction('nonsense', t.sign('nonsense'))).status, 400);
  });
});

describe('Submit to plato: the learner’s waiting posts', () => {
  it('shows a post only to its learner, in its lesson, as words plato can send', async () => {
    const t = setup();
    await t.send();
    const [{ id, evidence }] = (await t.proof.pending('u1', 'L1')).items;
    assert.equal(evidence.source, 'Slack post');
    assert.equal(evidence.postedAt, new Date(START + 60_000).toISOString());
    assert.equal(evidence.note, 'not a reply');
    assert.ok(!JSON.stringify(evidence).includes('U1'));
    assert.deepEqual((await t.proof.pending('u1', 'L2')).items, []);
    assert.deepEqual((await t.proof.pending('u2', 'L1')).items, []);
    await t.proof.remove('u2', id);
    assert.equal(t.pending().length, 1);
    await t.proof.remove('u1', id);
    assert.deepEqual(t.pending('u1'), []);
  });

  it('shows nothing once the lesson is completed or restarted, or the channel is unmapped', async () => {
    for (const change of [
      (t) => t.seed('u1', 'lessonKB:L1', { status: 'completed', startedAt: START }),
      (t) => t.seed('u1', 'lessonStart:L1', { at: NOW }),
      (t) => t.seed('_system', 'plugins:slack-proof', { enabled: true, teamId: 'T1', lessonChannels: { L2: 'C1' }, retentionHours: 72 }),
    ]) {
      const t = setup();
      await t.send();
      change(t);
      assert.deepEqual((await t.proof.pending('u1', 'L1')).items, []);
    }
  });

  it('deletes an expired post on read, and others’ expired posts in a sweep', async () => {
    const t = setup();
    await t.send();
    t.clock(NOW + 73 * 3600_000);
    await t.proof.pending('u2', 'L1');
    assert.deepEqual(t.pending('u1'), []);
  });

  it('a shorter retention period applies to posts already waiting', async () => {
    const t = setup();
    await t.send();
    t.seed('_system', 'plugins:slack-proof', { enabled: true, teamId: 'T1', lessonChannels: { L1: 'C1' }, retentionHours: 1 });
    t.clock(NOW + 2 * 3600_000);
    assert.deepEqual((await t.proof.pending('u1', 'L1')).items, []);
  });

  it('uninstalling deletes every waiting post and the setup', async () => {
    const t = setup();
    await t.send();
    await t.proof.uninstall();
    assert.equal(t.store.has(`u1|${PENDING_KEY}`), false);
    assert.equal(t.store.has('_system|plugins:slack-proof'), false);
  });
});

describe('Submit to plato: setup', () => {
  it('can’t be turned on until everything is set', async () => {
    const t = setup({ settings: { signingSecret: undefined } });
    await assert.rejects(t.proof.saveConfig({ enabled: true, teamId: 'T1', lessonChannels: { L1: 'C1' }, retentionHours: 72 }), /signing secret/);
    const ok = setup();
    for (const bad of [{ retentionHours: 0 }, { retentionHours: 169 }, { retentionHours: 1.5 }, { lessonChannels: { L1: 'not a channel' } }, { teamId: 'x y' }]) {
      await assert.rejects(ok.proof.saveConfig({ enabled: false, teamId: 'T1', lessonChannels: {}, retentionHours: 72, ...bad }), bad.constructor);
    }
    await ok.proof.saveConfig({ enabled: true, teamId: 'T1', lessonChannels: { L1: 'C1' }, retentionHours: 24 });
    assert.equal((await ok.proof.getConfig()).config.retentionHours, 24);
    assert.deepEqual((await ok.proof.getConfig()).missing, []);
  });
});

describe('Submit to plato: real store behaviour', () => {
  it('two posts submitted at once both wait', async () => {
    const t = setup();
    await Promise.all([t.send(), t.send(t.payload({}, { ts: ts(START + 90_000) }))]);
    assert.equal(t.pending().length, 2);
  });

  it('a post already in the chat stops waiting', async () => {
    const t = setup();
    await t.send();
    t.seed('u1', 'messages:L1', [{ role: 'user', metadata: { evidence: { ref: `slack:C1:${ts(START + 60_000)}` } } }]);
    assert.deepEqual((await t.proof.pending('u1', 'L1')).items, []);
    assert.deepEqual(t.pending(), []);
  });

  it('turning the plugin off deletes waiting posts and keeps the setup', async () => {
    const t = setup();
    await t.send();
    await t.proof.purge();
    assert.equal(t.store.has(`u1|${PENDING_KEY}`), false);
    assert.equal(t.store.has('_system|plugins:slack-proof'), true);
  });

  it('removing one post keeps another submitted at the same moment', async () => {
    const t = setup();
    await t.send();
    const [first] = t.pending();
    const read = t.db.getSyncData;
    let raced = false;
    t.db.getSyncData = async (u, k) => {
      const item = await read(u, k);
      if (k === PENDING_KEY && !raced) { raced = true; await t.send(t.payload({}, { ts: ts(START + 90_000) })); }
      return item;
    };
    await t.proof.remove('u1', first.id);
    assert.deepEqual(t.pending().map((i) => i.ref), [`slack:C1:${ts(START + 90_000)}`]);
  });

  it('keeps the post where a learner’s reset and export reach it', () => {
    assert.ok(!PENDING_KEY.startsWith('userMeta:'));
  });
});

describe('cleanText', () => {
  it('removes who was mentioned and keeps links and channel names readable', () => {
    assert.equal(cleanText('<!channel> see <#C2|general> &amp; <mailto:a@b.co|a@b.co> <@U1|sam>'), '@someone see #general & a@b.co @someone');
    assert.equal(cleanText('x'.repeat(3000)).length, 2000);
  });
});

describe('Submit to plato: route access', () => {
  const load = async () => {
    const { Hono } = await import('hono');
    const plugin = (await import('../../../plugins/slack/server/index.js')).default;
    const db = (await import('../../src/lib/db.js')).default;
    const { signAccessToken } = await import('../../src/lib/jwt.js');
    db.getUserById = async (id) => ({ userId: id, role: id === 'usr_admin' ? 'admin' : 'user' });
    db.getSyncData = async () => null;
    db.listAllUsers = async () => [];
    const app = new Hono().route('/', plugin.routes);
    const as = async (id, role) => ({ Authorization: `Bearer ${await signAccessToken(id, role)}` });
    return { app, admin: await as('usr_admin', 'admin'), learner: await as('usr_user', 'user') };
  };
  const ADMIN = [['POST', '/admin/test'], ['GET', '/admin/users'], ['GET', '/admin/channels'], ['GET', '/admin/channels/C1/members'],
    ['POST', '/admin/invites'], ['GET', '/admin/auto-invite'], ['POST', '/admin/auto-invite/retry'], ['POST', '/admin/link'],
    ['GET', '/admin/proof'], ['PUT', '/admin/proof'], ['GET', '/admin/proof/workspace']];

  it('every admin route needs an admin', async () => {
    const { app, learner } = await load();
    for (const [method, path] of ADMIN) {
      assert.equal((await app.request(path, { method })).status, 401, `${method} ${path}`);
      assert.equal((await app.request(path, { method, headers: learner })).status, 403, `${method} ${path}`);
    }
  });

  it('a learner’s own routes need a sign-in; Slack’s needs only its signature', async () => {
    const { app, learner } = await load();
    for (const [method, path] of [['GET', '/proof?lessonId=L1'], ['DELETE', '/proof/C1-1']]) {
      assert.equal((await app.request(path, { method })).status, 401, path);
      assert.equal((await app.request(path, { method, headers: learner })).status, 200, path);
    }
    // No signing secret stored: not found, rather than a sign-in prompt.
    assert.equal((await app.request('/interactions', { method: 'POST', body: 'payload=%7B%7D' })).status, 404);
  });
});
