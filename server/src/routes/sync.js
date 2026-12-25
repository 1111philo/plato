import { Hono } from 'hono';
import db from '../lib/db.js';
import { authenticate } from '../middleware/authenticate.js';
import { isPublicLessonRecord } from '../lib/lesson-visibility.js';
import { emit as emitHook } from '../lib/plugins/hooks.js';
import { pluginRegistry } from '../lib/plugins/registry.js';
import { logger } from '../lib/logger.js';
import { createTraceCollector } from '../lib/plugins/trace.js';
import { resolveReadUserId } from '../lib/view-as.js';
import { count as countHealth, completionDeltas, countersEnabled } from '../lib/agent-health.js';
import { systemItem } from '../lib/system-cache.js';

const sync = new Hono();

sync.use('/v1/sync', authenticate);
sync.use('/v1/sync/*', authenticate);

// `trace:<scope>:<t|b|p>:<id>` is Trace mode's record of one conversation
// (docs/ARCHITECTURE.md "Trace mode"): scope is a lesson id, `profile`, `kb`
// or `author-<lessonId>`; t = a turn, b = a follow-up agent, p = one stored
// prompt part.
const VALID_DATA_KEYS = /^(profile|profileSummary|preferences|work|progress:.+|courseProgress:.+|lessonKB:.+|activities:.+|activityKBs:.+|drafts:.+|messages:.+|screenshot:.+|lessons:.+|onboardingComplete|trace:[A-Za-z0-9_-]{1,120}:[tbp]:[A-Za-z0-9]{1,64})$/;

// The only prefixes GET /v1/sync?prefix= lists: one Trace scope, or one kind
// of record within it.
const LISTABLE_PREFIX = /^trace:[A-Za-z0-9_-]{1,120}:([tbp]:)?$/;

// Left out of the bulk GET /v1/sync, at the database: fetched by key or by
// prefix when something needs them.
const BULK_EXCLUDED = ['screenshot:', 'trace:'];

function validateDataKey(dataKey) {
  return VALID_DATA_KEYS.test(dataKey);
}

// A new record needs no read; a restarted lesson's replaces the old one.
async function recordLessonStart(userId, lessonId) {
  const key = `lessonStart:${lessonId}`;
  const data = { at: Date.now() };
  try {
    await db.putSyncData(userId, key, data, 0);
  } catch (err) {
    if (err.name !== 'ConditionalCheckFailedException') throw err;
    await db.putSyncData(userId, key, data, (await db.getSyncData(userId, key))?.version || 0);
  }
}

// Maintain denormalized activity counters on the user record (#136). Called
// after each successful sync write. `oldStatus` is the lessonKB status as
// it existed *before* the write (or null if no prior record / non-lessonKB);
// transitions only count on first flip to 'completed' so post-completion
// feedback turns don't double-count. Failures are swallowed — the primary
// write already succeeded and stat fields self-heal via lazy backfill in
// the admin endpoint. Note: lastActiveAt is NOT touched here — per the
// denormalization policy in CLAUDE.md, hot-path writes (every learner
// message) would cause user-table write amplification. It lives on the
// auth route instead, updated on login + refresh.
async function applyActivityEffects(userId, dataKey, oldStatus, data) {
  try {
    if (dataKey.startsWith('lessonKB:')) {
      // When each lesson was started, by this server's clock (the record's own
      // `startedAt` is the browser's). Not a learner key: see VALID_DATA_KEYS.
      if (oldStatus === LESSON_KB_ABSENT) await recordLessonStart(userId, dataKey.slice('lessonKB:'.length));
      // A public lesson's first record: a start, for the agent-health rates
      // (lib/agent-health.js). The completion below counts there too.
      // Only where counters are written, and through the _system cache, so a
      // start costs no extra read anywhere else.
      if (oldStatus === LESSON_KB_ABSENT && data?.status !== 'completed' && countersEnabled()) {
        const lesson = await systemItem(`lesson:${dataKey.slice('lessonKB:'.length)}`);
        if (lesson && isPublicLessonRecord(lesson.data)) await countHealth({ started: 1 });
      }
      if (oldStatus !== 'completed' && data?.status === 'completed') {
        // Only published (public) lessons count toward dashboard stats. Look
        // up the lesson's `_system` record; private/draft lessons and custom
        // lessons (which have no `_system:lesson:*` record) are excluded. The
        // admin stats endpoints recompute against the live public set, so a
        // missed/extra increment here self-heals — this just keeps the
        // denormalized counter close.
        const lessonId = dataKey.slice('lessonKB:'.length);
        const lesson = await db.getSyncData('_system', `lesson:${lessonId}`);
        if (lesson && isPublicLessonRecord(lesson.data)) {
          await db.incrementUserCounter(userId, 'lessonsCompleted', 1);
          await countHealth(completionDeltas(data.activitiesCompleted));
        }
      }
    }
  } catch { /* swallow — activity counters are best-effort */ }
}

