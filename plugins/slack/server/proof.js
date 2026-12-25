/**
 * "Submit to plato" (#695), experimental and off until an admin sets it up: a
 * Slack message shortcut that saves the learner's own post for the lesson its
 * channel is mapped to. The learner then chooses, in the lesson, whether to
 * send it to the coach.
 *
 * What's kept: the post's text (other people's names removed), its channel,
 * time and thread kind, in the learner's own `userMeta:slack-proof`, for the
 * admin's retention period at most. Not kept: the raw payload, response URL,
 * files, or anyone's Slack ID.
 *
 * Trust: the request is Slack's (signature), the person is the post's author
 * and is linked to one plato account (`user.slackUserId`, never email), and
 * the post is newer than the lesson. The learner's browser writes its own chat,
 * so this shows where a post came from; it doesn't decide completion.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const CALLBACK_ID = 'submit_to_plato';
// Not `userMeta:` (admin-owned): the learner's own, so their reset and export include it.
export const PENDING_KEY = 'pending:slack-proof';
const CONFIG_KEY = 'plugins:slack-proof';
const INDEX_KEY = 'plugins:slack-proof-index';
const FRESH_SECONDS = 300; // Slack's own guidance for its signed requests
const TEXT_MAX = 2000;
const MAX_PENDING = 5;
const MAX_RETENTION_HOURS = 168;
const SWEEP_EVERY_MS = 10 * 60_000;
const HOUR = 3600_000;

const THREADS = {
  top: 'not a reply',
  'reply-other': 'a reply in a thread to another person',
  'reply-self': 'a reply in their own thread',
  'reply-unknown': 'a reply in a thread; Slack didn’t say whose',
};

/** True when the request is signed with `secret` and no more than 5 minutes off. */
export function verifySignature({ secret, timestamp, signature, rawBody, now }) {
  if (!secret || !/^\d+$/.test(timestamp || '') || !signature) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > FRESH_SECONDS) return false;
  const want = Buffer.from(`v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${rawBody}`).digest('hex')}`);
  const got = Buffer.from(signature);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The post as plain words, without saying who was mentioned. */
export function cleanText(text) {
  return String(text || '')
    .replace(/<[@!][^>]*>/g, '@someone')
    .replace(/<#[^|>]*\|([^>]*)>/g, '#$1')
    .replace(/<#[^>]*>/g, '#channel')
    .replace(/<mailto:[^|>]*\|([^>]*)>/g, '$1')
    .replace(/<([^|>]+)\|([^>]*)>/g, (_, url, label) => (url === label ? url : `${label} (${url})`))
    .replace(/<([^>]+)>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .trim()
    .slice(0, TEXT_MAX);
}

/** Unknown stays unknown: it never counts as a reply to someone else. */
function threadKind(message, userId) {
  if (!message.thread_ts || message.thread_ts === message.ts) return 'top';
  if (!message.parent_user_id) return 'reply-unknown';
  return message.parent_user_id === userId ? 'reply-self' : 'reply-other';
}

function missingSetup(config, settings) {
  return [
    !settings.botToken && 'a connected Slack workspace',
    !settings.signingSecret && 'the app’s signing secret',
    !config.teamId && 'the workspace ID',
    !Object.keys(config.lessonChannels || {}).length && 'at least one lesson channel',
    !config.retentionHours && 'how long to keep waiting posts',
  ].filter(Boolean);
}

const ready = (config, settings) => config.enabled === true && !missingSetup(config, settings).length;
const escapeMrkdwn = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const mask = (email) => { const [name, domain] = String(email || '').split('@'); return domain ? `${name.slice(0, 1)}***@${domain}` : 'your account'; };
const reply = (status, body = '') => ({ status, body });
const invalid = (message) => Object.assign(new Error(message), { status: 400 });

export function createProof(deps) {
  const { db, getSettings, openModal, now = Date.now, appUrl, log } = deps;
  let lastSweep = 0;

  /** Versioned read-change-write; `fn` returns undefined to leave it, null to delete. */
  async function change(userId, key, fn) {
    for (let attempt = 0; ; attempt++) {
      const item = await db.getSyncData(userId, key);
      const next = fn(item?.data);
      if (next === undefined) return;
      if (next === null) { if (item) await db.deleteSyncData(userId, key); return; }
      // A write with no version overwrites whatever is there, so a new record is create-only.
      try {
        if (item) await db.putSyncData(userId, key, next, item.version);
        else await db.createSyncData(userId, key, next);
        return;
      } catch (e) {
        if (e.name !== 'ConditionalCheckFailedException' || attempt >= 4) throw e;
        await new Promise((r) => setTimeout(r, Math.random() * 40 * (attempt + 1)));
      }
    }
  }

  const readConfig = async () => (await db.getSyncData('_system', CONFIG_KEY))?.data || {};

  const expiry = (item, config) => Math.min(item.expiresAt, item.submittedAt + (config.retentionHours || MAX_RETENTION_HOURS) * HOUR);

  /** Drop expired and `drop`ped posts from one learner's record; returns what's left. */
  async function prune(userId, config, drop = () => false) {
    let left = [];
    await change(userId, PENDING_KEY, (data) => {
      const items = data?.items || [];
      left = items.filter((i) => expiry(i, config) > now() && !drop(i));
      if (left.length === items.length) return undefined;
      return left.length ? { items: left } : null;
    });
    return left;
  }

  const indexed = async () => Object.keys((await db.getSyncData('_system', INDEX_KEY))?.data?.users || {});
  const listed = (data, userId, on) => {
    if (!!data?.users?.[userId] === on) return undefined;
    const users = { ...(data?.users || {}) };
    if (on) users[userId] = true; else delete users[userId];
    return { users };
  };

  /** Expired posts of learners who haven't come back. At most every 10 minutes. */
  async function sweep(config) {
    if (now() - lastSweep < SWEEP_EVERY_MS) return;
    lastSweep = now();
    for (const userId of await indexed()) {
      if ((await prune(userId, config)).length) continue;
      await change('_system', INDEX_KEY, (data) => listed(data, userId, false));
      // A post saved while we were dropping the entry: list it again.
      if ((await db.getSyncData(userId, PENDING_KEY))?.data) await change('_system', INDEX_KEY, (data) => listed(data, userId, true));
    }
  }

  /** When this learner started the lesson, by the server's clock where it has one; null when it isn't under way. */
  async function startOf(userId, lessonId) {
    const kb = (await db.getSyncData(userId, `lessonKB:${lessonId}`))?.data;
    if (!kb || kb.status === 'completed') return null;
    const at = (await db.getSyncData(userId, `lessonStart:${lessonId}`))?.data?.at ?? kb.startedAt;
    return Number.isFinite(at) ? at : null;
  }

  async function alreadySent(userId, lessonId, ref) {
    const messages = (await db.getSyncData(userId, `messages:${lessonId}`))?.data;
    return Array.isArray(messages) && messages.some((m) => m?.metadata?.evidence?.ref === ref);
  }

  /** Save the post if everything checks out; returns what to tell the learner (Slack mrkdwn). */
  async function submit(payload, config, settings) {
    const { message = {}, user = {}, channel = {} } = payload;
    if (!ready(config, settings)) return 'Submit to plato is turned off right now.';
    if (!message.user || message.user !== user.id || message.bot_id) return 'You can only submit your own posts.';
    const lessons = Object.keys(config.lessonChannels).filter((id) => config.lessonChannels[id] === channel.id);
    if (!lessons.length) return 'No lesson uses this channel.';
    const posted = Math.floor(Number(message.ts) * 1000);
    if (!Number.isFinite(posted) || posted <= 0) return 'plato couldn’t read when this was posted.';
    const text = cleanText(message.text);
    if (!text) return 'This post has no text to send. Take a screenshot and add it in your lesson instead.';
    const accounts = (await db.listAllUsers()).filter((u) => u.slackUserId === user.id);
    if (accounts.length > 1) {
      log.warn('slack_proof_conflicting_link');
      return 'More than one plato account is linked to you. Ask your admin to fix the link.';
    }
    const account = accounts[0];
    if (!account) return 'Your Slack isn’t linked to a plato account yet. Ask your admin to link you.';

    const ref = `slack:${channel.id}:${message.ts}`;
    const open = [];
    let underWay = false;
    let sent = false;
    for (const lessonId of lessons) {
      const started = await startOf(account.userId, lessonId);
      if (started === null) continue;
      underWay = true;
      if (posted < started) continue;
      if (await alreadySent(account.userId, lessonId, ref)) sent = true;
      else open.push(lessonId);
    }
    if (!open.length) {
      if (sent) return 'You already sent this post in your lesson.';
      return underWay ? 'This was posted before you started the lesson, so it can’t count. Post again, then submit that.' : 'Start the lesson in plato first, then post and submit.';
    }

    const item = {
      id: `${channel.id}-${message.ts}`, ref, channelId: channel.id, lessonIds: open, postedAt: posted, text,
      thread: threadKind(message, user.id), submittedAt: now(), expiresAt: now() + config.retentionHours * HOUR,
    };
    // Listed first, so a saved post is never one the sweep doesn't know about.
    await change('_system', INDEX_KEY, (data) => listed(data, account.userId, true));
    await change(account.userId, PENDING_KEY, (data) => ({
      items: [...(data?.items || []).filter((i) => i.id !== item.id && expiry(i, config) > now()), item].slice(-MAX_PENDING),
    }));

    const links = [];
    for (const id of open) {
      const name = (await db.getSyncData('_system', `lesson:${id}`))?.data?.name || 'your lesson';
      links.push(`<${appUrl}/lessons/${encodeURIComponent(id)}|${escapeMrkdwn(name)}>`);
    }
    return `Saved for ${mask(account.email)}. Nothing has been sent to the coach yet: open ${links.join(' or ')} and choose *Send*. It’s deleted after ${config.retentionHours} hours if you don’t.`;
  }

  return {
    deps,

    /** A signed request from Slack. Replies fast; the answer to the learner is a window. */
    async interaction(rawBody, { timestamp, signature } = {}) {
      const settings = await getSettings();
      if (!settings.signingSecret) return reply(404, 'Not found');
      if (!verifySignature({ secret: settings.signingSecret, timestamp, signature, rawBody, now: now() })) return reply(401, 'Bad signature');
      let payload;
      try { payload = JSON.parse(new URLSearchParams(rawBody).get('payload')); } catch { payload = null; }
      if (payload?.type !== 'message_action' || payload.callback_id !== CALLBACK_ID) return reply(400, 'Unsupported request');
      const config = await readConfig();
      if (config.teamId && payload.team?.id !== config.teamId) return reply(403, 'Another workspace');
      const text = await submit(payload, config, settings);
      try { await openModal(settings.botToken, payload.trigger_id, text); } catch (e) {
        log.warn('slack_proof_modal_failed', { error: e?.data?.error || e?.message });
      }
      return reply(200);
    },

    /** This learner's waiting posts for one lesson, shaped as evidence plato core can send. */
    async pending(userId, lessonId) {
      const config = await readConfig();
      await sweep(config);
      // Already in the chat (a delete that didn't arrive): it stops waiting.
      const messages = (await db.getSyncData(userId, `messages:${lessonId}`))?.data;
      const inChat = new Set((Array.isArray(messages) ? messages : []).map((m) => m?.metadata?.evidence?.ref).filter(Boolean));
      const items = await prune(userId, config, (i) => inChat.has(i.ref));
      const settings = await getSettings();
      if (!ready(config, settings)) return { enabled: false, items: [] };
      const started = await startOf(userId, lessonId);
      return {
        enabled: true,
        items: items
          .filter((i) => i.lessonIds.includes(lessonId) && config.lessonChannels[lessonId] === i.channelId && started !== null && i.postedAt >= started)
          .map((i) => ({
            id: i.id,
            expiresAt: expiry(i, config),
            evidence: { source: 'Slack post', ref: i.ref, postedAt: new Date(i.postedAt).toISOString(), note: THREADS[i.thread], text: i.text },
          })),
      };
    },

    /** Sent or dismissed by its learner. */
    async remove(userId, id) {
      await prune(userId, await readConfig(), (i) => i.id === id);
    },

    async getConfig() {
      const [config, settings] = [await readConfig(), await getSettings()];
      return { config, missing: missingSetup(config, settings), hasSigningSecret: !!settings.signingSecret, requestUrl: `${appUrl}/v1/plugins/slack/interactions` };
    },

    async saveConfig(body = {}) {
      const { enabled, teamId, lessonChannels, retentionHours } = body;
      const config = { enabled: enabled === true, teamId: teamId || '', lessonChannels: lessonChannels || {}, retentionHours: retentionHours ?? null };
      if (config.teamId && !/^T[A-Z0-9]+$/.test(config.teamId)) throw invalid('The workspace ID starts with T.');
      if (typeof config.lessonChannels !== 'object' || Object.values(config.lessonChannels).some((c) => !/^[CG][A-Z0-9]+$/.test(c))) throw invalid('Choose a channel for each lesson.');
      if (config.retentionHours !== null && !(Number.isInteger(config.retentionHours) && config.retentionHours >= 1 && config.retentionHours <= MAX_RETENTION_HOURS)) {
        throw invalid(`Keep waiting posts for 1 to ${MAX_RETENTION_HOURS} hours.`);
      }
      const missing = missingSetup(config, await getSettings());
      if (config.enabled && missing.length) throw invalid(`Still needed: ${missing.join(', ')}.`);
      await change('_system', CONFIG_KEY, () => config);
    },

    /** The plugin is turned off: nothing would expire waiting posts, so delete them. */
    async purge() {
      for (const userId of await indexed()) await db.deleteSyncData(userId, PENDING_KEY);
      await db.deleteSyncData('_system', INDEX_KEY);
    },

    /** "Delete plugin data": every waiting post, the index and the setup. */
    async uninstall() {
      for (const user of await db.listAllUsers()) await db.deleteSyncData(user.userId, PENDING_KEY);
      await db.deleteSyncData('_system', INDEX_KEY);
      await db.deleteSyncData('_system', CONFIG_KEY);
    },
  };
}
