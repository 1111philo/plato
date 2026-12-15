import { isSetUp, markSetUp } from './lib/setup-state.js';
import { Hono } from 'hono';
import { handle, streamHandle } from 'hono/aws-lambda';
import { cors } from 'hono/cors';
import health from './routes/health.js';
import auth from './routes/auth.js';
import sso from './routes/sso.js';
import me from './routes/me.js';
import admin, { recomputeAndCacheLessonStats } from './routes/admin.js';
import sync from './routes/sync.js';
import ai from './routes/ai.js';
import content from './routes/content.js';
import links from './routes/links.js';
import waitlist from './routes/waitlist.js';
import unsubscribe from './routes/unsubscribe.js';
import app from './routes/app.js';
import db from './lib/db.js';
import { generateUserId } from './lib/crypto.js';
import { hashPassword } from './lib/password.js';
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './config.js';
import { seedDefaultContent } from './lib/seed.js';
import { runMigrationsBounded } from './lib/migrations.js';
import { isJobEvent, runJob } from './lib/jobs.js';
import { runDueJobs } from './lib/schedule.js';
import './lib/learner-emails.js'; // registers the scheduled email jobs (#400)
import './lib/messages.js'; // registers send-message (#389)
import { viewAsReadOnly } from './middleware/viewAsReadOnly.js';
import { originVerify } from './middleware/originVerify.js';
import { logger } from './lib/logger.js';
import { pluginRegistry } from './lib/plugins/registry.js';
import { makePluginDispatcher, makeSlackLegacyShim } from './lib/plugins/dispatcher.js';
import { isSelfInvokeEvent } from './lib/lesson-stats-cache.js';

const server = new Hono();

// Only CloudFront may reach the app (middleware/originVerify.js). First, so a
// direct hit costs nothing else.
server.use('*', originVerify);

server.use('*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'X-Plato-View-As', 'X-Plato-Agent', 'X-Plato-Purpose'],
}));

// First-request initialization: admin bootstrap, content seeding
let initChecked = false;
server.use('*', async (c, next) => {
  if (!initChecked) {
    initChecked = true;
    // Admin bootstrap
    if (ADMIN_EMAIL && ADMIN_PASSWORD) {
      try {
        if (!(await isSetUp())) {
          const userId = generateUserId();
          const passwordHash = await hashPassword(ADMIN_PASSWORD);
          await db.createUser({
            userId,
            email: ADMIN_EMAIL.toLowerCase(),
            passwordHash,
            name: 'Admin',
            role: 'admin',
          });
          markSetUp();
          console.log(`Admin bootstrapped: ${ADMIN_EMAIL}`);
        }
      } catch (err) {
        console.error('Admin bootstrap failed:', err.message);
      }
    }
    // Seed/update prompts and lessons
    try {
      const seeded = await seedDefaultContent();
      if (seeded > 0) console.log(`Seeded ${seeded} content item(s)`);
    } catch (err) {
      console.error('Seed failed (non-fatal):', err.message);
    }
    // Data migrations (once per install; see lib/migrations.js). Bounded so a
    // slow or stuck migration never holds the first request hostage — code
    // must tolerate unmigrated data anyway (another container may be mid-run).
    await runMigrationsBounded();
    // Plugin registry: discover and activate plugins. Routes are NOT mounted here —
    // Hono throws "Can not add a route since the matcher is already built" if you
    // call server.route() mid-request. Instead we register a static catch-all (below)
    // that dispatches via the registry once it's booted.
    try {
      await pluginRegistry.boot();
    } catch (err) {
      logger.error('plugin_registry_boot_failed', { error: err?.message, stack: err?.stack });
    }
  }
  // Plugin on/off and settings saved through another container: pick them up
  // within 30 s (lib/plugins/registry.js sync). Admin plugin routes sync fully.
  await pluginRegistry.sync({ maxAgeMs: 30_000 });
  // Scheduled learner emails (#400): traffic checks whether one is due, at
  // most every 10 minutes per container (lib/schedule.js). Never fails or
  // slows the request beyond a quick read.
  try {
    await runDueJobs();
  } catch (err) {
    logger.error('schedule_check_failed', { error: err?.message });
  }
  await next();
});

// View-as-User is read-only for every route (middleware/viewAsReadOnly.js).
server.use('*', viewAsReadOnly);

server.route('/', health);
server.route('/', auth);
server.route('/', sso);
server.route('/', me);
server.route('/', admin);
server.route('/', sync);
server.route('/', ai);
server.route('/', content);
server.route('/', links);
server.route('/', waitlist);
server.route('/', unsubscribe);

// Plugin catch-all + legacy shim. See server/src/lib/plugins/dispatcher.js for
// the handler logic. Registered BEFORE `app` because app.js has a global SPA
// fallback (`app.get('*')`) that would otherwise swallow plugin GETs.
server.all('/v1/plugins/:pluginId/*', makePluginDispatcher(pluginRegistry));
server.all('/v1/admin/slack/*', makeSlackLegacyShim(pluginRegistry));

// SPA fallback last.
server.route('/', app);

server.notFound((c) => c.json({ error: 'Not found' }, 404));

server.onError((err, c) => {
  logger.error('unhandled_error', {
    path: c.req.path,
    method: c.req.method,
    error: err?.message || String(err),
    stack: err?.stack,
  });
  return c.json({ error: 'Internal server error' }, 500);
});

// API Gateway handler (buffered — used by admin dashboard).
// Wrapped to also handle self-invoke events for async dashboard-stats refresh.
const _httpHandler = handle(server);
export const handler = async (event, context) => {
  if (isJobEvent(event)) return runJob(event.job, event.payload);
  if (isSelfInvokeEvent(event)) {
    try {
      await recomputeAndCacheLessonStats();
      logger.warn('stats_async_refresh_completed');
      return { ok: true };
    } catch (err) {
      logger.error('stats_async_refresh_failed', { error: err?.message || String(err) });
      throw err;
    }
  }
  return _httpHandler(event, context);
};

// Function URL handler (streaming SSE responses)
export const streamHandler = streamHandle(server);