// Pre-read the status of a lessonKB before writing it, so the post-write
// hook can detect a first-time transition to 'completed'. Skips the read
// for non-lessonKB keys to keep the hot path lean. **Errors must not
// propagate** — a failed pre-read just means we might miss one counter
// increment (lazy backfill heals it), but the learner's lesson write
// must never fail because of an ancillary read.
// LESSON_KB_ABSENT: there was no record (a lesson start); a failed read is
// null, so it never counts as a start.
const LESSON_KB_ABSENT = Symbol('no lessonKB yet');
async function readOldLessonKBStatus(userId, dataKey) {
  if (!dataKey.startsWith('lessonKB:')) return null;
  try {
    const existing = await db.getSyncData(userId, dataKey);
    if (!existing) return LESSON_KB_ABSENT;
    return existing.data?.status ?? null;
  } catch {
    return null;
  }
}

// A lesson is completed through a conversation with the coach (S5). Refuse a
// write that *transitions* a lessonKB to 'completed' unless the learner's
// `messages:<lessonId>` record exists and holds the coach's opening message.
//
// Why "the opener" and not "N learner messages": on the completing turn the
// client writes the lessonKB BEFORE it appends that turn to `messages:` (true
// of every client since Beta-RC-232; see sendMessage in lessonEngine.js), and
// the coach can award 10 on the learner's first reply. So the stored record a
// legit first-turn completion sees holds only the coach's opener (startLesson
// saves it before the learner can type). Requiring any learner message would
// refuse real completions.
//
// Only the transition is checked: an already-completed lessonKB (the
// post-completion feedback thread) keeps accepting writes, and nothing else
// is read on the hot path. `oldStatus` comes from readOldLessonKBStatus; when
// that pre-read failed it is null, so the check runs and passes on the real
// conversation. A failed messages read fails open: the learner's write must
// not fail on an ancillary read. Returns null (allow) or the refusal body.
async function completionRefusal(userId, dataKey, oldStatus, data) {
  if (!dataKey.startsWith('lessonKB:')) return null;
  if (data?.status !== 'completed' || oldStatus === 'completed') return null;
  const lessonId = dataKey.slice('lessonKB:'.length);
  let messages;
  try {
    messages = (await db.getSyncData(userId, `messages:${lessonId}`))?.data;
  } catch (err) {
    logger.warn('completion_check_failed', { error: err?.message });
    return null;
  }
  if (Array.isArray(messages) && messages.some((m) => m?.role === 'assistant')) return null;
  // Tier B (docs/OBSERVABILITY.md): nothing is lost, and a real client never
  // gets here. No ids or content: just enough to tell a script from a bug.
  logger.warn('completion_without_conversation', {
    custom: lessonId.startsWith('custom-'),
    messagesRecord: Array.isArray(messages) ? messages.length : null,
  });
  return {
    error: 'A lesson is completed in a conversation with the coach',
    code: 'completion_without_conversation',
  };
}

/**
 * Resolve which userId a request should read on behalf of.
 *
 * Admins can read another user's data by passing `?asUserId=<id>` (the
 * "View as User" feature — admin-only audit of a learner's classroom).
 * Non-admins passing `asUserId` get 403; anyone else falls back to their
 * own JWT-derived userId. Writes never honor `asUserId` — callers must
 * reject the request before reaching the DB.
 */

function rejectWriteIfImpersonating(c) {
  const url = new URL(c.req.url);
  if (url.searchParams.get('asUserId')) {
    return c.json({ error: 'Writes are not allowed while viewing as another user' }, 403);
  }
  return null;
}

/**
 * Estimate the size of a sync-data item as it will be stored in DynamoDB.
 * DynamoDB caps items at 400 KB; screenshots can exceed this if the client-side
 * compression fails or is bypassed. Returns the approximate size in bytes.
 */
function estimateSyncDataSize(userId, dataKey, data) {
  const item = { userId, dataKey, data, updatedAt: new Date().toISOString(), version: 1 };
  // UTF-8 bytes, as DynamoDB counts them: a CJK character is 3 bytes but 1
  // string-length unit, so .length let non-Latin records past the guard.
  return Buffer.byteLength(JSON.stringify(item), 'utf8');
}

