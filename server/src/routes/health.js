import { Hono } from 'hono';
import { agentHealthReport, CACHE_MS } from '../lib/agent-health.js';
import { releaseVersion } from './content.js';
import { logger } from '../lib/logger.js';

const health = new Hono();

health.get('/v1/health', (c) => {
  return c.json({ status: 'ok', service: 'plato' });
});

// GET /v1/health/agents — public: how often the AI agents needed help, as
// rates over the last 7 and 30 days (lib/agent-health.js). No counts, no
// learner or lesson, and a rate with too small a base is left out. The
// weekly agent-health workflow reads it.
health.get('/v1/health/agents', async (c) => {
  try {
    c.header('Cache-Control', `public, max-age=${Math.floor(CACHE_MS / 1000)}`);
    return c.json(await agentHealthReport({ version: releaseVersion() }));
  } catch (err) {
    logger.error('agent_health_failed', { error: err?.message });
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'Agent health is unavailable right now.' }, 503);
  }
});

export default health;