const MAX_ITEM_SIZE = 380 * 1024; // 380 KB — slightly under DynamoDB's 400 KB limit for safety

// GET /v1/sync — get all synced data. Three record families are filtered out:
//   - `userMeta:<pluginId>` — plugin-owned, admin-only by default; the
//     plugin's own routes are responsible for any learner exposure.
//   - `screenshot:<key>` — pasted images, stored one-per-record and often
//     hundreds of KB each. Bundling them into this bulk payload (fetched on
//     every login *and* every tab refocus) would be wasteful; they're
//     fetched on demand by key via GET /v1/sync/:dataKey instead.
//   - `trace:*` — Trace mode records, up to about 1.5 MB per conversation,
//     read only when someone opens a Trace.
//
// GET /v1/sync?prefix=trace:<scope>: lists one Trace scope instead. A server
// from before Trace mode ignores `prefix` and returns the bulk payload, so
// callers filter what comes back.
sync.get('/v1/sync', async (c) => {
  const resolved = await resolveReadUserId(c);
  if (resolved.error) return resolved.error;
  const shape = (item) => ({ dataKey: item.dataKey, data: item.data, version: item.version, updatedAt: item.updatedAt });

  const prefix = c.req.query('prefix');
  if (prefix !== undefined) {
    if (!LISTABLE_PREFIX.test(prefix)) return c.json({ error: 'Invalid prefix' }, 400);
    return c.json((await db.getSyncDataByPrefix(resolved.userId, prefix)).map(shape));
  }

  // Screenshots and traces are skipped at the database (screenshots alone are
  // often 3–10 MB per learner, #451 scale review); the rest are filtered here.
  const items = await db.getSyncDataExcept(resolved.userId, BULK_EXCLUDED);
  return c.json(items
    // notify:* is server-only bookkeeping (opt-outs come from /v1/me/notifications).
    .filter((item) => !['userMeta:', 'notify:', 'lessonStart:', ...BULK_EXCLUDED].some((p) => item.dataKey?.startsWith(p)))
    .map(shape));
});

sync.get('/v1/sync/:dataKey', async (c) => {
  const resolved = await resolveReadUserId(c);
  if (resolved.error) return resolved.error;
  const dataKey = c.req.param('dataKey');

  if (!validateDataKey(dataKey)) {
    return c.json({ error: 'Invalid dataKey' }, 400);
  }

  const item = await db.getSyncData(resolved.userId, dataKey);
  if (!item) {
    return c.json({ dataKey, data: null, version: 0 });
  }
  return c.json({
    dataKey: item.dataKey,
    data: item.data,
    version: item.version,
    updatedAt: item.updatedAt,
  });
});

// PUT /v1/sync/batch — batch upsert (must be before :dataKey route)
sync.put('/v1/sync/batch', async (c) => {
  const reject = rejectWriteIfImpersonating(c);
  if (reject) return reject;
  const userId = c.get('userId');
  const { items } = await c.req.json();

  if (!Array.isArray(items) || items.length === 0) {
    return c.json({ error: 'items array is required' }, 400);
  }

  if (items.length > 25) {
    return c.json({ error: 'Maximum 25 items per batch' }, 400);
  }

  const results = await Promise.all(items.map(async (item) => {
    if (!validateDataKey(item.dataKey) || item.data === undefined) {
      return { dataKey: item.dataKey, status: 'error', error: 'Invalid item' };
    }
    // Same defense-in-depth size guard as the single PUT, on every key:
    // DynamoDB refuses items over 400 KB.
    const size = estimateSyncDataSize(userId, item.dataKey, item.data);
    if (size > MAX_ITEM_SIZE) {
      if (!item.dataKey.startsWith('screenshot:')) logger.error('sync_item_too_large', { dataKey: item.dataKey.split(':')[0], size, limit: MAX_ITEM_SIZE });
      return {
        dataKey: item.dataKey,
        status: 'error',
        error: item.dataKey.startsWith('screenshot:') ? 'Screenshot too large' : 'Record too large',
        size,
        limit: MAX_ITEM_SIZE,
      };
    }
    try {
      const oldStatus = await readOldLessonKBStatus(userId, item.dataKey);
      const refusal = await completionRefusal(userId, item.dataKey, oldStatus, item.data);
      if (refusal) return { dataKey: item.dataKey, status: 'error', ...refusal };
      const result = await db.putSyncData(userId, item.dataKey, item.data, item.version || 0);
      await applyActivityEffects(userId, item.dataKey, oldStatus, item.data);
      return { dataKey: item.dataKey, status: 'ok', version: result.version };
    } catch (err) {
      if (err.name === 'ConditionalCheckFailedException') {
        const current = await db.getSyncData(userId, item.dataKey);
        return {
          dataKey: item.dataKey, status: 'conflict',
          serverVersion: current?.version || null,
        };
      }
      throw err;
    }
  }));

  return c.json({ results });
});

// PUT /v1/sync/:dataKey — upsert data with optimistic locking
sync.put('/v1/sync/:dataKey', async (c) => {
  const reject = rejectWriteIfImpersonating(c);
  if (reject) return reject;
  const userId = c.get('userId');
  const dataKey = c.req.param('dataKey');

  if (!validateDataKey(dataKey)) {
    return c.json({ error: 'Invalid dataKey' }, 400);
  }

  const { data, version } = await c.req.json();
  if (data === undefined) {
    return c.json({ error: 'data is required' }, 400);
  }

  // Defense-in-depth size check: reject items that will exceed DynamoDB's
  // 400 KB limit. Screenshots should be compressed client-side, but if
  // compression fails or is bypassed, reject here rather than letting the
  // write silently fail with an unhandled DynamoDB error.
  // Every key, not just screenshots: DynamoDB refuses items over 400 KB, and
  // that used to surface as a 500 the client couldn't act on.
  const size = estimateSyncDataSize(userId, dataKey, data);
  if (size > MAX_ITEM_SIZE) {
    const screenshot = dataKey.startsWith('screenshot:');
    // A conversation or progress record that won't fit is lost learner work (Tier A).
    if (!screenshot) logger.error('sync_item_too_large', { dataKey: dataKey.split(':')[0], size, limit: MAX_ITEM_SIZE });
    return c.json({
      error: screenshot ? 'Screenshot is too large' : 'This record is too large to save',
      code: screenshot ? 'screenshot_too_large' : 'sync_item_too_large',
      ...(screenshot ? { details: 'Images must be compressed to under 380 KB. Please use a smaller image or reduce quality.' } : {}),
      size,
      limit: MAX_ITEM_SIZE,
    }, 413);
  }

  try {
    const oldStatus = await readOldLessonKBStatus(userId, dataKey);
    // 400, not 409: the client treats 409 as a version conflict and re-sends.
    const refusal = await completionRefusal(userId, dataKey, oldStatus, data);
    if (refusal) return c.json(refusal, 400);
    const result = await db.putSyncData(userId, dataKey, data, version || 0);
    await applyActivityEffects(userId, dataKey, oldStatus, data);
    return c.json({ dataKey, version: result.version, updatedAt: result.updatedAt });
  } catch (err) {
    if (err.name === 'ConditionalCheckFailedException') {
      const current = await db.getSyncData(userId, dataKey);
      return c.json({
        error: 'Version conflict',
        serverVersion: current?.version || null,
      }, 409);
    }
    throw err;
  }
});

// DELETE /v1/sync — delete all sync data for the authenticated user.
// Plugin-owned `userMeta:*` records are admin-maintained (teacher comments,
// admin notes) and explicitly NOT the learner's to delete. Filter them out;
// they're cleaned up only via account deletion (DELETE /v1/me / admin-delete),
// which fires `userDeleted` first so plugins can react.
sync.delete('/v1/sync', async (c) => {
  const reject = rejectWriteIfImpersonating(c);
  if (reject) return reject;
  const userId = c.get('userId');
  const items = await db.getAllSyncData(userId);
  // userMeta:* is admin-owned; notify:* holds email opt-outs (#400), which a
  // progress reset shouldn't undo.
  const deletable = items.filter((item) => !item.dataKey?.startsWith('userMeta:') && !item.dataKey?.startsWith('notify:'));
  await Promise.all(deletable.map((item) => db.deleteSyncData(userId, item.dataKey)));
  return c.json({ ok: true, deleted: deletable.length });
});

sync.delete('/v1/sync/:dataKey', async (c) => {
  const reject = rejectWriteIfImpersonating(c);
  if (reject) return reject;
  const userId = c.get('userId');
  const dataKey = c.req.param('dataKey');

  if (!validateDataKey(dataKey)) {
    return c.json({ error: 'Invalid dataKey' }, 400);
  }

  await db.deleteSyncData(userId, dataKey);
  return c.json({ ok: true });
});

/**
 * POST /v1/sync/lesson-started — emit the lessonStarted hook and collect
 * enrichment responses from plugins. Called by the client when a learner
 * starts a lesson (after the lessonKB is initialized but before the coach
 * opens the conversation).
 *
 * Request body:
 *   - lessonId: string (required)
 *   - lesson: { name, markdown, exemplar, learningObjectives, coachDirective? } (required)
 *   - lessonKB: object (required)
 *   - trace: true (optional; Trace mode, #595). Sent only when the learner's
 *     browser is recording. Without it this route behaves exactly as before.
 *
 * Response:
 *   - enrichments: array of enrichment objects from plugins
 *   - startupSteps: array of startup step definitions (future use)
 *   - pluginTraces: { [pluginId]: steps } (only with `trace: true`): what
 *     each plugin did, cleaned and bounded by lib/plugins/trace.js. Kept
 *     apart from `enrichments`, which the client stores on the lessonKB and
 *     gives to the coach; a trace must never get there.
 *
 * Enrichment object shape:
 *   - pluginId: string
 *   - label: string (display name)
 *   - context: string (reference material for coach)
 *   - reasoning: string (why this context matters)
 *   - sources: array of { url, title, excerpt }
 *
 * Plugins with hook.lessonStarted + lessonEnrichment capability can return
 * enrichment data. The host stores enrichments on lessonKB.enrichments,
 * injects them into the coach system context, and displays them in the
 * lesson overview "Additional Context" section.
 *
 * Fail-open: plugin errors are caught and logged; enrichment failures never
 * block lesson start.
 */
sync.post('/v1/sync/lesson-started', async (c) => {
  const reject = rejectWriteIfImpersonating(c);
  if (reject) return reject;
  const userId = c.get('userId');
  const { lessonId, lesson, lessonKB, trace } = await c.req.json();
  const tracing = trace === true;

  if (!lessonId || !lesson || !lessonKB) {
    return c.json({ error: 'lessonId, lesson, and lessonKB are required' }, 400);
  }

  // Cap lesson.markdown size to prevent DoS (plugins inject it into AI prompts)
  if (lesson.markdown && lesson.markdown.length > 100_000) {
    return c.json({ error: 'lesson.markdown exceeds 100k character limit' }, 413);
  }

  const startupSteps = [];
  for (const entry of pluginRegistry.list()) {
    if (entry.enabled && entry.manifest?.extensionPoints?.lessonStartupSteps) {
      const steps = entry.manifest.extensionPoints.lessonStartupSteps;
      for (const step of steps) {
        startupSteps.push({
          pluginId: entry.manifest.id,
          pluginLabel: entry.manifest.name,
          id: step.id,
          label: step.label,
          description: step.description,
          status: 'pending', // Plugins will report status via progress callback
        });
      }
    }
  }

  // Emit the hook. Plugins with hook.lessonStarted + lessonEnrichment capability
  // can return enrichment data: { context, sources, reasoning, pluginId, label }.
  // Cap at 30s so a slow plugin never holds up lesson start indefinitely —
  // the client's fail-open handler treats any non-200 as "no enrichment".
  const ENRICHMENT_TIMEOUT_MS = 30_000;
  // One collector per traced request, never shared: two learners can start
  // lessons at once in this container.
  const collector = tracing ? createTraceCollector() : null;
  let timer;
  const collected = await Promise.race([
    emitHook('lessonStarted', {
      userId,
      lessonId,
      lesson: {
        name: lesson.name,
        markdown: lesson.markdown,
        exemplar: lesson.exemplar,
        learningObjectives: lesson.learningObjectives,
        coachDirective: lesson.coachDirective,
      },
      lessonKB,
      ...(tracing ? { trace: true } : {}),
    }, collector ? { traceCollector: collector } : undefined),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('lessonStarted enrichment timed out')), ENRICHMENT_TIMEOUT_MS);
    }),
  ]).catch((err) => {
    logger.error('lesson_enrichment_timeout', { lessonId, error: err?.message });
    return [];
  }).finally(() => clearTimeout(timer));

  // A handler's `trace` list belongs in `pluginTraces`, never in an
  // enrichment (the registry has already moved it there on a traced call).
  const enrichments = [];
  for (const e of collected || []) {
    if (!e || typeof e !== 'object' || Array.isArray(e) || !('trace' in e)) { enrichments.push(e); continue; }
    const { trace: _steps, ...rest } = e;
    if (Object.keys(rest).length) enrichments.push(rest);
  }

  if (!collector) return c.json({ enrichments, startupSteps });

  let pluginTraces = {};
  try { pluginTraces = collector.result(); } catch { /* a bad trace is dropped */ }
  return c.json({ enrichments, startupSteps, pluginTraces });
});

export default sync;
